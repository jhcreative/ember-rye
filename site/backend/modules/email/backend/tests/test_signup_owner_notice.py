"""BACKLOG-0431 — a Signup block may tell the site owner about each signup.

Rockstar Blends' wholesale signup is the start of a sale: Heather replies to each one by hand, so
the block asks the server to email the owner per accepted signup. These hold the promises the
ticket makes (AC-2..AC-5, AC-7):

  * SENT — to SIGNUP_NOTIFY_EMAIL, else ORDER_NOTIFY_EMAIL; one plain-text mail naming the page,
    the address, the list and the time, the address escaped in the HTML part.
  * NOT CONFIGURED — neither address set: nothing sent, an info line with the signup id.
  * NEVER IN THE WAY — a mail failure leaves the signup a 202 and logs a warning with the id.
  * ONE PER SIGNUP — a duplicate (a live job already on this list for this address) sends nothing.
  * THE BLOCK ASKS, THE REQUEST NEVER DOES — no flag, no notice; no block named, no notice; a body
    carrying `notify_owner` is a 422.

`send_email` is patched at the module's seam (the reviews-submit tests' pattern), so no network.
Unique slugs and addresses per test: the Postgres truth-pass runs every test against ONE database.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.email import EmailSendError
from models import Page
from modules.email.backend import keystore, notify, router

SITE_LIST = "9741938"
WHOLESALE_LIST = "8123456"
SIGNUP = "/api/modules/email/signup"
OWNER = "heather@example.test"
SHOP = "orders@example.test"


def _email() -> str:
    return f"n{uuid.uuid4().hex[:10]}@example.test"


@pytest.fixture(autouse=True)
def _no_outbound(monkeypatch: pytest.MonkeyPatch) -> None:
    """The mirror delivery is the spine's business; here it does nothing, so a job stays live."""

    async def _skip(job_id: uuid.UUID) -> None:
        return None

    monkeypatch.setattr(router, "deliver_mirror_job", _skip)


@pytest.fixture
def addresses(monkeypatch: pytest.MonkeyPatch):
    """Set the two settings the notice reads; returns a setter. Default: neither set."""
    base = notify.current_settings()

    def _set(signup: str = "", order: str = "") -> None:
        patched = base.model_copy(
            update={"SIGNUP_NOTIFY_EMAIL": signup, "ORDER_NOTIFY_EMAIL": order}
        )
        monkeypatch.setattr(notify, "current_settings", lambda: patched)

    _set()
    return _set


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, str]]:
    calls: list[dict[str, str]] = []
    monkeypatch.setattr(
        notify,
        "send_email",
        lambda settings, **kw: calls.append({k: str(v) for k, v in kw.items()}),
    )
    return calls


async def _configure(editor_client, db_session: AsyncSession) -> None:
    await keystore.store_key(
        db_session, tenant_id="default", provider="kit", slot="primary", secret="sk-configured"
    )
    await db_session.commit()
    async with editor_client as ed:
        res = await ed.put(
            "/api/modules/email/config", json={"provider": "kit", "default_list_ref": SITE_LIST}
        )
    assert res.status_code == 200, res.text


async def _page(db_session: AsyncSession, blocks: list[dict[str, Any]]) -> uuid.UUID:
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
            status="published",
            content_mode="blocks",
            blocks=blocks,
        )
    )
    await db_session.commit()
    return page_id


_NOTIFYING = {
    "type": "signup",
    "title": "Get the catalog",
    "list_ref": WHOLESALE_LIST,
    "notify_owner": True,
}
_SILENT = {"type": "signup", "title": "Join the list"}


async def _submit(anon_client, page_id: uuid.UUID | None, email: str, title: str = "") -> int:
    body: dict[str, Any] = {"email": email}
    if page_id is not None:
        body |= {"page_id": str(page_id), "block": 0, "form_title": title}
    async with anon_client as anon:
        res = await anon.post(SIGNUP, json=body)
    return int(res.status_code)


# ── sent ────────────────────────────────────────────────────────────────────────────────


async def test_a_notifying_block_mails_the_signup_address(
    editor_client, anon_client, db_session, addresses, sent
) -> None:
    addresses(signup=OWNER, order=SHOP)
    await _configure(editor_client, db_session)
    page_id = await _page(db_session, [_NOTIFYING])
    email = _email()
    assert await _submit(anon_client, page_id, email, "Get the catalog") == 202
    assert len(sent) == 1
    mail = sent[0]
    assert mail["to"] == OWNER
    assert mail["subject"] == "New signup on Wholesale"
    assert email in mail["text"]
    assert f"{WHOLESALE_LIST} (this block's own list)" in mail["text"]
    assert " UTC" in mail["text"]


async def test_the_order_address_is_the_fallback(
    editor_client, anon_client, db_session, addresses, sent
) -> None:
    addresses(order=SHOP)
    await _configure(editor_client, db_session)
    page_id = await _page(db_session, [{**_NOTIFYING, "list_ref": None}])
    assert await _submit(anon_client, page_id, _email(), "Get the catalog") == 202
    assert [m["to"] for m in sent] == [SHOP]
    assert f"{SITE_LIST} (the site's signup list)" in sent[0]["text"]


