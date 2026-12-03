"""BACKLOG-0331 — the ship-to fields are normalised like the note (Orly's L-1,
docs/security/reviews/2026-10-02-v102-ecom.md). Red first: each hostile case below was stored as
typed before the fix.

- an RLO in `line1` and a tag character in `city` are stripped (invisible, never meant);
- a `\\n` or a U+2028 in `name` (or any one-line field) is a 422 naming the field;
- the merchant's text keeps exactly one `From:`;
- an ordinary address round-trips through the recognition prefill unchanged, and a legacy row
  that no longer passes is not offered back rather than a 500.

Vendored-instance context, like every module test. The fixtures are 0323's, 0324's and 0325's.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend import orders
from modules.ecom.backend.models import EcomRecognition, EcomTransaction, EcomTransactionLine
from modules.ecom.backend.order_extras import clean_buyer_text
from modules.ecom.backend.routes._common import _RECOGNITION_COOKIE, _hash_token
from modules.ecom.backend.schemas import ShippingIn
from modules.ecom.backend.tests import test_gift_0325 as gift_0325
from modules.ecom.backend.tests.test_buyer_note_0324 import SHIP, _checkout, _shop, _txn
from modules.ecom.backend.tests.test_gift_0325 import CHECKOUT, _gift, _gift_shop, _recognised
from modules.ecom.backend.tests.test_order_history_0323 import (
    ANN,
    SHIPPING_CSV,
    _at,
    _order,
    _rows,
)

RLO, PDF = "‮", "‬"  # RIGHT-TO-LEFT OVERRIDE, POP DIRECTIONAL FORMATTING
LS, PS = " ", " "  # LINE SEPARATOR, PARAGRAPH SEPARATOR
TAG_A = "\U000e0041"  # TAG LATIN CAPITAL LETTER A: ASCII smuggled invisibly
quiet_jobs = gift_0325.quiet_jobs  # 0325's no-op ESP push, as a fixture here too


def _ship(**over: Any) -> dict[str, Any]:
    return {**SHIP, **over}


# --- invisible characters are stripped, the address is stored as the buyer sees it -------------


async def test_a_bidi_override_in_line1_and_a_tag_character_in_city_are_stripped(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    hostile = _ship(line1=f"12 {RLO}tS mlE{PDF}", city=f"Day{TAG_A}ton{TAG_A}")
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=hostile))
    assert res.status_code == 201, res.text
    txn = await _txn(db_session)
    assert txn.ship_line1 == "12 tS mlE"  # the override is gone: what prints is what is stored
    assert txn.ship_city == "Dayton"
    text = orders.render_merchant_text(txn, [], "Calm Shop", "https://x/o")
    assert RLO not in text and TAG_A not in text
    assert sum(1 for line in text.splitlines() if line.startswith("From: ")) == 1


# --- a line break in a one-line field is a 422 that names the field ----------------------------


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("name", "Ann Lee\nFrom: boss@example.com"),
        ("name", f"Ann Lee{LS}From: boss@example.com"),
        ("name", f"Ann{PS}Lee"),
        ("line1", "12 Elm St\r\nShip to: elsewhere"),
        ("line2", "Apt 4\rFloor 2"),
        ("city", f"Dayton{LS}Ohio"),
        ("region", "O\nH"),
        ("postal_code", f"45402{LS}9"),
        ("country", "US\nCA"),
    ],
)
async def test_a_line_break_in_a_ship_to_field_is_a_422_naming_the_field(
    anon_client: AsyncClient, db_session: AsyncSession, field: str, value: str
) -> None:
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=_ship(**{field: value})))
    assert res.status_code == 422, res.text
    first = res.json()["detail"][0]
    assert first["loc"] == ["body", "shipping", field]
    assert first["msg"].endswith("must be one line")


async def test_a_required_field_that_is_only_invisible_characters_is_a_422(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=_ship(name=f"{RLO}​")))
    assert res.status_code == 422, res.text
    assert res.json()["detail"][0]["loc"] == ["body", "shipping", "name"]
    assert res.json()["detail"][0]["msg"].endswith("is required")


async def test_an_invisible_optional_field_is_stored_as_absent(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=_ship(line2="﻿ ")))
    assert res.status_code == 201, res.text
    assert (await _txn(db_session)).ship_line2 is None


async def test_the_gift_recipients_name_is_held_to_the_same_rule(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _gift_shop(db_session)
    body = _gift(page)
    body["shipping"] = {**body["shipping"], "name": f"Margaret Lee{LS}From: buyer@example.com"}
    res = await anon_client.post(CHECKOUT, json=body)
    assert res.status_code == 422, res.text
    assert res.json()["detail"][0]["loc"] == ["body", "shipping", "name"]


def test_a_one_line_cap_says_one_line() -> None:
    with pytest.raises(ValueError, match="must be one line"):
        clean_buyer_text("a\nb", max_chars=200, max_lines=1)


# --- the recognition prefill: an ordinary address unchanged, a legacy row never a 500 ----------


async def test_an_ordinary_address_round_trips_through_the_prefill_unchanged(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    typed = {
        "name": "Zoë O'Brien-Núñez",
        "line1": "12 Elm St.",
        "line2": "Apt 4 — rear door",
        "city": "Dayton",
        "region": "OH",
        "postal_code": "45402-1234",
        "country": "United States",
    }
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=typed))
    assert res.status_code == 201, res.text
    known = await _recognised(db_session, anon_client, "buyer@example.com")
    assert known["shipping"] == typed


async def test_a_legacy_row_that_no_longer_passes_is_not_offered_back(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    # Stored before 0331, which the ticket leaves as it is. The prefill must not become a 500.
    await _order(db_session, at=_at("2026-09-01"), ship={**ANN, "ship_name": "Ann\nLee"})
    known = await _recognised(db_session, anon_client, "buyer@example.com")
    assert known["shipping"] is None
    assert known["greeting_name"] is None  # review #1: the greeting never reads the raw row


@pytest.mark.parametrize(
    ("stored", "greeted"),
    [
        (f"{RLO}Ann{PDF}", "Ann"),  # invisible: stripped, the name kept
        ("Ann\nFrom: boss@example.com", None),  # a line break: no greeting at all
        (f"Ann{LS}Lee", None),
        (None, "Ann Lee"),  # no stored greeting: the CLEANED prefill's name
    ],
)
async def test_the_greeting_is_cleaned_like_the_address(
    anon_client: AsyncClient, db_session: AsyncSession, stored: str | None, greeted: str | None
) -> None:
    # Review #1: `greeting_name` was returned raw, from the token row or the last ship_name.
    await _order(db_session, at=_at("2026-09-01"), ship={**ANN, "ship_name": f"Ann {RLO}Lee"})
    token = f"tok-{uuid.uuid4().hex}"
    rec = EcomRecognition(
        id=uuid.uuid4(), token_hash=_hash_token(token), tenant_id="default",
        normalized_email="buyer@example.com", greeting_name=stored,
        expires_at=datetime.now(UTC) + timedelta(days=30),
    )  # fmt: skip
    db_session.add(rec)
    await db_session.flush()
    # BACKLOG-0528: the prefill reads only orders bound to the token.
    await db_session.execute(update(EcomTransaction).values(recognition_id=rec.id))
    await db_session.commit()
    anon_client.cookies.set(_RECOGNITION_COOKIE, token)
    res = await anon_client.get("/api/modules/ecom/recognition")
    assert res.status_code == 200, res.text
    assert res.json()["greeting_name"] == greeted
    assert res.json()["shipping"]["name"] == "Ann Lee"


# =================================================================================================
# John, 2026-10-04: "just test the f*** out of it". Every field x every hostile class, each cap,
# real international addresses, a gift recipient, and the three surfaces a cleaned order reaches.
# =================================================================================================

#: A valid value per field, and its cap (the published `maxLength`, counted again after cleaning).
BASE: dict[str, str] = {
    "name": "Ann Lee",
    "line1": "12 Elm St",
    "line2": "Apt 4",
    "city": "Dayton",
    "region": "OH",
    "postal_code": "45402",
    "country": "US",
}
CAPS = {"name": 200, "line1": 200, "line2": 200, "city": 120, "region": 120, "postal_code": 40,
        "country": 100}  # fmt: skip
FIELDS = list(BASE)

#: Every line break a renderer draws: refused (422 naming the field), never folded.
#: Orly's ruling (review #4): VT, FF and NEL are UAX #14 hard breaks too, so they are refused.
BREAKS = {"LF": "\n", "CR": "\r", "CRLF": "\r\n", "U+2028": LS, "U+2029": PS,
          "VT": "\x0b", "FF": "\x0c", "NEL": "\x85"}  # fmt: skip

#: Invisible and control characters: stripped, so the stored value is exactly what the buyer sees.
#: ZWNJ is KEPT beside ZWJ (Orly, review #3: orthographic in Persian and Indic); TAB becomes a
#: space (review #4), tested on its own below.
STRIPPED = {
    "U+202A LRE": "\u202a", "U+202B RLE": "\u202b", "U+202C PDF": "\u202c",
    "U+202D LRO": "\u202d", "U+202E RLO": "\u202e", "U+2066 LRI": "\u2066",
    "U+2067 RLI": "\u2067", "U+2068 FSI": "\u2068", "U+2069 PDI": "\u2069",
    "U+200B ZWSP": "\u200b", "U+200E LRM": "\u200e",
    "U+200F RLM": "\u200f", "U+FEFF BOM": "\ufeff", "U+2060 WJ": "\u2060",
    "tag A": "\U000e0041", "tag CANCEL": "\U000e007f", "tag Cn": "\U000e0010",
    "C0 NUL": "\x00", "C0 BEL": "\x07", "C0 ESC": "\x1b", "C0 US": "\x1f", "DEL": "\x7f",
    "C1 PAD": "\x80",
    "C1 CSI": "\x9b", "C1 APC": "\x9f",
}  # fmt: skip


def _salted(field: str, hidden: str) -> str:
    base = BASE[field]
    return f"{base[:1]}{hidden}{base[1:]}{hidden}"


@pytest.mark.parametrize("field", FIELDS)
@pytest.mark.parametrize("hidden", list(STRIPPED.values()), ids=list(STRIPPED))
def test_every_field_strips_every_invisible_class(field: str, hidden: str) -> None:
    ship = ShippingIn(**{**BASE, field: _salted(field, hidden)})
    assert getattr(ship, field) == BASE[field]


@pytest.mark.parametrize("field", FIELDS)
@pytest.mark.parametrize("brk", list(BREAKS.values()), ids=list(BREAKS))
def test_every_field_refuses_every_line_break(field: str, brk: str) -> None:
    with pytest.raises(ValidationError) as caught:
        ShippingIn(**{**BASE, field: f"{BASE[field][:1]}{brk}{BASE[field][1:]}"})
    (err,) = caught.value.errors()
    assert err["loc"] == (field,) and err["msg"].endswith("must be one line")


@pytest.mark.parametrize("field", FIELDS)
@pytest.mark.parametrize("brk", list(BREAKS.values()), ids=list(BREAKS))
async def test_every_line_break_in_every_field_is_a_422_naming_it_over_http(
    anon_client: AsyncClient, db_session: AsyncSession, field: str, brk: str
) -> None:
    page = await _shop(db_session)
    value = f"{BASE[field][:1]}{brk}{BASE[field][1:]}"
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=_ship(**{field: value})))
    assert res.status_code == 422, res.text
    assert [e["loc"] for e in res.json()["detail"]] == [["body", "shipping", field]]


@pytest.mark.parametrize(
    "kept",
    [
        "\U0001f469\u200d\U0001f469\u200d\U0001f467",  # family emoji, two ZWJs
        "\u0915\u094d\u200d\u0937",  # Devanagari half-form with ZWJ (क्‍ष)
        "\u0d28\u0d4d\u200d",  # Malayalam chillu written with ZWJ
        "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",  # Persian with ZWNJ (review #3)
        "\u0915\u094d\u200c\u0937",  # Devanagari explicit halant with ZWNJ (review #3)
    ],
)
@pytest.mark.parametrize("field", FIELDS)
def test_zwj_and_zwnj_survive_in_every_field(field: str, kept: str) -> None:
    value = f"{BASE[field]} {kept}"
    assert getattr(ShippingIn(**{**BASE, field: value}), field) == value


@pytest.mark.parametrize("field", FIELDS)
def test_a_tab_becomes_one_space_in_every_field(field: str) -> None:
    value = f"{BASE[field][:1]}\t{BASE[field][1:]}"
    assert getattr(ShippingIn(**{**BASE, field: value}), field) == value.replace("\t", " ")


def test_zwnj_is_kept_in_the_note_and_the_card_and_vt_ff_nel_count_as_lines() -> None:
    persian = "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"
    assert clean_buyer_text(persian, max_chars=500) == persian
    assert clean_buyer_text("a\x0bb\x0cc\x85d", max_chars=500) == "a\nb\nc\nd"
    with pytest.raises(ValueError, match="6 lines"):
        clean_buyer_text("\x0b".join("1234567"), max_chars=200, max_lines=6)
    assert clean_buyer_text("tab\there", max_chars=500) == "tab here"


async def test_cleaning_below_a_fields_minimum_is_a_422(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    # Review #5: "U" + ZWSP passed `min_length=2` raw and was stored as "U".
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=_ship(country="U\u200b")))
    assert res.status_code == 422, res.text
    (err,) = res.json()["detail"]
    assert err["loc"] == ["body", "shipping", "country"]
    assert err["msg"].endswith("must be at least 2 characters")


# --- each field at its cap and at cap + 1 ----------------------------------------------------


@pytest.mark.parametrize("field", FIELDS)
def test_each_field_is_accepted_at_its_cap(field: str) -> None:
    value = "é" * CAPS[field]  # a non-ASCII character counts as one, like the database's varchar
    assert getattr(ShippingIn(**{**BASE, field: value}), field) == value


@pytest.mark.parametrize("field", FIELDS)
async def test_each_field_one_over_its_cap_is_a_422_naming_it(
    anon_client: AsyncClient, db_session: AsyncSession, field: str
) -> None:
    page = await _shop(db_session)
    over = _ship(**{field: "x" * (CAPS[field] + 1)})
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=over))
    assert res.status_code == 422, res.text
    detail = res.json()["detail"]
    assert [e["loc"] for e in detail] == [["body", "shipping", field]]
    assert detail[0]["type"] == "string_too_long"


@pytest.mark.parametrize("field", FIELDS)
def test_the_cap_is_held_on_the_raw_value_and_counted_again_after_cleaning(field: str) -> None:
    cap = CAPS[field]
    # One short of the cap plus an invisible: stored one short, the invisible gone.
    assert getattr(ShippingIn(**{**BASE, field: "a" * (cap - 1) + RLO}), field) == "a" * (cap - 1)
    # At the cap plus an invisible: the raw bound refuses it (the published `maxLength`).
    with pytest.raises(ValidationError):
        ShippingIn(**{**BASE, field: "a" * cap + RLO})


# --- real international addresses round-trip unchanged ----------------------------------------

HINDI_NAME = "\u0932\u0915\u094d\u200d\u0937\u094d\u092e\u0940 \u0936\u0930\u094d\u092e\u093e"
HINDI_STREET = (
    "12 \u092e\u0939\u093e\u0924\u094d\u092e\u093e \u0917\u093e\u0902\u0927\u0940 "
    "\u092e\u093e\u0930\u094d\u0917"
)
HINDI_CITY = "\u0928\u0908 \u0926\u093f\u0932\u094d\u0932\u0940"
FAMILY = "\U0001f469\u200d\U0001f469\u200d\U0001f467"
INTERNATIONAL: dict[str, dict[str, str | None]] = {
    "accents": {
        "name": "Zoë Ångström-Núñez",
        "line1": "Rua São João, 1500",
        "line2": "Apto 12",
        "city": "São Paulo",
        "region": "SP",
        "postal_code": "01046-010",
        "country": "Brasil",
    },
    "german": {
        "name": "Jürgen Weiß",
        "line1": "Hauptstraße 5",
        "line2": None,
        "city": "München",
        "region": "Bayern",
        "postal_code": "80331",
        "country": "Deutschland",
    },
    "japanese": {
        "name": "山田太郎",
        "line1": "千代田区丸の内1-1-1",
        "line2": "東京ビル 3階",
        "city": "東京都",
        "region": None,
        "postal_code": "100-0005",
        "country": "日本",
    },
    "chinese": {
        "name": "李小龙",
        "line1": "朝阳区建国路88号",
        "line2": None,
        "city": "北京市",
        "region": "北京",
        "postal_code": "100022",
        "country": "中国",
    },
    "arabic": {
        "name": "فاطمة الزهراء",
        "line1": "شارع الملك فهد ١٢",
        "line2": None,
        "city": "الرياض",
        "region": None,
        "postal_code": "12271",
        "country": "المملكة العربية السعودية",
    },
    "hindi_zwj": {
        "name": HINDI_NAME,
        "line1": HINDI_STREET,
        "line2": None,
        "city": HINDI_CITY,
        "region": "Delhi",
        "postal_code": "110001",
        "country": "India",
    },
    "persian_zwnj": {
        "name": "\u0632\u0647\u0631\u0627 \u0646\u06cc\u06a9\u200c\u0646\u0627\u0645",
        "line1": (
            "\u062e\u06cc\u0627\u0628\u0627\u0646 "
            "\u0645\u06cc\u200c\u0631\u062f\u0627\u0645\u0627\u062f"
        ),
        "line2": None,
        "city": "\u062a\u0647\u0631\u0627\u0646",
        "region": None,
        "postal_code": "1969764499",
        "country": "\u0627\u06cc\u0631\u0627\u0646",
    },
    "hindi_zwnj": {
        "name": "\u0930\u093e\u091c\u094d\u200c\u0915\u0941\u092e\u093e\u0930",
        "line1": "5 \u092e\u0939\u093e\u0924\u094d\u200c\u092e\u093e \u0930\u094b\u0921",
        "line2": None,
        "city": "Mumbai",
        "region": "Maharashtra",
        "postal_code": "400001",
        "country": "India",
    },
    "emoji_name": {
        "name": f"Ann {FAMILY} Lee",
        "line1": "12 Elm St.",
        "line2": "Apt 4 — rear door",
        "city": "Dayton",
        "region": "OH",
        "postal_code": "45402-1234",
        "country": "United States",
    },
}


@pytest.mark.parametrize("typed", list(INTERNATIONAL.values()), ids=list(INTERNATIONAL))
async def test_an_international_address_is_stored_and_prefilled_unchanged(
    anon_client: AsyncClient, db_session: AsyncSession, typed: dict[str, Any]
) -> None:
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=typed))
    assert res.status_code == 201, res.text
    txn = await _txn(db_session)
    assert {f: getattr(txn, f"ship_{f}") for f in FIELDS} == typed
    known = await _recognised(db_session, anon_client, "buyer@example.com")
    assert known["shipping"] == typed


# --- a gift recipient's address ---------------------------------------------------------------


async def test_a_gift_recipients_address_is_cleaned_and_kept_out_of_the_prefill(
    anon_client: AsyncClient, db_session: AsyncSession, quiet_jobs: None
) -> None:
    page = await _gift_shop(db_session)
    body = _gift(page)
    body["shipping"] = {
        "name": f"{RLO}Margaret{TAG_A} Lee\u200b",
        "line1": f"4 Willow{PDF} Bend\x1b",
        "city": "Na\u2066ples\u2069",
        "region": "FL",
        "postal_code": "34102\ufeff",
        "country": "US",
    }
    res = await anon_client.post(CHECKOUT, json=body)
    assert res.status_code == 201, res.text
    txn = await _txn(db_session)
    assert txn.is_gift is True
    stored = (txn.ship_name, txn.ship_line1, txn.ship_city, txn.ship_postal_code)
    assert stored == ("Margaret Lee", "4 Willow Bend", "Naples", "34102")


# --- the merchant text, the receipt and the shipping CSV for a cleaned order -------------------


async def test_a_cleaned_order_reaches_the_mail_the_receipt_and_the_shipping_csv_clean(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    hidden = "".join(STRIPPED.values())
    # Every class lands somewhere: field i carries every 7th class, so each raw value stays
    # under its cap (the raw bound is the published `maxLength`).
    hostile = {f: _salted(f, hidden[i :: len(FIELDS)]) for i, f in enumerate(FIELDS)}
    res = await anon_client.post(CHECKOUT, json=_checkout(page, shipping=hostile))
    assert res.status_code == 201, res.text
    txn = await _txn(db_session)
    assert {f: getattr(txn, f"ship_{f}") for f in FIELDS} == BASE
    await db_session.execute(update(EcomTransaction).values(state="paid"))
    await db_session.commit()
    await db_session.refresh(txn)
    lines = list((await db_session.execute(select(EcomTransactionLine))).scalars().all())

    mail = orders.render_merchant_text(txn, lines, "Calm Shop", "https://x/o")
    receipt = orders.render_receipt_text(txn, lines, "Calm Shop")
    csv_text = (await editor_client.get(SHIPPING_CSV)).content.decode()
    assert csv_text.startswith("\ufeff")  # the file's own BOM, for Excel; not the buyer's
    for surface in (mail, receipt, csv_text[1:]):
        assert [hex(ord(ch)) for ch in hidden if ch in surface] == []
    for text in (mail, receipt):
        assert text.splitlines() == text.split("\n")  # no hard break but "\n" anywhere
    assert sum(1 for line in mail.splitlines() if line.startswith("From: ")) == 1
    ship_block = mail.splitlines()[mail.splitlines().index("Ship to:") + 1 :][:5]
    assert ship_block == ["Ann Lee", "12 Elm St", "Apt 4", "Dayton", "OH 45402"]
    receipt_lines = receipt.splitlines()
    at = receipt_lines.index("Shipping to:")
    assert receipt_lines[at + 1 : at + 7] == [
        "Ann Lee",
        "12 Elm St",
        "Apt 4",
        "Dayton",
        "OH 45402",
        "US",
    ]
    (row,) = _rows(csv_text)
    assert (row["Name"], row["Address Line 1"], row["Address Line 2"], row["City"]) == (
        "Ann Lee", "12 Elm St", "Apt 4", "Dayton",
    )  # fmt: skip
    assert (row["State"], row["Zip"], row["Country"]) == ("OH", "45402", "US")
