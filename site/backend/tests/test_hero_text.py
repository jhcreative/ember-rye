"""HERO-02 — the Hero Text composition: schema, prune, publish gate, round-trip.

`hero_layout` has admitted 'text_hero' since migration 0016 and nothing rendered it.
This covers the composition that fills it: five optional slots (eyebrow, headline, body,
cta, code), at least one required TO PUBLISH but none required to save.

Two altitudes, mirroring the Section contract they sit beside:

  - SAVE is permissive (OQ-3) — an author who picks the layout and has typed nothing
    must be able to save. An all-blank composition prunes to NULL rather than storing
    five empty strings that would read as authored content (PQ-21).
  - PUBLISH is hard — a text_hero page with nothing in it renders a full-viewport
    takeover the visitor sees as empty, which is the dishonest surface PQ-5 forbids.

The raw-code slot's ROLE gate is not tested here: it belongs to the privilege gate and
is covered in test_pages_content_privilege.py (hero_text.code.js → AGENCY, html/scss →
editor, presence → editor). Kept there deliberately, with the other three containers,
so the four raw-code doors are asserted as one table rather than four scattered files.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from schemas.hero import HeroText, hero_text_is_complete, prune_hero_text


def _update_body(**overrides: object) -> dict[str, object]:
    """A minimal valid PUT body. PageUpdate requires title/html/js/scss on every save.

    `html` is deliberately EMPTY: these pages are Blocks-mode, where a non-empty
    html-as-source 422s on the exclusivity rule (AC-7) before any hero logic runs. The
    hero is orthogonal to the content mode, so the body stays out of the way.
    """
    body: dict[str, object] = {"title": "T", "html": "", "js": "", "scss": ""}
    body.update(overrides)
    return body


async def _seed(db_session: AsyncSession, **over: object) -> Page:
    base: dict[str, object] = {
        "id": uuid.uuid4(),
        "slug": "about",
        "title": "About",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "sort_order": 1,
        "is_home": False,
        "status": "draft",
    }
    base.update(over)
    page = Page(**base)
    db_session.add(page)
    await db_session.commit()
    return page


# ---- The schema: bounded, closed, and borrowing its dangerous parts ----------


def test_empty_composition_is_valid_at_save() -> None:
    """OQ-3 altitude — nothing is required by the schema itself."""
    hero = HeroText()
    assert hero.eyebrow == "" and hero.headline == "" and hero.body == ""
    assert hero.cta is None and hero.code is None


def test_unknown_field_is_rejected_before_the_db() -> None:
    """extra='forbid' — a typo'd or injected slot 422s rather than riding into jsonb."""
    with pytest.raises(ValidationError):
        HeroText.model_validate({"headline": "hi", "subhead": "not a slot"})


def test_slots_are_bounded() -> None:
    """Every author-text field carries a finite cap (the DoS posture of the tree)."""
    with pytest.raises(ValidationError):
        HeroText.model_validate({"headline": "x" * 241})
    with pytest.raises(ValidationError):
        HeroText.model_validate({"eyebrow": "x" * 121})
    with pytest.raises(ValidationError):
        HeroText.model_validate({"body": "x" * 2001})


def test_cta_href_goes_through_the_shared_allow_list() -> None:
    """The CTA is the SAME CallToAction a Section carries, so it inherits safe_href.

    This is the whole reason the composition reuses it rather than modelling its own
    label/href pair: there is one href rule in the codebase, not two that can drift.
    """
    ok = HeroText.model_validate({"cta": {"type": "cta", "label": "Go", "href": "/contact"}})
    assert ok.cta is not None and ok.cta.href == "/contact"

    # safe_href REJECTS rather than silently nulling: the write 422s at the edge and the
    # value never reaches the DB. Asserting the raise (not a None result) pins the actual
    # posture — a test that accepted a quietly-nulled href would still pass if the
    # validator were ever downgraded to a strip.
    for bad in ("javascript:alert(1)", "data:text/html;base64,x", "//evil.example.com"):
        with pytest.raises(ValidationError):
            HeroText.model_validate({"cta": {"type": "cta", "label": "Go", "href": bad}})


