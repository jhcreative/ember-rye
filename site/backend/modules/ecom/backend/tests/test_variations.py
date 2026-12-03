"""Variations (ECOM-VAR-01, BACKLOG-0188) — the picture follows the choice, and a price-only
option set adjusts the price without forking the count.

Vendored-instance context. The rulings, each with its AC: a value image is set once per VALUE
and resolves on every combination containing it (AC-VAR.1); a price-only set leaves every count
byte-identical and rides on the unit price at the till (AC-VAR.4); the editor's refusals are the
API's own sentences (AC-VAR.5); both travel in the export and an older bundle imports with
neither (AC-VAR.7).
"""

from __future__ import annotations

import uuid

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media, Page
from modules.ecom.backend.models import (
    EcomOptionValue,
    EcomSellableVariant,
    EcomTransactionLine,
    SellableExt,
)
from modules.ecom.backend.portability import clear_module, export_module, import_module
from modules.ecom.backend.reservation import consume_stock
from modules.email.backend.models import EmailConfig

VARIANTS = "/api/modules/ecom/sellables/{page_id}/variants"
SELLABLE = "/api/modules/ecom/sellables/{page_id}"
CHECKOUT = "/api/modules/ecom/checkout"
SHIP = {
    "name": "John Hiemstra",
    "line1": "84 Bellows Street",
    "city": "Northampton",
    "postal_code": "01060",
    "country": "US",
}


async def _pendant(db_session: AsyncSession, *, price_cents: int = 4200) -> Page:
    page = Page(
        slug=f"pend-{uuid.uuid4().hex[:8]}", title="Twelve houses pendant", status="published"
    )
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=price_cents,
            currency="USD",
            inventory_units=10,
        )
    )
    await db_session.commit()
    return page


async def _photo(db_session: AsyncSession) -> uuid.UUID:
    mid = uuid.uuid4()
    db_session.add(
        Media(
            id=mid,
            filename="gold.png",
            content_type="image/png",
            size_bytes=10,
            storage_key=f"media/{mid}.png",
        )
    )
    await db_session.commit()
    return mid


async def _configure_list(db_session: AsyncSession) -> None:
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    await db_session.commit()


def _metal(
    value: str, *, count: int, length: str | None = None, price: int | None = None
) -> dict[str, object]:
    body: dict[str, object] = {
        "option_1_key": "metal",
        "option_1_value": value,
        "count_available": count,
    }
    if length is not None:
        body["option_2_key"] = "length"
        body["option_2_value"] = length
    if price is not None:
        body["price_cents"] = price
    return body


# --- 1a: the picture follows the choice -------------------------------------------------


