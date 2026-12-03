"""The merchant's commerce words — the paid-ending line (BACKLOG-0180).

The module ships a NEUTRAL default with no brand noun; a merchant's line is stored verbatim
and rides every checkout response; blank clears it; it travels in the export.
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings
from modules.ecom.backend.portability import clear_module, export_module, import_module
from modules.ecom.backend.routes import checkout as ecom_checkout
from modules.ecom.backend.shop_words import PAID_LINE_DEFAULT

from .test_checkout import _body, _configure_list, _sellable, _set_tiers

CONFIG = "/api/modules/ecom/config"
CHECKOUT = "/api/modules/ecom/checkout"
ROCKSTAR = (
    "We just emailed you twice. The first is your receipt for this purchase. Second is to "
    "confirm joining our list - click through to get Rockstar science, podcast & live event "
    "updates, as well as special offers in your email."
)


def test_the_default_names_no_merchant() -> None:
    """AC-0180.1 — the module's own line promises only what the module does."""
    assert "Rockstar" not in PAID_LINE_DEFAULT
    assert "receipt" in PAID_LINE_DEFAULT


def test_the_default_claims_no_delivery_0335() -> None:
    """BACKLOG-0335 — the send runs AFTER the pay response, so the line shown with it may say
    the receipt is being sent, never that it was: a refused send would make it false."""
    assert "just emailed" not in PAID_LINE_DEFAULT
    assert PAID_LINE_DEFAULT.startswith("We're emailing your receipt now.")


