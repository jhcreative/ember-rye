"""PORT-03 / ADR-0053 — the ecom module's Path P export and import.

Until this landed, an ecom instance exported `{"__exporter__": "absent"}` and a rebuilt
shop came back with product pages that render and cannot sell: a sellable is a core
`pages` row PLUS a `sellable_ext` row, and only the pages half travelled.

Runs vendored — module suites only execute from a scaffolded instance tree.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.modules import module_exporters, module_importers
from models.pages import Page
from modules.ecom.backend import portability
from modules.ecom.backend.models import (
    EcomConfig,
    EcomTransaction,
    EcomTransactionLine,
    SellableExt,
)
from modules.ecom.backend.portability import (
    CONFIG_COLUMNS,
    SELLABLE_EXT_COLUMNS,
    TRANSACTION_COLUMNS,
    TRANSACTION_LINE_COLUMNS,
    export_module,
    import_module,
)

TENANT = "default"

# NOT NULL with no default, read off information_schema rather than guessed: a
# transaction needs contact_ref and expires_at, and a line needs a real page_id.
EXPIRES = datetime(2026, 12, 31, tzinfo=UTC)


def _txn(**over: object) -> EcomTransaction:
    fields: dict[str, Any] = dict(
        tenant_id=TENANT,
        contact_ref=str(uuid.uuid4()),
        buyer_email="buyer@example.com",
        normalized_email="buyer@example.com",
        currency="USD",
        subtotal_cents=100,
        shipping_cents=0,
        tax_cents=0,
        amount_cents=100,
        state="paid",
        expires_at=EXPIRES,
    )
    fields.update(over)
    return EcomTransaction(**fields)


# --- the column contract ----------------------------------------------------


def test_the_commerce_spine_is_exported() -> None:
    """Without these a sellable page is a page, not a sellable.

    This is the specific shape of the "rebuilt shop is empty" failure: `pages` carries
    the title and copy, `sellable_ext` carries whether it can be bought and for how much.
    """
    for column in ("sellable_kind", "price_cents", "inventory_units", "addon_page_id"):
        assert column in SELLABLE_EXT_COLUMNS


def test_every_sellable_ext_column_is_exported() -> None:
    """STRUCTURAL: the export list is checked against the ORM, not against a hand-kept tuple.

    The hand-kept tuple above is how `gallery_name` (ecom07, 2026-08-06) went unexported for
    six weeks — every Path P rebuild quietly dropped each product's fold gallery choice.
    Cesar's review of the add-on (2026-09-17) found it while adding `addon_page_id`. A column
    added to `SellableExt` now fails this test until it is added to the list — or named below
    as deliberately not portable, with the reason.
    """
    not_portable: set[str] = set()   # none today; a name here needs a reason beside it
    mapped = {c.key for c in SellableExt.__table__.columns}
    missing = mapped - set(SELLABLE_EXT_COLUMNS) - not_portable
    assert not missing, f"sellable_ext columns not exported: {sorted(missing)}"


@pytest.mark.parametrize(
    ("model", "exported"),
    [
        (EcomTransaction, TRANSACTION_COLUMNS),
        (EcomTransactionLine, TRANSACTION_LINE_COLUMNS),
        (EcomConfig, CONFIG_COLUMNS),
    ],
    ids=["transaction", "transaction_line", "config"],
)
def test_every_order_and_config_column_is_exported(model: Any, exported: list[str]) -> None:
    """The same structural guard, on the books and the shop's words (ecom19, v1.0.2 S0).

    ecom19 adds `sku`, `buyer_note`, `is_gift`, `gift_message` and `gift_enabled`, and the
    columns now arrive through `models_order`'s mixins, which is exactly where a hand-kept list
    loses one. A column mapped here and missing from its list fails until it is exported.
    """
    mapped = {c.key for c in model.__table__.columns}
    not_portable = portability.TRANSACTION_NOT_PORTED if model is EcomTransaction else frozenset()
    missing = mapped - set(exported) - not_portable
    assert not missing, f"{model.__tablename__} columns not exported: {sorted(missing)}"


def test_the_order_record_is_exported() -> None:
    for column in ("amount_cents", "subtotal_cents", "tax_cents", "state", "buyer_email"):
        assert column in TRANSACTION_COLUMNS


def test_recognition_tokens_are_not_exportable() -> None:
    """`mod_ecom_recognition` is a session credential, not accounting data.

    PORT-03 was written listing it as portable, on the strength of its table name. The
    model's own docstring corrects that: "THE TOKEN IS STORED HASHED, like a session
    credential." Asserted as an absence, because the way this would regress is somebody
    adding it back for looking like content.
    """
    source = json.dumps(
        {name: getattr(portability, name) for name in dir(portability) if name.endswith("_COLUMNS")}
    )
    assert "token_hash" not in source
    assert not hasattr(portability, "RECOGNITION_COLUMNS")


def test_payment_script_evidence_is_not_exportable() -> None:
    """Observations are what THIS instance was seen serving — like audit_log."""
    exported = json.dumps(
        {name: getattr(portability, name) for name in dir(portability) if name.endswith("_COLUMNS")}
    )
    for leaked in ("observations", "reopened_count", "overflow_count"):
        assert leaked not in exported


# --- against a real database ------------------------------------------------


@pytest.mark.asyncio
async def test_export_shape_covers_every_ported_table(db_session: AsyncSession) -> None:
    data = await export_module(db_session)
    for key in (
        "sellable_ext",
        "sellable_variants",
        "transactions",
        "transaction_lines",
        "tax_config",
        "tax_rates",
    ):
        assert key in data, f"{key} missing from the ecom export"


@pytest.mark.asyncio
async def test_the_seam_no_longer_reports_ecom_as_absent(db_session: AsyncSession) -> None:
    """AC-2. The whole point of the story, asserted through the seam core actually uses."""
    exporters = module_exporters()
    if "ecom" not in exporters:
        pytest.skip("ecom is not installed in this instance")
    data = await exporters["ecom"](db_session)
    assert data.get("__exporter__") != "absent"
    assert "sellable_ext" in data


@pytest.mark.asyncio
async def test_ecom_now_has_an_importer_in_the_seam() -> None:
    importers = module_importers()
    if "ecom" not in importers:
        pytest.skip("ecom is not installed in this instance")
    assert callable(importers["ecom"])


@pytest.mark.asyncio
async def test_money_round_trips_as_integer_cents(db_session: AsyncSession) -> None:
    """AC-4. No float may enter the price path (ADR-0058 §4).

    A float here would not raise — it would round, and a rounded price is a wrong price
    that looks right.
    """
    txn_id = uuid.uuid4()
    db_session.add(
        _txn(
            id=txn_id,
            subtotal_cents=12345,
            shipping_cents=699,
            tax_cents=1017,
            amount_cents=14061,
        )
    )
    await db_session.commit()

    data = await export_module(db_session)
    row = next(t for t in data["transactions"] if t["id"] == str(txn_id))
    for field, value in (
        ("subtotal_cents", 12345),
        ("shipping_cents", 699),
        ("tax_cents", 1017),
        ("amount_cents", 14061),
    ):
        assert row[field] == value
        assert isinstance(row[field], int), (
            f"{field} is not an int — a float entered the price path"
        )


@pytest.mark.asyncio
async def test_transaction_lines_keep_their_transaction(db_session: AsyncSession) -> None:
    """AC-6. An orphaned line is an order whose contents are gone."""
    txn_id = uuid.uuid4()
    page = Page(slug="a-product", title="A Product", status="published", blocks=[])
    db_session.add(page)
    db_session.add(_txn(id=txn_id))
    await db_session.flush()
    for title in ("First", "Second"):
        db_session.add(
            EcomTransactionLine(
                transaction_id=txn_id,
                tenant_id=TENANT,
                page_id=page.id,
                title=title,
                slug=title.lower(),
                sellable_kind="physical_good",
                quantity=1,
                unit_price_cents=50,
                currency="USD",
            )
        )
    await db_session.commit()

    data = await export_module(db_session)
    ids = {t["id"] for t in data["transactions"]}
    lines = [line for line in data["transaction_lines"] if line["transaction_id"] == str(txn_id)]
    assert len(lines) == 2
    for line in lines:
        assert line["transaction_id"] in ids, (
            "a line item points at a transaction that did not export"
        )


@pytest.mark.asyncio
async def test_import_writes_the_rows_back(db_session: AsyncSession) -> None:
    txn_id = uuid.uuid4()
    payload = {
        "transactions": [
            {
                "id": str(txn_id),
                "tenant_id": TENANT,
                "buyer_email": "rebuild@example.com",
                "normalized_email": "rebuild@example.com",
                "currency": "USD",
                "subtotal_cents": 500,
                "shipping_cents": 0,
                "tax_cents": 0,
                "amount_cents": 500,
                "state": "paid",
                "contact_ref": str(uuid.uuid4()),
                "expires_at": "2026-12-31T00:00:00Z",
            }
        ],
    }
    await import_module(db_session, payload)
    await db_session.commit()

    landed = (
        await db_session.execute(select(EcomTransaction).where(EcomTransaction.id == txn_id))
    ).scalar_one_or_none()
    assert landed is not None, "the transaction did not import"
    assert landed.amount_cents == 500
    assert landed.buyer_email == "rebuild@example.com"


@pytest.mark.asyncio
async def test_sellable_ext_sorts_on_its_real_primary_key(db_session: AsyncSession) -> None:
    """`page_id` IS the primary key here — sorting on a missing `id` would be unstable.

    Two exports of an unchanged shop must be byte-identical or PORT-02's deep-equal
    reports differences that mean nothing.
    """
    data_one = await export_module(db_session)
    data_two = await export_module(db_session)
    assert data_one["sellable_ext"] == data_two["sellable_ext"]


@pytest.mark.asyncio
async def test_no_sellable_ext_row_without_its_page(db_session: AsyncSession) -> None:
    """AC-5. The 1:1 with pages is what makes a page sellable."""
    rows = (await db_session.execute(select(SellableExt))).scalars().all()
    data = await export_module(db_session)
    assert len(data["sellable_ext"]) == len(rows)


async def test_a_pre_ecom08_bundle_keeps_shipping_free(db_session: AsyncSession) -> None:
    """Cesar's review — a bundle with no `shipping_tiers` key must not leave the shop unable
    to sell a physical good after `clear_module` removed the seeded free tier."""
    from modules.ecom.backend.models import EcomShippingTier

    await portability.clear_module(db_session)
    await portability.import_module(db_session, {"sellable_ext": [], "transactions": []})
    tiers = (await db_session.execute(select(EcomShippingTier))).scalars().all()
    assert [(t.min_items, t.max_items, t.cents) for t in tiers] == [(1, None, 0)]


async def test_a_pre_ecom19_bundle_imports_with_no_note_gift_or_sku(
    db_session: AsyncSession,
) -> None:
    """BACKLOG-0323 AC-3, 0324 AC-4, 0325: a bundle written before ecom19 has none of its five
    keys. It must import, and land the honest values: no SKU, no note, no card, not a gift, and
    a shop that does not offer gifts."""
    page = Page(slug="old-product", title="Old Product", status="published", blocks=[])
    db_session.add(page)
    await db_session.flush()
    txn_id = uuid.uuid4()
    await portability.clear_module(db_session)
    await import_module(
        db_session,
        {
            "config": [{"id": str(uuid.uuid4()), "tenant_id": TENANT, "paid_line": None}],
            "transactions": [
                {
                    "id": str(txn_id),
                    "tenant_id": TENANT,
                    "contact_ref": "old@example.com",
                    "buyer_email": "old@example.com",
                    "normalized_email": "old@example.com",
                    "currency": "USD",
                    "subtotal_cents": 900,
                    "shipping_cents": 0,
                    "tax_cents": 0,
                    "amount_cents": 900,
                    "state": "paid",
                    "expires_at": "2026-12-31T00:00:00Z",
                    "ship_name": "Old Buyer",
                }
            ],
            "transaction_lines": [
                {
                    "id": str(uuid.uuid4()),
                    "transaction_id": str(txn_id),
                    "tenant_id": TENANT,
                    "page_id": str(page.id),
                    "title": "Old Product",
                    "slug": "old-product",
                    "sellable_kind": "physical_good",
                    "quantity": 1,
                    "unit_price_cents": 900,
                    "currency": "USD",
                }
            ],
        },
    )
    await db_session.commit()

    txn = (
        await db_session.execute(select(EcomTransaction).where(EcomTransaction.id == txn_id))
    ).scalar_one()
    assert (txn.buyer_note, txn.is_gift, txn.gift_message) == (None, False, None)
    assert txn.ship_name == "Old Buyer"
    line = (
        await db_session.execute(
            select(EcomTransactionLine).where(EcomTransactionLine.transaction_id == txn_id)
        )
    ).scalar_one()
    assert line.sku is None
    config = (await db_session.execute(select(EcomConfig))).scalar_one()
    assert config.gift_enabled is False


async def test_ecom19_values_round_trip(db_session: AsyncSession) -> None:
    """What ecom19 stores travels: a rebuild that lost the card would ship a gift without it."""
    page = Page(slug="gift-product", title="Gift Product", status="published", blocks=[])
    db_session.add(page)
    await db_session.flush()
    txn_id = uuid.uuid4()
    db_session.add(
        _txn(
            id=txn_id,
            buyer_note="Leave it at the side door.",
            is_gift=True,
            gift_message="Happy birthday,\nlove from us",
        )
    )
    await db_session.flush()
    db_session.add(
        EcomTransactionLine(
            transaction_id=txn_id,
            tenant_id=TENANT,
            page_id=page.id,
            title="Gift Product",
            slug="gift-product",
            sellable_kind="physical_good",
            quantity=1,
            unit_price_cents=100,
            currency="USD",
            sku="CT-S",
        )
    )
    db_session.add(EcomConfig(tenant_id=TENANT, gift_enabled=True))
    await db_session.commit()

    data = await export_module(db_session)
    await portability.clear_module(db_session)
    await import_module(db_session, data)
    await db_session.commit()

    txn = (
        await db_session.execute(select(EcomTransaction).where(EcomTransaction.id == txn_id))
    ).scalar_one()
    assert txn.buyer_note == "Leave it at the side door."
    assert txn.is_gift is True
    assert txn.gift_message == "Happy birthday,\nlove from us"
    line = (
        await db_session.execute(
            select(EcomTransactionLine).where(EcomTransactionLine.transaction_id == txn_id)
        )
    ).scalar_one()
    assert line.sku == "CT-S"
    config = (await db_session.execute(select(EcomConfig))).scalar_one()
    assert config.gift_enabled is True
