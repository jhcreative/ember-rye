"""Path P for the ecom module (ADR-0053, PORT-03).

ADR-0053 deferred this "until ECOM-FRESH's schema lands". It landed at M0–M6 and the
exporter was never written, so until now an ecom instance exported
`{"__exporter__": "absent"}` and a rebuilt shop came back **empty**.

Worse than empty, in fact, and this is the thing to understand about this module: a
sellable is a core `pages` row PLUS a 1:1 `sellable_ext` row carrying the commerce spine
(`sellable_kind`, `price_cents`, inventory — `models.SellableExt`). The pages half already
travelled. So a rebuild produced product pages that RENDER, with no price, no kind, no
inventory and no order history — a shop that looks complete and cannot sell anything. The
pages being there is what made it hard to notice.

## What ports, and what deliberately does not

PORTED — the shop's definition and its books:

    sellable_ext                  the commerce spine; without it a page is not sellable
    mod_ecom_sellable_variant     variants are product definition, not history
    mod_ecom_option_value         value pictures + the price-only set (ECOM-VAR-01), likewise
    mod_ecom_transaction          the order record
    mod_ecom_transaction_line     its line items
    mod_ecom_tax_config           configuration a human entered
    mod_ecom_config               the merchant's words (the paid line, BACKLOG-0180)
    mod_ecom_tax_rate             per-state rates, likewise
    mod_ecom_shipping_tier        the per-order shipping table (ecom08)
    mod_ecom_coupon               codes, with their settled-use counts (ecom08)

NOT PORTED — instance runtime history, the same category core excludes `audit_log` for:

    mod_ecom_script_observation   what THIS instance's payment page was observed serving
    mod_ecom_script_exception     …and the exceptions raised against it
    mod_ecom_script_exception_note
    mod_ecom_script_evidence_meta

    Carrying these to a rebuild would assert that things were observed on a site where
    they were not. Path R's full dump still captures them.

NOT PORTED — a session credential:

    mod_ecom_recognition          PORT-03 was WRITTEN listing this as portable, on the
                                  strength of its name. Reading the model corrects that:
                                  it is the device-recognition token store, and its own
                                  docstring says "THE TOKEN IS STORED HASHED, like a
                                  session credential." It is the ecom equivalent of
                                  `user_sessions` — ephemeral by design, and resurrecting
                                  live recognition tokens on a rebuilt site is exactly
                                  what core refuses to do with sessions. Excluded, and
                                  `token_hash` therefore never reaches the export at all.

NEVER PORTED — credentials. The Authorize.net keys live in the instance `.env` (tenant
tier, same custody as `JWT_SECRET`), not in a table here, and nothing in this file reads
them. An operator re-enters them on the rebuild, by design.

## A consequence worth naming

The transaction tables carry buyer PII — `buyer_email`, `normalized_email`, and the full
shipping address. That is correct: it is the order record, and John's requirement is that
the books travel. It does mean an ecom export is a customer-data artifact, which is what
PORT-04's passphrase encryption is protecting.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.canonical import canon_row, decanon_row, sort_rows

from .models import (
    EcomConfig,
    EcomCoupon,
    EcomOptionValue,
    EcomSellableVariant,
    EcomShippingTier,
    EcomTaxConfig,
    EcomTaxRate,
    EcomTransaction,
    EcomTransactionLine,
    SellableExt,
)

# Money is INTEGER CENTS end to end (ADR-0058 §4). Every `*_cents` column below is an
# Integer, so `canon()` passes it through untouched and no float ever enters the path.
SELLABLE_EXT_COLUMNS = [
    "page_id",
    "sellable_kind",
    "brand",
    "price_cents",
    "currency",
    "bookable",
    "inventory_units",
    "sku",
    "gtin",
    "capacity",
    "starts_at",
    "ends_at",
    "event_state",
    "gallery_name",
    "addon_page_id",
    "pitch",
    # ECOM-VAR-01 — absent from an export made before ecom13; `decanon_row` lands null.
    "price_only_key",
    "created_at",
    "updated_at",
]

# ECOM-VAR-01 — value pictures and the price-only set's values. A bundle from before ecom13
# has no `option_values` key; the loop below inserts nothing and every set counts, as it did.
OPTION_VALUE_COLUMNS = [
    "id",
    "page_id",
    "tenant_id",
    "option_key",
    "option_value",
    "position",
    "image_media_id",
    "price_delta_cents",
]

VARIANT_COLUMNS = [
    "id",
    "page_id",
    "tenant_id",
    "option_1_key",
    "option_1_value",
    "option_2_key",
    "option_2_value",
    "price_cents",
    "count_available",
    "position",
    "created_at",
    "updated_at",
]

TRANSACTION_COLUMNS = [
    "id",
    "tenant_id",
    "contact_ref",
    "buyer_email",
    "normalized_email",
    "currency",
    "subtotal_cents",
    "shipping_cents",
    "tax_cents",
    "tax_breakdown",
    # ecom08 — the coupon and tier as applied, frozen at the sale.
    "discount_cents",
    "coupon_code",
    "shipping_waived",
    "shipping_waived_reason",
    "shipping_breakdown",
    "amount_cents",
    # ecom09 — fulfilment, refund and receipt record; history, so it travels.
    "fulfilled_at",
    "tracking_note",
    "refunded_at",
    "refund_note",
    "receipt_sent_at",
    "receipt_error",
    # ecom18 (DOD-3 M-1) — the charge it settled under; absent from an older bundle → null.
    "provider_ref",
    "state",
    "expires_at",
    "ship_name",
    "ship_line1",
    "ship_line2",
    "ship_city",
    "ship_region",
    "ship_postal_code",
    "ship_country",
    # ecom19 — the buyer's note and the gift card; absent from an older bundle → null / false.
    "buyer_note",
    "is_gift",
    "gift_message",
    # ecom22 — the consent version the buyer's page rendered; absent from an older bundle → null.
    "consent_version",
    "created_at",
    "updated_at",
]

#: Mapped on the transaction and deliberately NOT ported. `recognition_id` (ecom21, 0528) points
#: into `mod_ecom_recognition`, the device-token store, which is not ported (above): a rebuilt site
#: holds no tokens, so the link would name a row that does not exist. It lands NULL on import.
TRANSACTION_NOT_PORTED = frozenset({"recognition_id"})

TRANSACTION_LINE_COLUMNS = [
    "id",
    "transaction_id",
    "tenant_id",
    "page_id",
    "title",
    "slug",
    "sellable_kind",
    "quantity",
    "unit_price_cents",
    "currency",
    "shipping_flat_cents_at_sale",
    "variant_1_key",
    "variant_1_value",
    "variant_2_key",
    "variant_2_value",
    # ECOM-VAR-01 — the price-only choice as sold; absent from an older bundle → null.
    "option_key",
    "option_value",
    "option_delta_cents",
    # ecom19 — the SKU as sold; absent from an older bundle → null (nothing is backfilled).
    "sku",
    "created_at",
]

CONFIG_COLUMNS = [
    "id",
    "tenant_id",
    "paid_line",
    "trust_strip",
    "trust_strip_mark_media_id",
    "free_over_cents",
    "ships_to_country",
    "return_policy_category",
    "return_days",
    "returns_path",
    # ecom19 — the shop offers the gift option; absent from an older bundle → false (the default).
    "gift_enabled",
    # ecom20 — the card box's placeholder; absent from an older bundle → null (the default).
    "gift_placeholder",
    "updated_at",
]

TAX_CONFIG_COLUMNS = [
    "id",
    "tenant_id",
    "enabled",
    "goods_enabled",
    "events_enabled",
    "updated_at",
]

TAX_RATE_COLUMNS = [
    "id",
    "tenant_id",
    "state",
    "physical_rate_millipercent",
    "event_rate_millipercent",
    "shipping_taxable",
    "created_at",
    "updated_at",
]

# ecom08 — configuration a human entered, like the tax table: ported.
SHIPPING_TIER_COLUMNS = [
    "id",
    "tenant_id",
    "min_items",
    "max_items",
    "cents",
    "created_at",
    "updated_at",
]

# `uses` travels too: it is the code's history on this shop, and a rebuild that reset it
# would let an exhausted code work again.
COUPON_COLUMNS = [
    "id",
    "tenant_id",
    "code",
    "kind",
    "value",
    "free_shipping",
    "active_from",
    "active_to",
    "max_uses",
    "uses",
    "enabled",
    "created_at",
    "updated_at",
]


async def export_module(session: AsyncSession) -> dict[str, Any]:
    """Canonical, JSON-safe export of everything the ecom module owns and should carry."""
    sellables = (await session.execute(select(SellableExt))).scalars().all()
    variants = (await session.execute(select(EcomSellableVariant))).scalars().all()
    option_values = (await session.execute(select(EcomOptionValue))).scalars().all()
    transactions = (await session.execute(select(EcomTransaction))).scalars().all()
    lines = (await session.execute(select(EcomTransactionLine))).scalars().all()
    configs = (await session.execute(select(EcomConfig))).scalars().all()
    tax_configs = (await session.execute(select(EcomTaxConfig))).scalars().all()
    tax_rates = (await session.execute(select(EcomTaxRate))).scalars().all()
    tiers = (await session.execute(select(EcomShippingTier))).scalars().all()
    coupons = (await session.execute(select(EcomCoupon))).scalars().all()

    return {
        # `page_id` IS the primary key here (the 1:1 with pages), so it is the sort key.
        "sellable_ext": sort_rows(
            [canon_row(s, SELLABLE_EXT_COLUMNS) for s in sellables], key="page_id"
        ),
        "sellable_variants": sort_rows([canon_row(v, VARIANT_COLUMNS) for v in variants]),
        "option_values": sort_rows([canon_row(v, OPTION_VALUE_COLUMNS) for v in option_values]),
        "transactions": sort_rows([canon_row(t, TRANSACTION_COLUMNS) for t in transactions]),
        "transaction_lines": sort_rows(
            [canon_row(line, TRANSACTION_LINE_COLUMNS) for line in lines]
        ),
        "config": sort_rows([canon_row(c, CONFIG_COLUMNS) for c in configs]),
        "tax_config": sort_rows([canon_row(c, TAX_CONFIG_COLUMNS) for c in tax_configs]),
        "tax_rates": sort_rows([canon_row(r, TAX_RATE_COLUMNS) for r in tax_rates]),
        "shipping_tiers": sort_rows([canon_row(t, SHIPPING_TIER_COLUMNS) for t in tiers]),
        "coupons": sort_rows([canon_row(c, COUPON_COLUMNS) for c in coupons]),
    }


async def clear_module(session: AsyncSession) -> None:
    """Empty this module's tables so the import RECREATES rather than appends (PORT-06).

    A fresh scaffold leaves these tables empty, so appending looked identical to recreating
    and the round trip was green without this. The case it was never run against is the one
    `apply_import` documents: pointed at a LIVE site with `--replace`. Core was wiped and
    rebuilt while every transaction, line and sellable here survived and was then inserted
    AGAIN from the export. Nothing in this schema is unique enough to reject the duplicate,
    so the site came back with doubled orders and no error — money the books cannot explain.

    Order is `import_module`'s FK order reversed: lines before their transactions, variants
    before their sellables.
    """
    for model in (
        EcomTransactionLine,
        EcomTransaction,
        EcomSellableVariant,
        EcomOptionValue,
        SellableExt,
        EcomTaxRate,
        EcomTaxConfig,
        EcomConfig,
        EcomShippingTier,
        EcomCoupon,
    ):
        await session.execute(delete(model))
    await session.flush()


async def import_module(session: AsyncSession, data: dict[str, Any]) -> None:
    """Write the ecom half back.

    Runs inside core's import transaction and AFTER core's pages, which matters twice:
    `sellable_ext.page_id` and `transaction_line.page_id` both point at rows core has
    already inserted. Ordering within this function is the module's own FK graph —
    transactions before their lines.
    """
    for key, model in (
        # `config` is absent from an export made before ecom12 — `data.get` yields nothing and
        # the default line speaks on the rebuilt instance, which is the honest outcome.
        ("config", EcomConfig),
        ("tax_config", EcomTaxConfig),
        ("tax_rates", EcomTaxRate),
        ("shipping_tiers", EcomShippingTier),
        ("coupons", EcomCoupon),
        ("sellable_ext", SellableExt),
        ("sellable_variants", EcomSellableVariant),
        ("option_values", EcomOptionValue),
        ("transactions", EcomTransaction),
        ("transaction_lines", EcomTransactionLine),
    ):
        # Keys named as not ported are dropped even when a bundle carries them: a
        # `recognition_id` names a token row the rebuild does not have (0528).
        skip = TRANSACTION_NOT_PORTED if model is EcomTransaction else frozenset()
        for row in data.get(key) or []:
            fields = decanon_row(row, model)
            session.add(model(**{k: v for k, v in fields.items() if k not in skip}))
        # Flush per table rather than once at the end: a FK violation then names the table
        # that caused it instead of surfacing at an unrelated commit.
        await session.flush()

    # A BUNDLE FROM BEFORE ecom08 HAS NO `shipping_tiers` KEY (Cesar's review, 2026-09-08).
    # `clear_module` has just removed the free tier the migration seeded, and the loop above
    # inserted nothing in its place — so a shop that shipped free before the restore would
    # refuse every physical-good checkout afterward. Put the free tier back, once, for the
    # tenants the bundle carries; a bundle that DOES carry the key is authoritative as-is.
    if "shipping_tiers" not in data:
        tenants = {row.get("tenant_id") for row in data.get("transactions") or []} or {"default"}
        for tenant in sorted(t for t in tenants if t):
            present = (
                await session.execute(
                    select(EcomShippingTier).where(EcomShippingTier.tenant_id == tenant).limit(1)
                )
            ).scalar_one_or_none()
            if present is None:
                session.add(
                    EcomShippingTier(tenant_id=tenant, min_items=1, max_items=None, cents=0)
                )
        await session.flush()
