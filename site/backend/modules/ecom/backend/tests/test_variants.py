"""Variants — two option sets, keys and values the author's (ECOM-FRESH-M2g).

Vendored-instance context. The story's settled rulings, each with the AC it proves: price
and stock live on the combination, all three facets carry them, and the countable resource
is on the row that is BOUGHT.
"""

from __future__ import annotations

import uuid

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import EcomSellableVariant, SellableExt
from modules.email.backend.models import EmailConfig

VARIANTS = "/api/modules/ecom/sellables/{page_id}/variants"
SELLABLE = "/api/modules/ecom/sellables/{page_id}"
CHECKOUT = "/api/modules/ecom/checkout"


async def _shirt(db_session: AsyncSession, *, price_cents: int = 2800) -> Page:
    page = Page(slug=f"sell-{uuid.uuid4().hex[:8]}", title="Ember & Rye tee", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=price_cents,
            currency="USD",
            inventory_units=99,
        )
    )
    await db_session.commit()
    return page


async def _service(db_session: AsyncSession) -> Page:
    page = Page(
        slug=f"svc-{uuid.uuid4().hex[:8]}", title="Private Event Planning", status="published"
    )
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="service",
            price_cents=50000,
            currency="USD",
            bookable="offered",
        )
    )
    await db_session.commit()
    return page


def _size(value: str, *, count: int, price: int | None = None) -> dict[str, object]:
    body: dict[str, object] = {
        "option_1_key": "Size",
        "option_1_value": value,
        "count_available": count,
    }
    if price is not None:
        body["price_cents"] = price
    return body


# --- authoring ---------------------------------------------------------------


async def test_keys_and_values_are_entirely_the_authors(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.01 — no blessed names, no code path that special-cases "Size"."""
    page = await _shirt(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [
                {"option_1_key": "Roast", "option_1_value": "Dark", "count_available": 4},
                {"option_1_key": "Roast", "option_1_value": "Light", "count_available": 2},
            ]
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    # The set as the author named it — the decorations ride beside (ECOM-VAR-01) and say
    # nothing here: every value counts, no picture, no adjustment.
    assert [(s["key"], s["values"], s["counts"]) for s in body["option_sets"]] == [
        ("Roast", ["Dark", "Light"], True)
    ]
    assert body["option_sets"][0]["details"] == [
        {"value": "Dark", "image_media_id": None, "price_delta_cents": 0},
        {"value": "Light", "image_media_id": None, "price_delta_cents": 0},
    ]
    assert [v["options"][0]["value"] for v in body["variants"]] == ["Dark", "Light"]


async def test_two_option_sets_is_a_hard_cap(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.02 — enforced at the write API, counted across the SET.

    Three rows each carrying two keys still name three option sets between them, which is
    exactly the shape a naive per-row check waves through.
    """
    page = await _shirt(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [
                {
                    "option_1_key": "Size",
                    "option_1_value": "S",
                    "option_2_key": "Colour",
                    "option_2_value": "Red",
                    "count_available": 1,
                },
                {
                    "option_1_key": "Size",
                    "option_1_value": "M",
                    "option_2_key": "Fabric",
                    "option_2_value": "Linen",
                    "count_available": 1,
                },
            ]
        },
    )
    assert res.status_code == 422