async def test_read_write_clear(
    editor_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from modules.ecom.backend.routes import commerce_words

    sending = get_settings().model_copy(
        update={"RESEND_API_KEY": "re_test_key", "RESEND_FROM_EMAIL": "noreply@example.test"}
    )
    monkeypatch.setattr(commerce_words, "get_settings", lambda: sending)
    fresh = (await editor_client.get(CONFIG)).json()
    assert fresh["paid_line_effective"].startswith("We're emailing your receipt now.")  # 0335
    assert fresh == {
        "paid_line": None,
        "paid_line_effective": PAID_LINE_DEFAULT,
        "paid_line_default": PAID_LINE_DEFAULT,
        "receipt_emailed": True,
        "trust_strip": [],
        "trust_strip_mark_media_id": None,
    }
    # John's words move; they are not rewritten (AC-0180.2 — verbatim).
    r = await editor_client.put(CONFIG, json={"paid_line": ROCKSTAR})
    assert r.status_code == 200, r.text
    assert r.json()["paid_line"] == ROCKSTAR
    assert r.json()["paid_line_effective"] == ROCKSTAR
    # Blank clears; the default speaks again.
    r = await editor_client.put(CONFIG, json={"paid_line": "   "})
    assert r.json()["paid_line"] is None
    assert r.json()["paid_line_effective"] == PAID_LINE_DEFAULT
    # The cap.
    r = await editor_client.put(CONFIG, json={"paid_line": "x" * 401})
    assert r.status_code == 422


async def test_the_tab_knows_when_the_buyer_reads_the_no_receipt_line(
    editor_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """BACKLOG-0314 (DEMO R4 F-11): with no sending key the buyer reads the no-claim line, so the
    Orders tab must not show the merchant's "we emailed your receipt" as what the buyer reads."""
    from modules.ecom.backend.routes import commerce_words

    off = (await editor_client.get(CONFIG)).json()
    assert off["receipt_emailed"] is False
    assert off["paid_line_effective"] == commerce_words.PAID_LINE_NO_RECEIPT
    sending = get_settings().model_copy(
        update={"RESEND_API_KEY": "re_test_key", "RESEND_FROM_EMAIL": "noreply@example.test"}
    )
    monkeypatch.setattr(commerce_words, "get_settings", lambda: sending)
    assert (await editor_client.get(CONFIG)).json()["receipt_emailed"] is True


async def test_the_checkout_carries_the_merchants_line(
    anon_client: AsyncClient,
    editor_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-0180.2 — the drawer reads the line off the checkout response, never off module code.

    On a site that can send email: without a key the line is the no-claim one (BACKLOG-0314).
    """
    sending = get_settings().model_copy(
        update={"RESEND_API_KEY": "re_test_key", "RESEND_FROM_EMAIL": "noreply@example.test"}
    )
    monkeypatch.setattr(ecom_checkout, "get_settings", lambda: sending)
    await _configure_list(db_session)
    await _set_tiers(db_session, 600)
    page = await _sellable(db_session)
    shipping = {
        "name": "John Hiemstra",
        "line1": "84 Bellows Street",
        "city": "Northampton",
        "region": "MA",
        "postal_code": "01060",
        "country": "US",
    }
    first = await anon_client.post(CHECKOUT, json=_body(page, shipping=shipping))
    assert first.status_code == 201, first.text
    assert first.json()["paid_line"] == PAID_LINE_DEFAULT

    assert (await editor_client.put(CONFIG, json={"paid_line": ROCKSTAR})).status_code == 200
    second = await anon_client.post(CHECKOUT, json=_body(page, shipping=shipping))
    assert second.status_code == 201, second.text
    assert second.json()["paid_line"] == ROCKSTAR


async def test_the_line_travels_in_the_export(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-0180.3 — a rebuilt instance renders the same paid line (the export carries the row);
    an export from before ecom12 has no `config` key and imports without one (the default
    speaks on the rebuilt instance — the honest outcome)."""
    assert (await editor_client.put(CONFIG, json={"paid_line": ROCKSTAR})).status_code == 200
    data = await export_module(db_session)
    assert [c["paid_line"] for c in data["config"]] == [ROCKSTAR]

    # Commit before each read: the GET runs in the app's own session. On SQLite every session
    # shared one in-memory connection and saw these writes uncommitted; Postgres does not
    # (BACKLOG-0260).
    await clear_module(db_session)
    await import_module(db_session, {k: v for k, v in data.items() if k != "config"})
    await db_session.commit()
    assert (await editor_client.get(CONFIG)).json()["paid_line"] is None

    await clear_module(db_session)
    await import_module(db_session, data)
    await db_session.commit()
    assert (await editor_client.get(CONFIG)).json()["paid_line"] == ROCKSTAR


# ── BACKLOG-0195 — the trust strip: the shop's promises, once, on every product page ──────

STOREFRONT = "/api/modules/ecom/storefront"
STRIP = [
    {"caption": "100% plant based ingredients"},
    {"caption": "Chemical & cruelty free"},
    {"caption": "Free shipping over $135"},
    {"caption": "Recycled packaging"},
    {"caption": "Love it or we'll make it right"},
]


async def test_the_strip_is_written_once_and_read_publicly(
    editor_client: AsyncClient, anon_client: AsyncClient
) -> None:
    """The merchant writes the strip on the config endpoint; every visitor reads it from the
    PUBLIC storefront read; captions are the merchant's words, whitespace-normalised."""
    assert (await anon_client.get(STOREFRONT)).json() == {
        "trust_strip": [],
        "trust_strip_mark_url": None,
        "free_shipping_over_display": None,
        # BACKLOG-0220 — the conftest seeds one free band starting at 1; the shop's shipping
        # and returns statement is unset, so the product page states nothing from it.
        "one_item_shipping_cents": 0,
        "free_over_cents": None,
        "shipping_bands": [{"min_items": 1, "max_items": None, "cents": 0}],
        "ships_to_country": None,
        "return_policy_category": None,
        "return_days": None,
        "returns_path": None,
        "gift_offered": False,  # BACKLOG-0325: a fresh shop offers no gift card
        "gift_placeholder": "Add text for hand written note",  # BACKLOG-0370: the default
    }
    r = await editor_client.put(
        CONFIG, json={"trust_strip": [*STRIP, {"caption": "  Made   by hand "}]}
    )
    assert r.status_code == 200, r.text
    assert r.json()["trust_strip"][-1] == {"caption": "Made by hand"}
    assert (await anon_client.get(STOREFRONT)).json()["trust_strip"][:5] == STRIP
    # Anonymous cannot write it.
    assert (await anon_client.put(CONFIG, json={"trust_strip": []})).status_code == 401


async def test_the_strip_and_the_paid_line_do_not_wipe_each_other(
    editor_client: AsyncClient,
) -> None:
    """Two forms share one PUT: a paid-line save that omits `trust_strip` leaves it as it is;
    `[]` clears it explicitly."""
    assert (await editor_client.put(CONFIG, json={"trust_strip": STRIP})).status_code == 200
    r = await editor_client.put(CONFIG, json={"paid_line": ROCKSTAR})
    assert r.json()["trust_strip"] == STRIP and r.json()["paid_line"] == ROCKSTAR
    r = await editor_client.put(CONFIG, json={"trust_strip": []})
    assert r.json()["trust_strip"] == [] and r.json()["paid_line"] == ROCKSTAR


async def test_the_strips_caps_hold_at_the_edge(editor_client: AsyncClient) -> None:
    """Six is the cap; a caption is ≤ 40 characters and not blank; no link field exists."""
    seven = [{"caption": f"Promise {i}"} for i in range(7)]
    assert (await editor_client.put(CONFIG, json={"trust_strip": seven})).status_code == 422
    too_long = [{"caption": "x" * 41}]
    blank = [{"caption": "   "}]
    linked = [{"caption": "Recycled", "href": "/x"}]
    for bad in (too_long, blank, linked):
        assert (await editor_client.put(CONFIG, json={"trust_strip": bad})).status_code == 422


async def test_the_strip_travels_in_the_export(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    assert (await editor_client.put(CONFIG, json={"trust_strip": STRIP})).status_code == 200
    data = await export_module(db_session)
    assert [c["trust_strip"] for c in data["config"]] == [STRIP]
    await clear_module(db_session)
    await import_module(db_session, data)
    assert (await editor_client.get(CONFIG)).json()["trust_strip"] == STRIP


async def test_the_strip_has_its_own_mark_or_the_sites(
    editor_client: AsyncClient, anon_client: AsyncClient
) -> None:
    """ecom15 — the strip's mark is the shop's choice: a media id (UUID-shaped), read publicly
    as a serve URL; omitted leaves it, null clears it back to the site's icon mark."""
    mid = "972345a9-d7c2-42f1-a1a8-0012f90744f1"
    r = await editor_client.put(
        CONFIG, json={"trust_strip": STRIP, "trust_strip_mark_media_id": mid}
    )
    assert r.status_code == 200, r.text
    assert r.json()["trust_strip_mark_media_id"] == mid
    public = (await anon_client.get(STOREFRONT)).json()
    assert public["trust_strip_mark_url"] == f"/api/media/{mid}?w=400"
    # A strip-only save leaves the mark where it is; the paid-line form never sees it.
    r = await editor_client.put(CONFIG, json={"trust_strip": STRIP[:2]})
    assert r.json()["trust_strip_mark_media_id"] == mid
    r = await editor_client.put(CONFIG, json={"paid_line": ROCKSTAR})
    assert r.json()["trust_strip_mark_media_id"] == mid
    # Null clears — the site's own mark speaks again.
    r = await editor_client.put(CONFIG, json={"trust_strip_mark_media_id": None})
    assert r.status_code == 200 and r.json()["trust_strip_mark_media_id"] is None
    assert (await anon_client.get(STOREFRONT)).json()["trust_strip_mark_url"] is None
    # Not a media id → refused at the edge (the id lands in a URL the page renders).
    for bad in ("../../etc/passwd", "972345a9", "<img>"):
        r = await editor_client.put(CONFIG, json={"trust_strip_mark_media_id": bad})
        assert r.status_code == 422, bad