# ---- hero_text_is_complete: the publish predicate ---------------------------


@pytest.mark.parametrize(
    ("payload", "complete", "why"),
    [
        (None, False, "no composition at all"),
        ({}, False, "all five slots empty"),
        ({"headline": "   "}, False, "whitespace is not content"),
        ({"headline": "A headline"}, True, "headline alone is a hero"),
        ({"eyebrow": "From the founder"}, True, "eyebrow alone counts (req 4: one of five)"),
        ({"body": "Some standfirst copy."}, True, "body alone counts"),
        ({"cta": {"type": "cta", "label": "Go", "href": "/x"}}, True, "a COMPLETE cta counts"),
        ({"cta": {"type": "cta", "label": "Go"}}, False, "a label going nowhere is dropped"),
        ({"cta": {"type": "cta", "href": "/x"}}, False, "a destination with no label is dropped"),
        ({"code": {"type": "code", "html": "<div>card</div>"}}, True, "a hand-built card counts"),
        ({"code": {"type": "code"}}, False, "an empty code slot renders nothing"),
    ],
)
def test_publish_predicate_truth_table(
    payload: dict[str, object] | None, complete: bool, why: str
) -> None:
    hero = HeroText.model_validate(payload) if payload is not None else None
    assert hero_text_is_complete(hero) is complete, why


# ---- prune_hero_text: the honest empty (PQ-21) ------------------------------


def test_all_blank_composition_prunes_to_none() -> None:
    assert prune_hero_text(HeroText()) is None
    assert prune_hero_text(HeroText.model_validate({"headline": "  ", "body": "\n"})) is None
    assert prune_hero_text(None) is None


def test_prune_drops_an_unfilled_cta_but_keeps_the_copy() -> None:
    """A just-added CTA the author never filled is not a CTA — but its presence must
    not drag the rest of the composition down with it."""
    hero = HeroText.model_validate(
        {"headline": "Kept", "cta": {"type": "cta", "label": "", "href": None}}
    )
    pruned = prune_hero_text(hero)
    assert pruned is not None
    assert pruned.headline == "Kept"
    assert pruned.cta is None


def test_prune_keeps_a_partial_cta_the_author_started() -> None:
    """Asymmetry worth pinning: prune answers "what do we store", the publish predicate
    answers "may this go live". A half-typed CTA is stored (the author is mid-edit) and
    does not by itself satisfy the publish gate."""
    hero = HeroText.model_validate({"cta": {"type": "cta", "label": "Book"}})
    pruned = prune_hero_text(hero)
    assert pruned is not None and pruned.cta is not None and pruned.cta.label == "Book"
    assert hero_text_is_complete(pruned) is False


# ---- The router edge --------------------------------------------------------


@pytest.mark.asyncio
async def test_save_permits_an_empty_hero_and_stores_null(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """Picking the layout with nothing typed saves fine, and stores the honest empty."""
    await _seed(db_session, hero_layout="text_hero")
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(hero_layout="text_hero", hero_text={"headline": "  "}),
        )
    assert resp.status_code == 200
    assert resp.json()["hero_text"] is None


@pytest.mark.asyncio
async def test_publish_rejects_an_empty_text_hero(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session, hero_layout="text_hero")
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(hero_layout="text_hero", status="published"),
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "HERO_TEXT_INCOMPLETE"


