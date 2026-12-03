"""BACKLOG-0429 — a Signup block may name its own destination list; the browser never may.

Rockstar Blends' wholesale page sends its signups to the wholesale-catalog Kit form while the rest
of the site's signups reach the newsletter form (John, 2026-10-15). The block stores `list_ref`;
the public request says only which block it came from (page id + block index) and the server reads
the list off the STORED block. These tests hold the three halves of that:

  * FALLBACK — a block with no list, or a request naming no block, goes to the site's list, so
    every page saved before 0429 behaves exactly as before.
  * ROUTING — a block's own list is the one used, on the consent row AND the mirror job.
  * REFUSAL — a body that carries a list id is a 422 and records nothing; a request naming
    anything but a Signup block on a published page is refused, never re-routed.

Unique slugs and addresses per test: the Postgres truth-pass runs every test against ONE database.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.email.backend import keystore, router
from modules.email.backend.models import EmailConsent, EmailMirrorJob

SITE_LIST = "9741938"  # the newsletter form
WHOLESALE_LIST = "8123456"  # the wholesale-catalog form

SIGNUP = "/api/modules/email/signup"


def _email() -> str:
    return f"w{uuid.uuid4().hex[:10]}@example.test"


@pytest.fixture(autouse=True)
def _no_outbound(monkeypatch: pytest.MonkeyPatch) -> list[uuid.UUID]:
    """Delivery is the spine's business and is tested there; here it is captured, never sent."""
    delivered: list[uuid.UUID] = []

    async def _capture(job_id: uuid.UUID) -> None:
        delivered.append(job_id)

    monkeypatch.setattr(router, "deliver_mirror_job", _capture)
    return delivered


async def _configure(editor_client, db_session: AsyncSession, list_ref: str | None) -> None:
    """Kit, with a key, and the site's signup list (or none)."""
    await keystore.store_key(
        db_session, tenant_id="default", provider="kit", slot="primary", secret="sk-configured"
    )
    await db_session.commit()
    body: dict[str, str] = {"provider": "kit"}
    if list_ref is not None:
        body["default_list_ref"] = list_ref
    async with editor_client as ed:
        res = await ed.put("/api/modules/email/config", json=body)
    assert res.status_code == 200, res.text


async def _page(
    db_session: AsyncSession, blocks: list[dict[str, Any]], *, status: str = "published"
) -> uuid.UUID:
    page_id = uuid.uuid4()
    db_session.add(
        Page(
            id=page_id,
            slug=f"wholesale-{page_id.hex[:8]}",
            title="Wholesale",
            html="",
            js="",
            scss="",
            sort_order=1,
            is_home=False,
            status=status,
            content_mode="blocks",
            blocks=blocks,
        )
    )
    await db_session.commit()
    return page_id


_INTRO = {"type": "blockquote", "quote": "Stock the shelf."}
_SITE_SIGNUP = {"type": "signup", "title": "Join the list"}
_WHOLESALE_SIGNUP = {"type": "signup", "title": "Get the catalog", "list_ref": WHOLESALE_LIST}


async def _destinations(db_session: AsyncSession, email: str) -> tuple[list[str], list[str]]:
    """The list_ref on every consent row and every mirror job for this address."""
    db_session.expire_all()
    consents = (
        (
            await db_session.execute(
                select(EmailConsent.list_ref).where(EmailConsent.normalized_email == email.lower())
            )
        )
        .scalars()
        .all()
    )
    jobs = (
        (
            await db_session.execute(
                select(EmailMirrorJob.list_ref).where(
                    EmailMirrorJob.normalized_email == email.lower()
                )
            )
        )
        .scalars()
        .all()
    )
    return list(consents), list(jobs)


# ── fallback ────────────────────────────────────────────────────────────────────────────


async def test_a_block_with_no_list_goes_to_the_site_list(
    editor_client, anon_client, db_session
) -> None:
    await _configure(editor_client, db_session, SITE_LIST)
    page_id = await _page(db_session, [_INTRO, _SITE_SIGNUP])
    email = _email()
    async with anon_client as anon:
        res = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(page_id),
                "block": 1,
                "form_title": "Join the list",
            },
        )
    assert res.status_code == 202, res.text
    assert await _destinations(db_session, email) == ([SITE_LIST], [SITE_LIST])