async def test_every_variant_must_name_the_same_sets(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A matrix whose rows disagree about their own option sets cannot be rendered."""
    page = await _shirt(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [
                {"option_1_key": "Size", "option_1_value": "S", "count_available": 1},
                {"option_1_key": "Colour", "option_1_value": "Red", "count_available": 1},
            ]
        },
    )
    assert res.status_code == 422


async def test_a_duplicated_combination_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shirt(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={"variants": [_size("Small", count=1), _size("Small", count=2)]},
    )
    assert res.status_code == 422


async def test_a_counted_facet_needs_a_count_and_a_service_refuses_one(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.10/.11 — the count is what makes one option selling out leave the others
    alone, so a counted facet must state it. A service has nothing to count."""
    shirt = await _shirt(db_session)
    missing = await editor_client.put(
        VARIANTS.format(page_id=shirt.id),
        json={"variants": [{"option_1_key": "Size", "option_1_value": "Small"}]},
    )
    assert missing.status_code == 422
    assert missing.json()["error"]["code"] == "VARIANT_COUNT_REQUIRED"

    service = await _service(db_session)
    fabricated = await editor_client.put(
        VARIANTS.format(page_id=service.id),
        json={
            "variants": [
                {"option_1_key": "Duration", "option_1_value": "2hr", "count_available": 3}
            ]
        },
    )
    assert fabricated.status_code == 422
    assert fabricated.json()["error"]["code"] == "VARIANT_COUNT_NOT_APPLICABLE"


async def test_all_three_facets_carry_variants_through_one_surface(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.12 — a service offers "Duration: 2hr" exactly as a shirt offers a size."""
    service = await _service(db_session)
    res = await editor_client.put(
        VARIANTS.format(page_id=service.id),
        json={
            "variants": [
                {"option_1_key": "Duration", "option_1_value": "2 hours", "price_cents": 50000},
                {"option_1_key": "Duration", "option_1_value": "Full day", "price_cents": 120000},
            ]
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["sellable_kind"] == "service"
    assert [v["price_display"] for v in body["variants"]] == ["$500.00", "$1200.00"]


async def test_replacing_the_set_replaces_it(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """This write REPLACES. A partial update would leave the storefront rendering a
    combination nobody chose."""
    page = await _shirt(db_session)
    await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={"variants": [_size("Small", count=1), _size("Large", count=1)]},
    )
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id), json={"variants": [_size("Medium", count=5)]}
    )
    assert res.status_code == 200
    assert [v["options"][0]["value"] for v in res.json()["variants"]] == ["Medium"]

    rows = (await db_session.execute(select(EcomSellableVariant))).scalars().all()
    assert len(rows) == 1


async def test_an_empty_set_reverts_the_sellable(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.03 in reverse — removing the matrix leaves exactly what was there before."""
    page = await _shirt(db_session)
    await editor_client.put(
        VARIANTS.format(page_id=page.id), json={"variants": [_size("Small", count=1)]}
    )
    res = await editor_client.put(VARIANTS.format(page_id=page.id), json={"variants": []})
    assert res.status_code == 200
    body = res.json()
    assert body["variants"] == []
    assert body["option_sets"] == []
    assert body["price_display"] == "$28.00"


# --- what the storefront reads ------------------------------------------------


async def test_a_sellable_with_no_variants_is_unchanged(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.03 — variants are additive; today's pages are what they were."""
    page = await _shirt(db_session)
    body = (await anon_client.get(SELLABLE.format(page_id=page.id))).json()
    assert body["variants"] == []
    assert body["option_sets"] == []
    assert body["availability"]["schema_org"] == "InStock"
    assert body["price_display"] == "$28.00"


async def test_price_inherits_unless_the_variant_states_one(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.09 — an author who wants one price for every combination types it once."""
    page = await _shirt(db_session, price_cents=2800)
    res = await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [
                _size("Small", count=3),
                _size("Large", count=3, price=3200),
            ]
        },
    )
    assert res.status_code == 200
    displays = {v["options"][0]["value"]: v["price_display"] for v in res.json()["variants"]}
    assert displays == {"Small": "$28.00", "Large": "$32.00"}
    # BACKLOG-0177 — the AUTHORED half rides beside the resolved one, so the workbench editor
    # can tell "inherits" from "typed the same number": Small wrote no price, Large wrote 3200.
    authored = {
        v["options"][0]["value"]: (v["price_override_cents"], v["count_available"])
        for v in res.json()["variants"]
    }
    assert authored == {"Small": (None, 3), "Large": (3200, 3)}


async def test_selling_out_of_small_leaves_large_alone(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.06/.10 — the storefront says WHICH one is gone, and the sellable stays live."""
    page = await _shirt(db_session)
    await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={"variants": [_size("Small", count=0), _size("Large", count=4)]},
    )
    body = (await anon_client.get(SELLABLE.format(page_id=page.id))).json()

    per_option = {v["options"][0]["value"]: v["availability"] for v in body["variants"]}
    assert per_option["Small"]["schema_org"] == "OutOfStock"
    assert per_option["Small"]["display"] == "Out of stock"
    assert per_option["Large"]["schema_org"] == "InStock"

    # The SELLABLE is still in stock — a shirt with Large left is not sold out — and it
    # stays quiet, because the per-option cue belongs on the selector.
    assert body["availability"]["schema_org"] == "InStock"
    assert body["availability"]["display"] is None


async def test_every_combination_gone_is_an_honest_out_of_stock(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shirt(db_session)
    await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={"variants": [_size("Small", count=0), _size("Large", count=0)]},
    )
    body = (await anon_client.get(SELLABLE.format(page_id=page.id))).json()
    assert body["availability"]["schema_org"] == "OutOfStock"
    assert body["availability"]["display"] == "Out of stock"


async def test_the_variant_count_outranks_the_extension_count(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.11 — when a sellable has variants, the countable resource lives on the row
    that is BOUGHT. The extension's 99 units do not make a sold-out size purchasable."""
    page = await _shirt(db_session)  # inventory_units = 99
    await editor_client.put(
        VARIANTS.format(page_id=page.id), json={"variants": [_size("Small", count=0)]}
    )
    body = (await anon_client.get(SELLABLE.format(page_id=page.id))).json()
    assert body["inventory_units"] == 99
    assert body["availability"]["schema_org"] == "OutOfStock"


# --- what gets bought ---------------------------------------------------------


async def _configure_list(db_session: AsyncSession) -> None:
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    await db_session.commit()


async def test_checkout_buys_the_combination_at_its_own_price(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.04 — a variant is what gets bought, and the server prices it."""
    await _configure_list(db_session)
    page = await _shirt(db_session, price_cents=2800)
    await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={"variants": [_size("Small", count=3), _size("Large", count=3, price=3200)]},
    )

    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 2,
                    "variant": [{"key": "Size", "value": "Large"}],
                }
            ],
            "shipping": {
                "name": "John Hiemstra",
                "line1": "84 Bellows Street",
                "city": "Northampton",
                "postal_code": "01060",
                "country": "US",
            },
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    # The LARGE price, not the sellable's — 2 × $32.00.
    assert body["subtotal_cents"] == 6400
    assert body["lines"][0]["unit_price_display"] == "$32.00"
    assert body["lines"][0]["variant"] == [{"key": "Size", "value": "Large"}]


async def test_a_sold_out_combination_cannot_be_bought_while_its_sibling_can(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.06 at the till: Small being gone must not stop anyone buying Large."""
    await _configure_list(db_session)
    page = await _shirt(db_session)
    await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={"variants": [_size("Small", count=0), _size("Large", count=4)]},
    )
    shipping = {
        "name": "John Hiemstra",
        "line1": "84 Bellows Street",
        "city": "Northampton",
        "postal_code": "01060",
        "country": "US",
    }

    sold_out = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 1,
                    "variant": [{"key": "Size", "value": "Small"}],
                }
            ],
            "shipping": shipping,
        },
    )
    assert sold_out.status_code == 409
    assert sold_out.json()["error"]["code"] == "SELLABLE_UNAVAILABLE"

    fine = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 1,
                    "variant": [{"key": "Size", "value": "Large"}],
                }
            ],
            "shipping": shipping,
        },
    )
    assert fine.status_code == 201