def test_the_address_is_escaped_in_the_html_part(addresses, sent) -> None:
    addresses(signup=OWNER)
    notice = notify.SignupNotice(
        consent_id=uuid.uuid4(),
        page_title="Wholesale",
        email="<b>x</b>@example.test",
        list_ref=WHOLESALE_LIST,
        own_list=True,
        at=datetime(2026, 10, 16, 14, 5, tzinfo=UTC),
    )
    assert notify.send_signup_notice(notice) is True
    assert "<b>" not in sent[0]["html"]
    assert "&lt;b&gt;x&lt;/b&gt;@example.test" in sent[0]["html"]
    assert "2026-10-16 14:05 UTC" in sent[0]["text"]


# ── not configured / failure ────────────────────────────────────────────────────────────


async def test_no_address_sends_nothing_and_says_so(
    editor_client, anon_client, db_session, addresses, sent, caplog
) -> None:
    await _configure(editor_client, db_session)
    page_id = await _page(db_session, [_NOTIFYING])
    with caplog.at_level(logging.INFO):
        assert await _submit(anon_client, page_id, _email(), "Get the catalog") == 202
    assert sent == []
    assert any(
        r.levelno == logging.INFO and "no notify address, owner not notified" in r.getMessage()
        for r in caplog.records
    )


@pytest.mark.parametrize("error", [EmailSendError("resend said 422"), RuntimeError("boom")])
async def test_a_mail_failure_never_fails_the_signup(
    editor_client, anon_client, db_session, addresses, monkeypatch, caplog, error
) -> None:
    addresses(signup=OWNER)

    def _fail(settings, **kw):
        raise error

    monkeypatch.setattr(notify, "send_email", _fail)
    await _configure(editor_client, db_session)
    page_id = await _page(db_session, [_NOTIFYING])
    with caplog.at_level(logging.WARNING):
        assert await _submit(anon_client, page_id, _email(), "Get the catalog") == 202
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any(m.startswith("signup ") and "owner notice failed" in m for m in warnings), warnings


# ── one per signup ──────────────────────────────────────────────────────────────────────


async def test_a_duplicate_signup_sends_no_second_notice(
    editor_client, anon_client, db_session, addresses, sent
) -> None:
    """The same address on the same list while its first job is still live is the dedupe."""
    addresses(signup=OWNER)
    await _configure(editor_client, db_session)
    page_id = await _page(db_session, [_NOTIFYING])
    body = {"email": _email(), "page_id": str(page_id), "block": 0, "form_title": "Get the catalog"}
    async with anon_client as anon:
        first = await anon.post(SIGNUP, json=body)
        again = await anon.post(SIGNUP, json=body)
    assert (first.status_code, again.status_code) == (202, 202)
    assert len(sent) == 1


# ── the block asks; the request never does ──────────────────────────────────────────────


async def test_a_block_without_the_flag_sends_nothing(
    editor_client, anon_client, db_session, addresses, sent
) -> None:
    addresses(signup=OWNER)
    await _configure(editor_client, db_session)
    page_id = await _page(db_session, [_SILENT])
    assert await _submit(anon_client, page_id, _email(), "Join the list") == 202
    assert sent == []


async def test_a_request_naming_no_block_sends_nothing(
    editor_client, anon_client, db_session, addresses, sent
) -> None:
    addresses(signup=OWNER)
    await _configure(editor_client, db_session)
    await _page(db_session, [_NOTIFYING])
    assert await _submit(anon_client, None, _email()) == 202
    assert sent == []


async def test_a_body_carrying_the_flag_is_refused(
    editor_client, anon_client, db_session, addresses, sent
) -> None:
    addresses(signup=OWNER)
    await _configure(editor_client, db_session)
    page_id = await _page(db_session, [_SILENT])
    async with anon_client as anon:
        res = await anon.post(
            SIGNUP,
            json={
                "email": _email(),
                "page_id": str(page_id),
                "block": 0,
                "form_title": "Join the list",
                "notify_owner": True,
            },
        )
    assert res.status_code == 422, res.text
    assert sent == []


# ── the editor's view of the address ────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("signup", "order", "shown"),
    [(OWNER, SHOP, OWNER), ("", SHOP, SHOP), ("", "", None)],
)
async def test_the_config_read_shows_where_notices_go(
    editor_client, db_session, addresses, signup, order, shown
) -> None:
    addresses(signup=signup, order=order)
    async with editor_client as ed:
        res = await ed.get("/api/modules/email/config")
    assert res.status_code == 200, res.text
    assert res.json()["notify_email"] == shown


async def test_the_address_is_not_public(anon_client, addresses) -> None:
    addresses(signup=OWNER)
    async with anon_client as anon:
        res = await anon.get("/api/modules/email/config")
    assert res.status_code in (401, 403)
    assert OWNER not in res.text
