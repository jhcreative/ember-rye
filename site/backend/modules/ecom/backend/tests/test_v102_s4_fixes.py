"""v1.0.2 S4 — the review's fixes, each red first (Orly's DOD-3 review and the S4 code review,
docs/security/reviews/2026-10-02-v102-ecom.md).

- M-1: Unicode line separators and invisible format characters in the buyer's text;
- Review #2: the checkout response says whether the order it recorded is a gift;
- Review #4: an unknown browser `tz` never refuses the list;
- Review #5 / L-2: the gift purge counts only rows it cleared, and never a captured charge;
- Review #6: the shipping CSV's items are the parcel's goods only;
- Review #7 / I-2: filter edges are a 422, never a 500.

Vendored-instance context, like every module test. The fixtures are 0323's, 0324's and 0325's.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend import order_extras, orders
from modules.ecom.backend.models import EcomTransaction, EcomTransactionLine
from modules.ecom.backend.order_extras import clean_buyer_text
from modules.ecom.backend.tests import test_gift_0325 as gift_0325
from modules.ecom.backend.tests.test_buyer_note_0324 import _checkout, _row, _shop, _txn
from modules.ecom.backend.tests.test_gift_0325 import CHECKOUT, MARGARET, _gift, _gift_shop
from modules.ecom.backend.tests.test_order_history_0323 import (
    ANN,
    BOOKS_CSV,
    ORDERS,
    SHIPPING_CSV,
    _at,
    _order,
    _rows,
    _site_zone,
)

quiet_jobs = gift_0325.quiet_jobs  # 0325's no-op ESP push, as a fixture here too
LS, PS = "\u2028", "\u2029"  # LINE SEPARATOR, PARAGRAPH SEPARATOR
ZWJ_FAMILY = "\U0001f469\u200d\U0001f469\u200d\U0001f467"  # family: three emoji, two ZWJs
HEART = "\u2764\ufe0f"  # U+2764 + VS-16 (Mn, never Cf)


# --- M-1: line separators become line breaks BEFORE the caps ------------------------------------


def test_a_unicode_line_separator_is_a_line_break_and_counts_against_the_cap() -> None:
    assert clean_buyer_text(f"a{LS}From: x@y{PS}b", max_chars=500) == "a\nFrom: x@y\nb"
    eight = LS.join("12345678")
    with pytest.raises(ValueError, match="6 lines"):
        clean_buyer_text(eight, max_chars=200, max_lines=6)


async def test_an_eight_line_card_joined_with_u2028_is_a_422(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    quiet_jobs: None,
) -> None:
    page = await _gift_shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_gift(page, LS.join("12345678")))
    assert res.status_code == 422, res.text
    assert res.json()["detail"][0]["loc"] == ["body", "gift", "message"]
    mixed = "1\n2" + PS + "3\r\n4" + LS + "5\r6" + LS + "7"
    res = await anon_client.post(CHECKOUT, json=_gift(page, mixed))
    assert res.status_code == 422, res.text


async def test_a_forged_from_line_is_stored_as_lines_and_mailed_on_one(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, note=f"a{LS}From: x@y{LS}b"))
    assert res.status_code == 201, res.text
    txn = await _txn(db_session)
    assert txn.buyer_note == "a\nFrom: x@y\nb"
    text = orders.render_merchant_text(_row(txn.buyer_note), [], "Calm Shop", "https://x/o")
    lines = text.splitlines()  # every UAX #14 hard break, not just "\n"
    assert lines == text.split("\n")
    assert lines[1] == "Note from the buyer: a / From: x@y / b"
    assert sum(1 for line in lines if line.startswith("From: ")) == 1


@pytest.mark.parametrize(
    "hidden",
    [
        "\u200b",  # ZERO WIDTH SPACE
        "\u200e",  # LEFT-TO-RIGHT MARK
        "\u200f",  # RIGHT-TO-LEFT MARK
        "\u061c",  # ARABIC LETTER MARK
        "\ufeff",  # BOM / ZWNBSP
        "\u2060",  # WORD JOINER
        "\u2064",  # INVISIBLE PLUS
        "\U000e0001",  # LANGUAGE TAG
        "\U000e0041\U000e0042",  # tag letters: ASCII smuggled invisibly
        "\U000e007f",  # CANCEL TAG
        "\U000e0000",  # unassigned in the tag block (Cn, not Cf): stripped by range
        "\U000e0010",  # unassigned in the tag block (Cn, not Cf)
    ],
)
def test_invisible_format_characters_and_the_tag_block_are_stripped(hidden: str) -> None:
    assert clean_buyer_text(f"hi{hidden}there{hidden}", max_chars=500) == "hithere"


@pytest.mark.parametrize("kept", [ZWJ_FAMILY, HEART, "Zoë — 東京"])
def test_a_zwj_emoji_sequence_and_ordinary_text_are_kept_whole(kept: str) -> None:
    assert clean_buyer_text(f"Love {kept}", max_chars=200, max_lines=6) == f"Love {kept}"


def test_any_line_separator_left_in_a_row_is_a_break_to_the_mail_and_both_csvs() -> None:
    # A row written before this fix (or a ship-to field, L-1) can still hold one.
    legacy = f"one{LS}From: boss@example.com{PS}three\x85four"
    text = orders.render_merchant_text(_row(legacy), [], "Calm Shop", "https://x/o")
    assert text.splitlines()[1] == (
        "Note from the buyer: one / From: boss@example.com / three / four"
    )
    assert text.splitlines() == text.split("\n")
    assert orders._cell(f"a{LS}b{PS}c\x85d\x0be\x0cf\ng") == "a / b / c / d / e / f / g"


# --- Review #2: the response says what was recorded ------------------------------------------


async def test_the_checkout_response_says_whether_it_recorded_a_gift(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    quiet_jobs: None,
) -> None:
    page = await _gift_shop(db_session)
    gift = await anon_client.post(CHECKOUT, json=_gift(page))
    assert gift.status_code == 201, gift.text
    assert gift.json()["is_gift"] is True
    plain = await anon_client.post(CHECKOUT, json=_checkout(page))
    assert plain.status_code == 201, plain.text
    assert plain.json()["is_gift"] is False


# --- Review #4: an unknown browser zone is ignored, never a 422 -------------------------------


async def test_an_unknown_browser_zone_falls_back_and_never_refuses_the_list(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _order(db_session, at=_at("2026-09-20"), ship=ANN)
    await _site_zone(db_session, "America/Chicago")
    for url in (ORDERS, SHIPPING_CSV, BOOKS_CSV):
        res = await editor_client.get(url, params={"tz": "Mars/Olympus_Mons"})
        assert res.status_code == 200, (url, res.text)
    page = (await editor_client.get(ORDERS, params={"tz": "Mars/Olympus_Mons"})).json()
    assert page["shop_timezone"] == "America/Chicago" and page["total"] == 1
    await _site_zone(db_session, None)
    res = await editor_client.get(ORDERS, params={"tz": "Mars/Olympus_Mons"})
    assert res.status_code == 200, res.text
    assert res.json()["shop_timezone"] == "UTC" and res.json()["total"] == 1


# --- Review #7 / Orly I-2: the edges are a 422, never a 500 -----------------------------------


@pytest.mark.parametrize(
    "params",
    [
        {"placed_to": "9999-12-31"},
        {"placed_from": "0001-01-01"},
        {"placed_from": "1999-12-31"},
        {"placed_to": "2101-01-01"},
        {"page": 10_001},
        {"page": 10**15},
    ],
)
async def test_a_filter_outside_its_range_is_a_422_never_a_500(
    params: dict[str, Any], editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _site_zone(db_session, "Pacific/Kiritimati")
    for url in (ORDERS, SHIPPING_CSV, BOOKS_CSV):
        res = await editor_client.get(url, params=params)
        assert res.status_code == 422, (url, params, res.text)


async def test_the_range_edges_themselves_are_honoured(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _site_zone(db_session, "Pacific/Kiritimati")
    await _order(db_session, at=_at("2026-09-20"), ship=ANN)
    res = await editor_client.get(
        ORDERS, params={"placed_from": "2000-01-01", "placed_to": "2100-12-31", "page": 10_000}
    )
    assert res.status_code == 200, res.text
    assert res.json()["total"] == 1 and res.json()["items"] == []


# --- Review #6: the shipping CSV lists what goes in the box -----------------------------------


async def test_shipping_csv_items_count_and_skus_are_physical_goods_only(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _site_zone(db_session, None)
    workshop = ("Tea Workshop", 3, 2500, "WS-1", None)
    tea = ("Calm Tea", 2, 1600, "CT-S", ("Size", "Small"))
    row = await _order(db_session, at=_at("2026-09-20"), ship=ANN, lines=(tea, workshop))
    await db_session.execute(
        update(EcomTransactionLine)
        .where(EcomTransactionLine.transaction_id == row.id, EcomTransactionLine.sku == "WS-1")
        .values(sellable_kind="service")
    )
    await db_session.commit()
    (out,) = _rows((await editor_client.get(SHIPPING_CSV)).content.decode())
    assert out["Items"] == "2 × Calm Tea (Small)"
    assert out["Item Count"] == "2"
    assert out["SKUs"] == "CT-S"
    assert out["Order Total"] == f"{row.amount_cents / 100:.2f}"  # the money is the order's


# --- Review #5 / Orly L-2: the purge ----------------------------------------------------------

_DAY = timedelta(days=1)


async def _lapsed_gift(db: AsyncSession, *, provider_ref: str | None = None) -> EcomTransaction:
    now = datetime.now(UTC)
    row = await _order(db, at=now - 40 * _DAY, ship=MARGARET, state="pending_payment")
    row.expires_at = now - 40 * _DAY
    row.is_gift = True
    row.gift_message = "Love, Ann"
    row.buyer_note = "ring twice"
    row.provider_ref = provider_ref
    await db.commit()
    return row


async def test_a_captured_charge_whose_webhook_was_lost_keeps_its_recipient(
    db_session: AsyncSession,
) -> None:
    captured = await _lapsed_gift(db_session, provider_ref="60123456789")
    lapsed = await _lapsed_gift(db_session)
    count = await order_extras.purge_lapsed_gift_checkouts(db_session, now=datetime.now(UTC))
    assert count == 1
    for row in (captured, lapsed):
        await db_session.refresh(row)
    assert (captured.ship_name, captured.gift_message) == ("Margaret Lee", "Love, Ann")
    assert (lapsed.ship_name, lapsed.gift_message, lapsed.buyer_note) == (None, None, None)


async def test_a_row_another_purge_cleared_first_is_not_counted_again(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = await _lapsed_gift(db_session)
    real = db_session.execute
    calls = 0

    async def _execute(stmt: Any, *a: Any, **kw: Any) -> Any:
        # Between this purge's SELECT and its UPDATE, a concurrent purge clears the same row.
        nonlocal calls
        calls += 1
        result = await real(stmt, *a, **kw)
        if calls == 1:
            await real(
                update(EcomTransaction)
                .where(EcomTransaction.id == row.id)
                .values({col.key: None for col in order_extras._GIFT_PII})
            )
        return result

    monkeypatch.setattr(db_session, "execute", _execute)
    count = await order_extras.purge_lapsed_gift_checkouts(db_session, now=datetime.now(UTC))
    monkeypatch.undo()
    assert count == 0
    found = await db_session.execute(
        select(EcomTransaction.ship_name).where(EcomTransaction.id == row.id)
    )
    assert found.scalar_one() is None