async def test_a_value_image_resolves_on_every_combination_containing_it(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-VAR.1 — set ONCE on "metal: gold"; every gold combination resolves it, silver
    resolves the sellable's cover (null here), and removing it restores that."""
    page = await _pendant(db_session)
    gold = await _photo(db_session)
    rows = [
        _metal("silver", count=5, length='16"'),
        _metal("silver", count=5, length='18"'),
        _metal("gold", count=2, length='16"'),
        _metal("gold", count=2, length='18"'),
    ]
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": rows,
            "option_values": [{"key": "metal", "value": "gold", "image_media_id": str(gold)}],
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    metal = next(s for s in body["option_sets"] if s["key"] == "metal")
    assert metal["counts"] is True
    assert {d["value"]: d["image_media_id"] for d in metal["details"]} == {
        "silver": None,
        "gold": str(gold),
    }
    # Four offers — one per combination — and the cover follows the metal, not the length.
    assert len(body["offers"]) == 4
    by_options = {tuple(o["value"] for o in offer["options"]): offer for offer in body["offers"]}
    assert by_options[("gold", '16"')]["image_media_id"] == str(gold)
    assert by_options[("gold", '18"')]["image_media_id"] == str(gold)
    assert by_options[("silver", '16"')]["image_media_id"] is None
    # The public read says the same.
    pub = await anon_client.get(SELLABLE.format(page_id=page.id))
    assert pub.status_code == 200
    assert {d["value"]: d["image_media_id"] for d in pub.json()["option_sets"][0]["details"]}[
        "gold"
    ] == str(gold)

    # Remove it: same rows, no decoration → every offer resolves the sellable's cover.
    res = await editor_client.put(VARIANTS.format(page_id=page.id), json={"variants": rows})
    assert res.status_code == 200, res.text
    assert all(offer["image_media_id"] is None for offer in res.json()["offers"])
    assert (
        await db_session.execute(select(EcomOptionValue).where(EcomOptionValue.page_id == page.id))
    ).scalars().all() == []


async def test_an_unknown_picture_is_refused_in_words(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-VAR.5 — a pointer to nothing is a 422 sentence, not a database error."""
    page = await _pendant(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [_metal("gold", count=1)],
            "option_values": [
                {"key": "metal", "value": "gold", "image_media_id": str(uuid.uuid4())}
            ],
        },
    )
    assert res.status_code == 422, res.text
    assert "media library" in res.text


async def test_a_decoration_must_name_a_real_value(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-VAR.5 — a picture on a value that is not in the matrix decorates nothing."""
    page = await _pendant(db_session)
    gold = await _photo(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [_metal("silver", count=1)],
            "option_values": [{"key": "metal", "value": "gold", "image_media_id": str(gold)}],
        },
    )
    assert res.status_code == 422, res.text
    assert "not one of the combinations" in res.text


# --- 1b: a price-only option set -------------------------------------------------------


async def test_a_price_only_set_never_touches_a_count(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-VAR.4 — rows S(5)/G(2) plus engraving none/+$10: counts unchanged, four offers,
    the sold-out row stays sold out for both engraving values, a checkout of S+initials is
    priced row + 1000 and takes ONE from S."""
    await _configure_list(db_session)
    page = await _pendant(db_session, price_cents=4200)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [_metal("silver", count=5), _metal("gold", count=0, price=5200)],
            "price_only_key": "engraving",
            "option_values": [
                {"key": "engraving", "value": "none"},
                {"key": "engraving", "value": "initials", "price_delta_cents": 1000},
            ],
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["price_only_key"] == "engraving"
    engraving = body["option_sets"][1]
    assert engraving["counts"] is False and engraving["values"] == ["none", "initials"]
    assert [d["price_delta_cents"] for d in engraving["details"]] == [0, 1000]
    # The rows are untouched: two of them, counts as authored.
    rows = (
        (
            await db_session.execute(
                select(EcomSellableVariant).where(EcomSellableVariant.page_id == page.id)
            )
        )
        .scalars()
        .all()
    )
    assert sorted((r.option_1_value, r.count_available) for r in rows) == [
        ("gold", 0),
        ("silver", 5),
    ]
    assert body["variants"][0]["count_available"] == 5
    # Four offers, priced row + delta, availability the ROW's for both engraving values.
    offers = {tuple(o["value"] for o in offer["options"]): offer for offer in body["offers"]}
    assert set(offers) == {
        ("silver", "none"),
        ("silver", "initials"),
        ("gold", "none"),
        ("gold", "initials"),
    }
    assert offers[("silver", "none")]["price_display"] == "$42.00"
    assert offers[("silver", "initials")]["price_display"] == "$52.00"
    assert offers[("gold", "initials")]["price_cents"] == 6200
    assert offers[("gold", "none")]["availability"]["schema_org"] == "OutOfStock"
    assert offers[("gold", "initials")]["availability"]["schema_org"] == "OutOfStock"
    assert offers[("silver", "initials")]["availability"]["schema_org"] == "InStock"

    # The till: silver + initials → 42.00 + 10.00, both pairs on the line as text.
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 1,
                    "variant": [
                        {"key": "metal", "value": "silver"},
                        {"key": "engraving", "value": "initials"},
                    ],
                }
            ],
            "shipping": SHIP,
        },
    )
    assert res.status_code == 201, res.text
    out = res.json()
    assert out["lines"][0]["unit_price_cents"] == 5200
    assert out["lines"][0]["variant"] == [
        {"key": "metal", "value": "silver"},
        {"key": "engraving", "value": "initials"},
    ]
    # THE LINE keeps the counted pair in `variant_1` and the engraving in its OWN columns —
    # the hold and the consumption find the silver row by `variant_1/2` alone (R4).
    txn_id = uuid.UUID(out["transaction_id"])
    line_row = (
        await db_session.execute(
            select(EcomTransactionLine).where(EcomTransactionLine.transaction_id == txn_id)
        )
    ).scalar_one()
    assert (line_row.variant_1_key, line_row.variant_1_value, line_row.variant_2_key) == (
        "metal",
        "silver",
        None,
    )
    assert (line_row.option_key, line_row.option_value, line_row.option_delta_cents) == (
        "engraving",
        "initials",
        1000,
    )
    # Paid → consumed: ONE silver gone, gold untouched, the engraving consumed nothing of its own.
    await consume_stock(db_session, txn_id)
    await db_session.commit()
    after = await anon_client.get(SELLABLE.format(page_id=page.id))
    counts = {v["options"][0]["value"]: v["count_available"] for v in after.json()["variants"]}
    assert counts == {"silver": 4, "gold": 0}
    # And the HOLD counts against the silver row whatever the engraving: 4 left, one still
    # held by the pending order above, a checkout of 3 silver + none holds the rest, and a
    # further one (initials) is refused — the engraving never bought the row a second life.
    for qty, value, expect in ((3, "none", 201), (1, "initials", 409)):
        res = await anon_client.post(
            CHECKOUT,
            json={
                "email": "buyer@example.com",
                "lines": [
                    {
                        "page_id": str(page.id),
                        "quantity": qty,
                        "variant": [
                            {"key": "metal", "value": "silver"},
                            {"key": "engraving", "value": value},
                        ],
                    }
                ],
                "shipping": SHIP,
            },
        )
        assert res.status_code == expect, res.text

    # Skipping the engraving choice is refused in words — nobody is charged for a guess.
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 1,
                    "variant": [{"key": "metal", "value": "silver"}],
                }
            ],
            "shipping": SHIP,
        },
    )
    assert res.status_code == 409, res.text
    assert "engraving" in res.text


async def test_a_price_only_set_can_stand_alone(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-VAR.5 — no counted set at all: the sellable's own count governs (10 units), the
    offers are one per engraving value, and a checkout takes from the extension row."""
    await _configure_list(db_session)
    page = await _pendant(db_session, price_cents=4200)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [],
            "price_only_key": "engraving",
            "option_values": [
                {"key": "engraving", "value": "none"},
                {"key": "engraving", "value": "initials", "price_delta_cents": 1000},
            ],
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["variants"] == [] and len(body["option_sets"]) == 1
    assert [(o["options"][0]["value"], o["price_cents"]) for o in body["offers"]] == [
        ("none", 4200),
        ("initials", 5200),
    ]
    assert all(o["availability"]["schema_org"] == "InStock" for o in body["offers"])
    assert body["inventory_units"] == 10

    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 2,
                    "variant": [{"key": "engraving", "value": "initials"}],
                }
            ],
            "shipping": SHIP,
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["subtotal_cents"] == 10400
    # The extension row is what a paid order consumes — no variant row exists to take it from.
    await consume_stock(db_session, uuid.UUID(res.json()["transaction_id"]))
    await db_session.commit()
    after = await anon_client.get(SELLABLE.format(page_id=page.id))
    assert after.json()["inventory_units"] == 8