async def test_a_request_naming_no_block_goes_to_the_site_list(
    editor_client, anon_client, db_session
) -> None:
    """A page rendered before 0429 posts `{email}` alone; it must keep working, unchanged."""
    await _configure(editor_client, db_session, SITE_LIST)
    email = _email()
    async with anon_client as anon:
        res = await anon.post(SIGNUP, json={"email": email})
    assert res.status_code == 202, res.text
    assert await _destinations(db_session, email) == ([SITE_LIST], [SITE_LIST])


# ── routing ─────────────────────────────────────────────────────────────────────────────


async def test_a_block_with_its_own_list_routes_there(
    editor_client, anon_client, db_session, _no_outbound
) -> None:
    """The wholesale page: consent row and job both carry the block's list, and the job is
    pushed — the destination changed, the delivery contract did not."""
    await _configure(editor_client, db_session, SITE_LIST)
    page_id = await _page(db_session, [_INTRO, _SITE_SIGNUP, _WHOLESALE_SIGNUP])
    email = _email()
    async with anon_client as anon:
        res = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(page_id),
                "block": 2,
                "form_title": "Get the catalog",
            },
        )
    assert res.status_code == 202, res.text
    assert await _destinations(db_session, email) == ([WHOLESALE_LIST], [WHOLESALE_LIST])
    assert len(_no_outbound) == 1


async def test_one_address_on_both_lists_is_two_signups_not_a_dedupe(
    editor_client, anon_client, db_session
) -> None:
    """Dedupe is per (tenant, list, address). A newsletter subscriber who then asks for the
    catalog must reach the catalog form too, not be folded into their newsletter job."""
    await _configure(editor_client, db_session, SITE_LIST)
    page_id = await _page(db_session, [_SITE_SIGNUP, _WHOLESALE_SIGNUP])
    email = _email()
    async with anon_client as anon:
        for block, title in ((0, "Join the list"), (1, "Get the catalog")):
            res = await anon.post(
                SIGNUP,
                json={"email": email, "page_id": str(page_id), "block": block, "form_title": title},
            )
            assert res.status_code == 202, res.text
    consents, jobs = await _destinations(db_session, email)
    assert sorted(consents) == sorted(jobs) == sorted([SITE_LIST, WHOLESALE_LIST])


async def test_a_block_list_works_when_the_site_has_no_list(
    editor_client, anon_client, db_session
) -> None:
    """The destination is the provider plus the block's list; the site list is only a fallback."""
    await _configure(editor_client, db_session, None)
    page_id = await _page(db_session, [_WHOLESALE_SIGNUP])
    email = _email()
    async with anon_client as anon:
        routed = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(page_id),
                "block": 0,
                "form_title": "Get the catalog",
            },
        )
        # …while a signup with no list of its own still has nowhere to go, and says so.
        unrouted = await anon.post(SIGNUP, json={"email": _email()})
    assert routed.status_code == 202, routed.text
    assert unrouted.status_code == 409
    assert await _destinations(db_session, email) == ([WHOLESALE_LIST], [WHOLESALE_LIST])


async def test_a_block_list_of_the_wrong_shape_for_the_provider_is_refused(
    editor_client, anon_client, db_session
) -> None:
    """A Mailchimp audience id left on a block after the site moved to Kit: an honest 409 now,
    not a 'check your inbox' for a job the adapter can only reject."""
    await _configure(editor_client, db_session, SITE_LIST)
    page_id = await _page(db_session, [{**_SITE_SIGNUP, "list_ref": "a1b2c3d4e5"}])
    email = _email()
    async with anon_client as anon:
        res = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(page_id),
                "block": 0,
                "form_title": "Join the list",
            },
        )
    assert res.status_code == 409
    assert await _destinations(db_session, email) == ([], [])