@pytest.mark.asyncio
async def test_text_banner_is_a_layout_and_takes_the_same_publish_gate(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """BACKLOG-0148 — the fourth layout. `text_banner` stores and reads back; an EMPTY banner
    refuses to publish exactly as an empty text_hero does (an opening band holding nothing is
    the same dishonest surface, in flow); a filled one publishes."""
    await _seed(db_session, hero_layout="simple_text")
    async with admin_client as client:
        empty = await client.put(
            "/api/pages/about",
            json=_update_body(hero_layout="text_banner", status="published"),
        )
        assert empty.status_code == 422
        assert empty.json()["error"]["code"] == "HERO_TEXT_INCOMPLETE"
        filled = await client.put(
            "/api/pages/about",
            json=_update_body(
                hero_layout="text_banner",
                hero_text={"eyebrow": "Speaker", "headline": "Heather on stage."},
                status="published",
            ),
        )
        assert filled.status_code == 200
        assert filled.json()["hero_layout"] == "text_banner"
        bogus = await client.put("/api/pages/about", json=_update_body(hero_layout="text_static"))
        assert bogus.status_code == 422


@pytest.mark.asyncio
async def test_publish_accepts_a_hero_filled_in_the_same_request(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """The gate reads the page's FINAL state, so one PUT may both fill and publish."""
    await _seed(db_session, hero_layout="text_hero")
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(
                hero_layout="text_hero",
                hero_text={"eyebrow": "From the founder", "headline": "We built this."},
                status="published",
            ),
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "published"
    assert body["hero_text"]["headline"] == "We built this."
    assert body["hero_text"]["eyebrow"] == "From the founder"


@pytest.mark.asyncio
async def test_publish_gate_is_scoped_to_the_text_hero_layout(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """An image_hero page with no hero copy publishes — the gate must not leak onto
    the other two layouts, which is what a `hero_text is None` check would have done."""
    await _seed(db_session, hero_layout="image_hero")
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(hero_layout="image_hero", status="published"),
        )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_switching_layout_away_keeps_the_copy(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """PP-8 — switching to another layout is not a destructive flip. The same rule
    hero_media_id follows, so switching back reuses what was written."""
    await _seed(db_session, hero_layout="text_hero", hero_text={"headline": "Kept copy"})
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(hero_layout="simple_text"),
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["hero_layout"] == "simple_text"
    assert body["hero_text"]["headline"] == "Kept copy", "the copy must survive the switch"


@pytest.mark.asyncio
async def test_omitting_hero_text_leaves_it_untouched(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """The lenient partial-save idiom: a GET → modify → PUT that never mentions the
    hero must not clobber it (the AC-9 non-clobber rule, applied to this field)."""
    await _seed(db_session, hero_layout="text_hero", hero_text={"headline": "Untouched"})
    async with admin_client as client:
        resp = await client.put("/api/pages/about", json=_update_body(title="New title"))
    assert resp.status_code == 200
    assert resp.json()["hero_text"]["headline"] == "Untouched"


@pytest.mark.asyncio
async def test_explicit_null_clears_the_composition(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session, hero_layout="text_hero", hero_text={"headline": "Gone soon"})
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about", json=_update_body(hero_text=None)
        )
    assert resp.status_code == 200
    assert resp.json()["hero_text"] is None


# ---- The reference-build seed -----------------------------------------------


def test_the_seeded_demo_composition_is_valid_and_complete() -> None:
    """HERO-02's demo hero must satisfy the same edge the API does.

    `core.bootstrap` writes this dict straight into the column, bypassing the request
    edge that validates every other write. A typo'd key would sit in the reference
    instance until the first read 500'd on it — so the seed is validated HERE, where a
    build catches it, rather than on someone's demo.

    It must also PUBLISH: the seed marks the page `status='published'`, and a composition
    that failed the publish gate would be a seeded page in a state the API itself would
    refuse to create.
    """
    from core.bootstrap import _REFERENCE_TEXT_HERO

    hero = HeroText.model_validate(_REFERENCE_TEXT_HERO)
    assert hero_text_is_complete(hero)
    # All five slots exercised — the point of a demo is to show the whole layout.
    assert hero.eyebrow and hero.headline and hero.body
    assert hero.cta is not None and hero.cta.label and hero.cta.href
    assert hero.code is not None and hero.code.html.strip() and hero.code.scss.strip()
    # And deliberately no JS: the seed does not demonstrate the nonce-blessed buffer.
    assert hero.code.js == ""