async def test_price_only_refusals_are_sentences(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-VAR.5 — a second price-only set (via the cap), an adjustment on a counted value, a
    price-only key that is also counted, and a negative adjustment: each its own refusal."""
    page = await _pendant(db_session, price_cents=4200)
    url = VARIANTS.format(page_id=page.id)
    # three sets in total
    res = await editor_client.put(
        url,
        json={
            "variants": [_metal("silver", count=1, length='16"')],
            "price_only_key": "engraving",
            "option_values": [{"key": "engraving", "value": "none"}],
        },
    )
    assert res.status_code == 422 and "at most two option sets" in res.text
    # an adjustment on a counted value
    res = await editor_client.put(
        url,
        json={
            "variants": [_metal("silver", count=1)],
            "option_values": [{"key": "metal", "value": "silver", "price_delta_cents": 500}],
        },
    )
    assert res.status_code == 422 and "counts stock" in res.text
    # the price-only key is also a counted key
    res = await editor_client.put(
        url,
        json={
            "variants": [_metal("silver", count=1)],
            "price_only_key": "metal",
            "option_values": [{"key": "metal", "value": "silver"}],
        },
    )
    assert res.status_code == 422 and "cannot be both" in res.text
    # a negative adjustment is refused at the edge — an adjustment ADDS; price the base at the
    # cheapest option (Cesar's cold review #5/#6: the editor cannot express a negative, and a
    # scripted one was rewritten to 0 by the next autosave)
    res = await editor_client.put(
        url,
        json={
            "variants": [_metal("silver", count=1)],
            "price_only_key": "discount",
            "option_values": [{"key": "discount", "value": "staff", "price_delta_cents": -5000}],
        },
    )
    assert res.status_code == 422 and "price_delta_cents" in res.text
    # a price-only set with no values
    res = await editor_client.put(
        url, json={"variants": [_metal("silver", count=1)], "price_only_key": "engraving"}
    )
    assert res.status_code == 422 and "needs at least one value" in res.text


# --- portability -----------------------------------------------------------------------


async def test_decorations_travel_and_an_older_bundle_imports_with_none(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-VAR.7 — export carries `option_values` and `price_only_key`; import restores both;
    a bundle from before ecom13 imports and every set counts."""
    page = await _pendant(db_session)
    gold = await _photo(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [_metal("silver", count=5), _metal("gold", count=2)],
            "price_only_key": "engraving",
            "option_values": [
                {"key": "metal", "value": "gold", "image_media_id": str(gold)},
                {"key": "engraving", "value": "none"},
                {"key": "engraving", "value": "initials", "price_delta_cents": 1000},
            ],
        },
    )
    assert res.status_code == 200, res.text
    await db_session.commit()

    data = await export_module(db_session)
    assert "option_values" in data and len(data["option_values"]) == 3
    ext = next(s for s in data["sellable_ext"] if s["page_id"] == str(page.id))
    assert ext["price_only_key"] == "engraving"
    assert {v["option_value"]: v["price_delta_cents"] for v in data["option_values"]} == {
        "gold": 0,
        "none": 0,
        "initials": 1000,
    }

    # Round trip: the seam's own clear, then the bundle back.
    await clear_module(db_session)
    await import_module(db_session, data)
    await db_session.commit()
    back = (
        (
            await db_session.execute(
                select(EcomOptionValue).where(EcomOptionValue.page_id == page.id)
            )
        )
        .scalars()
        .all()
    )
    assert {
        (v.option_key, v.option_value, v.price_delta_cents, v.image_media_id) for v in back
    } == {
        ("metal", "gold", 0, gold),
        ("engraving", "none", 0, None),
        ("engraving", "initials", 1000, None),
    }
    ext_row = await db_session.get(SellableExt, page.id)
    assert ext_row is not None and ext_row.price_only_key == "engraving"

    # An OLDER bundle: no `option_values` key, no `price_only_key` column.
    older = {k: v for k, v in data.items() if k != "option_values"}
    older["sellable_ext"] = [
        {k: v for k, v in s.items() if k != "price_only_key"} for s in older["sellable_ext"]
    ]
    await clear_module(db_session)
    await import_module(db_session, older)
    await db_session.commit()
    ext_row = await db_session.get(SellableExt, page.id)
    assert ext_row is not None and ext_row.price_only_key is None
    assert (await db_session.execute(select(EcomOptionValue))).scalars().all() == []