async def test_a_variant_sellable_must_be_bought_by_naming_one(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Refused rather than guessed — picking "the first size" for a buyer who named none
    is how someone receives the wrong shirt."""
    await _configure_list(db_session)
    page = await _shirt(db_session)
    await editor_client.put(
        VARIANTS.format(page_id=page.id), json={"variants": [_size("Small", count=3)]}
    )
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [{"page_id": str(page.id), "quantity": 1}],
            "shipping": {
                "name": "John Hiemstra",
                "line1": "84 Bellows Street",
                "city": "Northampton",
                "postal_code": "01060",
                "country": "US",
            },
        },
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "VARIANT_REQUIRED"


async def test_options_sent_for_a_sellable_that_has_none_are_refused(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _configure_list(db_session)
    page = await _shirt(db_session)
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 1,
                    "variant": [{"key": "Size", "value": "Small"}],
                }
            ],
            "shipping": {
                "name": "John Hiemstra",
                "line1": "84 Bellows Street",
                "city": "Northampton",
                "postal_code": "01060",
                "country": "US",
            },
        },
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "VARIANT_UNKNOWN"


async def test_the_purchase_snapshot_survives_a_renamed_option(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2g.05 — renaming an option value does not rewrite what someone bought."""
    await _configure_list(db_session)
    page = await _shirt(db_session)
    await editor_client.put(
        VARIANTS.format(page_id=page.id), json={"variants": [_size("Small", count=3)]}
    )
    bought = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 1,
                    "variant": [{"key": "Size", "value": "Small"}],
                }
            ],
            "shipping": {
                "name": "John Hiemstra",
                "line1": "84 Bellows Street",
                "city": "Northampton",
                "postal_code": "01060",
                "country": "US",
            },
        },
    )
    assert bought.status_code == 201

    # The author renames the option a week later.
    await editor_client.put(
        VARIANTS.format(page_id=page.id),
        json={
            "variants": [
                {"option_1_key": "Size", "option_1_value": "S (was Small)", "count_available": 3}
            ]
        },
    )

    from modules.ecom.backend.models import EcomTransactionLine

    line = (await db_session.execute(select(EcomTransactionLine))).scalars().one()
    assert (line.variant_1_key, line.variant_1_value) == ("Size", "Small")