# ── refusal ─────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "smuggled",
    [
        {"list_ref": WHOLESALE_LIST},
        {"provider": "mailchimp"},
        {"default_list_ref": WHOLESALE_LIST},
    ],
)
async def test_a_client_supplied_destination_is_refused(
    editor_client, anon_client, db_session, smuggled: dict[str, str]
) -> None:
    """THE DEFENCE (Orly). The browser cannot name a list: a body that tries is a 422 and
    nothing is recorded — with or without a block reference alongside it."""
    await _configure(editor_client, db_session, SITE_LIST)
    page_id = await _page(db_session, [_SITE_SIGNUP])
    email = _email()
    async with anon_client as anon:
        bare = await anon.post(SIGNUP, json={"email": email, **smuggled})
        with_block = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(page_id),
                "block": 0,
                "form_title": "Join the list",
                **smuggled,
            },
        )
    assert bare.status_code == with_block.status_code == 422
    assert await _destinations(db_session, email) == ([], [])


@pytest.mark.parametrize(
    ("blocks", "status", "index"),
    [
        ([_WHOLESALE_SIGNUP], "draft", 0),  # a draft's list is not a destination yet
        ([_INTRO, _WHOLESALE_SIGNUP], "published", 0),  # not a signup (a block moved)
        ([_WHOLESALE_SIGNUP], "published", 5),  # past the end
    ],
    ids=["draft-page", "not-a-signup", "out-of-range"],
)
async def test_a_reference_to_anything_but_a_published_signup_is_refused(
    editor_client, anon_client, db_session, blocks: list[dict[str, Any]], status: str, index: int
) -> None:
    """Refused, NOT re-routed to the site list: a visitor on the wholesale page quietly
    subscribed to the newsletter has been told one thing and given another."""
    await _configure(editor_client, db_session, SITE_LIST)
    page_id = await _page(db_session, blocks, status=status)
    email = _email()
    async with anon_client as anon:
        res = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(page_id),
                "block": index,
                "form_title": "Get the catalog",
            },
        )
    assert res.status_code == 404
    assert await _destinations(db_session, email) == ([], [])


async def test_an_unknown_page_is_refused(editor_client, anon_client, db_session) -> None:
    await _configure(editor_client, db_session, SITE_LIST)
    email = _email()
    async with anon_client as anon:
        res = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(uuid.uuid4()),
                "block": 0,
                "form_title": "Join the list",
            },
        )
    assert res.status_code == 404
    assert await _destinations(db_session, email) == ([], [])


@pytest.mark.parametrize(
    "partial",
    [
        {"page_id": str(uuid.uuid4())},
        {"block": 0},
        {"form_title": "Join the list"},
        {"page_id": str(uuid.uuid4()), "block": 0},  # a reference with no title to check it by
        {"page_id": "not-a-uuid", "block": 0, "form_title": "Join the list"},
    ],
    ids=["page-only", "block-only", "title-only", "no-title", "bad-page-id"],
)
async def test_half_a_block_reference_is_refused(
    editor_client, anon_client, db_session, partial: dict[str, Any]
) -> None:
    await _configure(editor_client, db_session, SITE_LIST)
    async with anon_client as anon:
        res = await anon.post(SIGNUP, json={"email": _email(), **partial})
    assert res.status_code == 422


async def test_a_form_left_open_across_a_reorder_is_refused(
    editor_client, anon_client, db_session
) -> None:
    """PR review (Cesar · Orly, Medium-1): an index alone goes stale. The page had the newsletter
    at 0 and the catalog at 1; an editor swapped them and republished. A tab still open on the old
    page posts index 0 with the title it showed, "Join the list", and block 0 is now the catalog.
    Refused, not routed: that visitor never saw the catalog's form."""
    await _configure(editor_client, db_session, SITE_LIST)
    page_id = await _page(db_session, [_WHOLESALE_SIGNUP, _SITE_SIGNUP])
    email = _email()
    async with anon_client as anon:
        res = await anon.post(
            SIGNUP,
            json={
                "email": email,
                "page_id": str(page_id),
                "block": 0,
                "form_title": "Join the list",
            },
        )
    assert res.status_code == 404
    assert await _destinations(db_session, email) == ([], [])
