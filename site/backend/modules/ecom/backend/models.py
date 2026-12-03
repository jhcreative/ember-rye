"""Ecom module ORM — the `sellable_ext` extension table (ADR-0058, ADR-0040 §A1).

ONE module-owned table, keyed 1:1 to a core page. A sellable is NOT a `mod_ecom_*`
row that owns a page; it is a core `pages` row that THIS row extends — the whole
reason a sellable gets `h1`/`<title>`/routes/drafts/sitemap/blocks/the pillar card
grid/the cover resolver/the `pageJsonLd` seam for free (ADR-0040/0041/0046). The
extension carries only what a page cannot: the offer (price/currency), the facet
discriminator, and the facet's own fields. No column is added to `pages`; no core
migration is edited.

Naming (ADR-0058 §2): the table is `sellable_ext` — not `product_ext` (E7's name,
which strained at a booked session and broke at a ticketed date) and not
`mod_ecom_sellable_ext`. The module still declares `table_prefix: "mod_ecom_"` (the
extension-table contract, and the namespace a future cart/transaction own-table will
carry); the single extension table keeps the schema-facing name, the same sanctioned
exception E7 held. Uninstall is the branch's `alembic downgrade ecom@base` (the
migration's explicit DROP), never a prefix-scan — so the mechanical-drop contract is
honoured by the branch downgrade, not by the table name.

THE FACET CONVENTION (ADR-0058 §3) — read this before adding a column. Every
facet-conditional field is NULLABLE at the DB layer, because the DB cannot express
"NOT NULL only when sellable_kind = X". The honest-empty invariant (PQ-5 — a field
that doesn't apply is ABSENT, never blank) is enforced ONE LAYER UP, in the Pydantic
discriminated union (schemas.py), which is where a `service` carrying
`inventory_units` — or a `physical_good` missing it — becomes a 422. The DB CHECKs
(migration) are the value-domain backstop (kind ∈ {...}, price_cents ≥ 0, currency
length 3, ...); they do not round-trip through the SQLite test path, so they live in
the migration only — the same split the core `pages` model documents.

The accepted cost, stated in ADR-0058's Consequences: the DB is more permissive than
the API. Anything writing here outside this module's schemas can create an incoherent
row. The module router is the only writer, and it is tested for it.

`from models import Base` resolves against the vendored instance `app/` root, so
`sellable_ext` registers on the SAME Base.metadata as core — Alembic autogenerate
and the SQLite test path (Base.metadata.create_all) both see it.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base

from . import models_evidence  # noqa: F401 — import registers the evidence tables on Base
from .models_order import ConfigOrderColumns, LineOrderColumns, TransactionOrderColumns


class SellableExt(Base):
    """Commerce extension of a core page (one row per sellable page).

    `page_id` is BOTH the primary key and the FK to `pages.id` — the 1:1 linkage.
    ON DELETE CASCADE: the extension cannot outlive its page (deleting the core
    page drops this row). Dropping the whole table at uninstall leaves `pages`
    intact — a former sellable page reverts to a plain core page (ADR-0040 §A3).
    """

    __tablename__ = "sellable_ext"

    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("pages.id", ondelete="CASCADE"),
        primary_key=True,
    )
    # The discriminator (ADR-0058 §4). Live values: 'service' | 'physical_good'.
    # 'event' lands with M2e; 'digital_good' is RESERVED — named, not built (§6) —
    # so both are deliberately absent from the CHECK and the union until their
    # facet exists. Admitting a kind before its fields exist is how a row comes to
    # mean something the code cannot render.
    sellable_kind: Mapped[str] = mapped_column(String, nullable=False)

    # --- COMMON to every facet — the Offer spine (ADR-0058 §4) ---
    brand: Mapped[str | None] = mapped_column(String, nullable=True)
    # Money is INTEGER CENTS, end to end (ADR-0058 §4). No float column, no float
    # anywhere in the price path — the visible price and Offer.price are the same
    # integer, formatted once server-side (commerce.format_price), so a buyer and a
    # crawler read the same number from one SSR read. A float here is how $19.99
    # silently becomes $19.98; it is banned by construction.
    price_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(
        String, nullable=False, default="USD", server_default="USD"
    )

    # gallery_name — WHICH of the page's gallery bindings fills the product template's
    # image slot (ECOM-GAL-01). COMMON to every facet, not a facet column: a service and
    # an event want pictures as much as a physical good does, and the choice must survive
    # a facet switch (so it is deliberately absent from the router's _CONDITIONAL_COLS).
    #
    # It stores the binding's NAME, not a media id or an index. The name is what
    # `ctx.renderGallery(name)` resolves and what the author sees in the Images tab, so a
    # gallery can be reordered, retitled or refilled without this pointer going stale.
    # NULL = no product gallery chosen; the page falls to its cover, then to the
    # typographic name-cover — a ladder the Commerce control now names out loud.
    #
    # This REPLACES an inference. The fold used to render the page's first UNPLACED
    # gallery, so an author who placed their gallery in the body — the visible, explicit
    # act — silently lost it from the fold (PQ-5, on the revenue surface). Inference is
    # the wrong mechanism for a decision the author should be making, and it could not be
    # explained in a tooltip.
    gallery_name: Mapped[str | None] = mapped_column(String, nullable=True)

    # addon_page_id — ONE other sellable this one offers alongside itself as a checkbox in
    # its buy row ("add a chain? +$8"), which lands in the cart as its OWN line (John,
    # 2026-09-17: "inventory is for pendants, not chains — chains are generic; show the chain
    # as a separate item in the cart, which can be removed"). Not a variant axis: a variant
    # forks the pendant's COUNT (ADR-0055 reserves per row), and a chain does not consume a
    # pendant. The add-on keeps its own price, its own count and its own page.
    # ON DELETE SET NULL: deleting the chain's page silently withdraws the offer rather than
    # breaking the pendant's. Common to every facet (a service can offer an add-on too), so
    # it is absent from the router's _CONDITIONAL_COLS.
    addon_page_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("pages.id", ondelete="SET NULL"),
        nullable=True,
    )

    # pitch — the fold copy, beside the cover and above the buy row (v0.9.83 item 2, John
    # 2026-09-20). A list of core `SectionContentNode`s (jsonb), validated by core's own
    # adapter on the way in and rendered by core's own renderer on the way out, so the
    # module owns the WORDS' home and nothing about prose. Replaces the ECOM-PDP-01 lead
    # split: one authored block, one display place. NULL = no pitch; nothing is inferred.
    # Dialect-aware like `tax_breakdown` below: JSONB on Postgres, JSON on the SQLite oracle.
    # price_only_key — the ONE option set of this sellable that adjusts the price and never
    # forks the count (ECOM-VAR-01, 1b). A counted option set is a matrix axis: every value
    # is a `mod_ecom_sellable_variant` row holding its own stock (AC-M2g.11). "Engraving:
    # none / initials +$10" is not that — it costs more and consumes the same pendant — and
    # typing it as a second axis would split ten pendants into two piles of five. The set's
    # values (and their adjustments) live in `mod_ecom_option_value`; naming the key HERE is
    # what makes "at most one price-only set" a property of the column rather than a rule the
    # editor could forget. NULL = every option set counts, exactly as before this story.
    price_only_key: Mapped[str | None] = mapped_column(String, nullable=True)

    pitch: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=True
    )

    # --- service facet ONLY (the NULL facet — it adds no column of its own) ---
    # bookable — the service availability signal ('offered' | 'paused'). A service
    # has no capacity and no time: a bookable-with-capacity is an `event` (M2e), and
    # per ADR-0058 §5 rule 5 that facet gets its OWN `capacity` column rather than
    # borrowing a meaning from this one.
    bookable: Mapped[str | None] = mapped_column(String, nullable=True)

    # --- physical_good facet ONLY ---
    # inventory_units — the raw availability signal. The DISPLAY ("N left" / "Out of
    # stock" / quiet) and the schema.org token are DERIVED from this by
    # commerce.derive_availability — never stored as a display string, so display and
    # schema cannot disagree (ADR-0058 §5 rule 8). Required-for-physical is enforced
    # in the Pydantic layer, not by a DB NOT NULL (which cannot be kind-conditional).
    inventory_units: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Per-item shipping (`shipping_flat_cents`, John's 2026-07-30 first cut) lived here
    # until ecom08. Shipping is now PER ORDER, tiered by item count, on
    # `mod_ecom_shipping_tier` (ADR-0091 §2) — one model for one number (PQ-4). The
    # transaction line still carries `shipping_flat_cents_at_sale` for orders written
    # before the change; it is history, and history is not rewritten.
    sku: Mapped[str | None] = mapped_column(String, nullable=True)
    gtin: Mapped[str | None] = mapped_column(String, nullable=True)

    # --- event facet ONLY (M2e) ---
    # An event is ONE occurrence at ONE calendar moment that many people attend — "a
    # group class at 7pm tonight", not a per-customer appointment slot.
    #
    # `capacity` is its OWN column and deliberately does NOT reuse `inventory_units`
    # (ADR-0058 §5 rule 5): units of stock LEAVE, seats at one occurrence are TAKEN, and
    # one column meaning two things is how a later query silently mixes them.
    capacity: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The absolute instant. Rendering the local "7pm" needs `site_settings.site_timezone`
    # — a timestamptz alone cannot say whose 7pm it is.
    starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Nullable because "7pm tonight" often has no stated end.
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # WHERE IT IS HELD, for tax (ecom06). Per EVENT rather than per shop: a shop can run
    # Florida in the winter and Michigan in the summer, licensed in both, so one shop-wide
    # state would be wrong for half the year. NULL = nobody has said; a taxed shop refuses to
    # sell such a ticket rather than guessing a jurisdiction.
    event_state: Mapped[str | None] = mapped_column(String, nullable=True)

    # NOTE deliberately ABSENT: no aggregate / rating / review_count column
    # (ADR-0058 §7). Reviews return later and attach to the PAGE, not here — a review
    # must survive a page ceasing to be sold, and a paused service still has reviews.
    # The SERP-visible rating is RECOMPUTED over the displayed first-party corpus,
    # never stored, which is what keeps `aggregateRating` emission honest.

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<SellableExt page_id={self.page_id} kind={self.sellable_kind!r}>"


# ── The checkout tables (ECOM-FRESH-M3b, ADR-0057) ───────────────────────────────────
#
# Three tables, real columns, no blob. The PII floor, stated exactly (ECOM-FRESH-00
# principle 3): ESP contact reference, buyer email, amount, state, and a structured
# shipping address ONLY when a physical good is in the cart. A cart of services and
# events stores no address, because none was ever asked for.
#
# NO CARD DATA, in any column, at any point, including logs — payment is a modal direct
# to the processor (M4) and the SAQ-A posture is E7's one piece of unambiguous prior art.
#
# These carry the `mod_ecom_` prefix (the extension-table contract, ADR-0040). Only
# `sellable_ext` holds the sanctioned bare name; the transaction log is an OWN table and
# is namespaced like one.


class EcomTransaction(TransactionOrderColumns, Base):
    """One checkout — a recorded, unpaid intent to buy (M3b ends here; M4 pays it).

    THE PENDING ROW IS THE HOLD (ADR-0055 / ADR-0057 §3). M3c does not add a reservation
    table: it takes the advisory lock, checks the countable column against the pending
    rows, and lets `expires_at` release an abandoned checkout. That column exists HERE,
    one story early, precisely so M3c answers AC-M3c.05 without a migration.

    NO FOREIGN KEY INTO THE EMAIL MODULE. `contact_ref` is an opaque string owned by the
    consumer (the epic's source-of-truth reconciliation): for a guest checkout the address
    IS the reference, exactly as it is for a public signup. The modules are hard-coupled by
    manifest (ADR-0054); coupling them again at the schema level would make this log
    unreadable on its own, which principle 5 forbids.
    """

    __tablename__ = "mod_ecom_transaction"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)

    # The ESP's reference for this buyer — what makes the customer exist (principle 1).
    contact_ref: Mapped[str] = mapped_column(String, nullable=False)
    buyer_email: Mapped[str] = mapped_column(String, nullable=False)
    # Indexed for the MERCHANT's own authenticated order lookup. That surface is not an
    # enumeration oracle: the oracle only exists on UNauthenticated endpoints, and there is
    # no route that accepts an email and answers a question about it (AC-M3b.03).
    normalized_email: Mapped[str] = mapped_column(String, nullable=False, index=True)

    # Money is integer cents end to end (ADR-0058 §4). Every one of these is computed
    # SERVER-side from `sellable_ext` at checkout; a client-supplied total is not merely
    # ignored — there is no field for one to arrive in (AC-M3b.08).
    currency: Mapped[str] = mapped_column(String, nullable=False)
    subtotal_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    shipping_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Sales tax, resolved server-side from the destination and the merchant's filed states
    # (ecom06). Zero is honest for an untaxed order — tax off, an untaxed destination, or a
    # cart of services — and every order written before ecom06 reads zero truthfully, because
    # `amount_cents` already proves no tax was taken.
    tax_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # HOW that number was reached, as of the sale: one entry per (jurisdiction, kind) group,
    # each carrying the state, the rate applied, the base it was taken on and whether shipping
    # was in that base. Rate rows are editable and rates DO change; without this a stored order
    # would silently restate what it charged the moment someone corrected a typo. NULL — not
    # `[]` — when no tax was computed, so "we did not tax this" cannot be read as "we ran the
    # computation and it came to nothing".
    # Dialect-aware like core's `blocks`/`feeds`: JSONB on Postgres (production), the portable
    # JSON type on SQLite, because the test path uses `Base.metadata.create_all`, which cannot
    # emit JSONB.
    tax_breakdown: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=True
    )
    # ecom08 — the coupon and the shipping tier AS APPLIED, frozen at the sale (ADR-0091).
    # `discount_cents` is what came off the subtotal (0 when no code); `coupon_code` is
    # the code it was sold under, NULL when none; `shipping_waived` is whether the tier
    # amount was set aside by that code; `shipping_breakdown` names the tier that priced
    # the box, NULL when nothing shipped. Tier and coupon rows are editable and a stored
    # order must not restate what it charged when they change — same reasoning as
    # `tax_breakdown`. `amount_cents` remains what was charged: subtotal − discount +
    # shipping (0 if waived) + tax.
    discount_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    coupon_code: Mapped[str | None] = mapped_column(String, nullable=True)
    shipping_waived: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # ecom16 — WHY it was waived: `threshold` (the shop's free-over line, BACKLOG-0197) or
    # `coupon` (the buyer's code said so). NULL when charged, and on every order before the
    # column existed. One waiver, one reason — the coupon report counts codes, not thresholds.
    shipping_waived_reason: Mapped[str | None] = mapped_column(String, nullable=True)
    shipping_breakdown: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=True
    )
    amount_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    # ecom09 — life after `paid` (ADR-0091 §1, `orders.transition`): `fulfilled` carries when and
    # a free-text tracking note; `refunded` when and why. The receipt is RECORDED: `receipt_sent_at`
    # when the sender accepted it, `receipt_error` when not — both NULL means never attempted. A
    # paid order with a receipt error is a real state the merchant must see, not hide (PQ-5).
    fulfilled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    tracking_note: Mapped[str | None] = mapped_column(String, nullable=True)
    refunded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    refund_note: Mapped[str | None] = mapped_column(String, nullable=True)
    receipt_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    receipt_error: Mapped[str | None] = mapped_column(String, nullable=True)
    # ecom18 (DOD-3 M-1) — the processor charge this order settled under; NULL if free or older.
    provider_ref: Mapped[str | None] = mapped_column(String, nullable=True)
    # ecom21 (BACKLOG-0528) — the recognition token this order was created under, set only when
    # the buyer consented to be remembered. The prefill reads ONLY rows carrying its token's id,
    # never rows that merely share an email: the email on a token row is whatever the device typed.
    # SET NULL: a token is a convenience and the order is the books. Not ported (portability.py).
    recognition_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("mod_ecom_recognition.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )

    # The state machine (ADR-0057 §3): pending_payment → paid | payment_failed | expired
    # | cancelled; then (ecom09) paid → fulfilled | refunded, fulfilled → refunded. M3b creates ONLY
    # `pending_payment` — "order confirmed" before money moves is the fake status PQ-5 forbids.
    state: Mapped[str] = mapped_column(String, nullable=False, default="pending_payment")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    # Shipping (`ship_*`), the buyer's note and the gift: `models_order.TransactionOrderColumns`.

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomTransaction id={self.id} state={self.state!r}>"


class EcomTransactionLine(LineOrderColumns, Base):
    """What was purchased — a first-class, queryable COPY (ADR-0057 §2).

    THE LINE IS A COPY, NOT A POINTER. `page_id` is a plain column with NO foreign key to
    `pages`, and that is the entire point: a merchant deletes a sold-out sellable and this
    row must still say what was bought. An FK would either cascade the history away or
    block the deletion. The same reasoning covers renaming an option value later — history
    does not get rewritten because the catalogue moved on.

    NO JSON BLOB (principle 4/5). Title, slug, kind, quantity, unit price and the variant
    selection are COLUMNS, so an export or a per-instance FastAPI read is enabled now and
    merely built later, rather than needing a migration first.

    The line TOTAL is deliberately not stored: integer cents times an integer quantity is
    exact, and a stored total is a second source of truth that can disagree with the first.
    """

    __tablename__ = "mod_ecom_transaction_line"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    transaction_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("mod_ecom_transaction.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)

    # The sellable this line describes, as it was. No FK — see the class docstring.
    page_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    slug: Mapped[str] = mapped_column(String, nullable=False)
    sellable_kind: Mapped[str] = mapped_column(String, nullable=False)

    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    unit_price_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(String, nullable=False)
    # The flat per-unit shipping AS SOLD. Stored rather than re-derived because the
    # sellable's shipping can change afterwards, and the transaction must still explain
    # its own total.
    shipping_flat_cents_at_sale: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # The variant selection as sold (ECOM-FRESH-M2g) — two option sets maximum, ever, which
    # is exactly what makes columns the right shape instead of a blob. Null on a sellable
    # with no variants, which is most of them.
    variant_1_key: Mapped[str | None] = mapped_column(String, nullable=True)
    variant_1_value: Mapped[str | None] = mapped_column(String, nullable=True)
    variant_2_key: Mapped[str | None] = mapped_column(String, nullable=True)
    variant_2_value: Mapped[str | None] = mapped_column(String, nullable=True)
    # THE PRICE-ONLY CHOICE HAS ITS OWN COLUMNS (ECOM-VAR-01, 1b) — never `variant_*`. Those
    # two pairs are how a line finds the COUNTED row it holds and consumes (`_held`,
    # `consume_stock` match on them), so a price-only value riding there would make a hold
    # count against nothing and a paid order decrement nothing: a silent oversell. Copied as
    # text like the pairs (ADR-0057), with the adjustment AS SOLD so the receipt can say
    # "+$10.00 initials" after the merchant changes the price.
    option_key: Mapped[str | None] = mapped_column(String, nullable=True)
    option_value: Mapped[str | None] = mapped_column(String, nullable=True)
    option_delta_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomTransactionLine {self.title!r} x{self.quantity}>"


class EcomRecognition(Base):
    """The device-recognition token (ADR-0057 §5) — the thing that is NOT an email lookup.

    Recognising a returning buyer by the email they TYPE is an enumeration oracle: a
    stranger could learn whether someone is a customer, their first name, and — prefilled
    into the form — where they live. So recognition is keyed to a token issued at checkout
    and held in a cookie. A typed email reveals nothing because nothing is keyed to it.

    THE TOKEN IS STORED HASHED, like a session credential. A database read yields no usable
    token, so a dump of this table cannot be replayed against the recognition endpoint.

    THE PREFILL BINDS TO THE TOKEN, NOT TO ITS EMAIL (BACKLOG-0528). `normalized_email` is the
    address the device TYPED at checkout, proved by nothing, so reading orders by it handed a
    device that typed someone else's address that person's name and ship-to (security audit run
    1, L-01). The endpoint reads only transactions whose `recognition_id` is this row's id. The
    column is still written, as the record of what the token was issued against; nothing reads it.

    Written ONLY when the visitor's consent state permits (CONSENT-01) — it is convenience
    and personalisation, not a strictly-necessary cookie, so it is never written before
    consent and checkout completes fully without it.
    """

    __tablename__ = "mod_ecom_recognition"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    token_hash: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    normalized_email: Mapped[str] = mapped_column(String, nullable=False)
    # Null until a buyer tells us a name — a service or event cart asks for an email and
    # nothing else, so there is no name to greet with, and inventing one is worse than
    # greeting nobody.
    greeting_name: Mapped[str | None] = mapped_column(String, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomRecognition id={self.id}>"


class EcomSellableVariant(Base):
    """One buyable combination of a sellable's option sets (ECOM-FRESH-M2g).

    "Size: Small, Colour: Red" — up to TWO option sets, keys and values entirely the
    author's (AC-M2g.01/.02). The cap is what makes columns the right shape instead of a
    blob: the widest row this table can hold is two key/value pairs, so every option a
    report or an export would want to read is a real column.

    THE COUNTABLE RESOURCE LIVES ON THE ROW THAT IS BOUGHT (AC-M2g.11). When a sellable has
    variants, `count_available` here governs — units for a physical good, seats for an
    event section — and `sellable_ext.inventory_units`/`capacity` stop being the authority
    for it. When a sellable has none, the extension row remains the authority exactly as
    before. One rule, no facet branch, and M3c's advisory lock inherits it: it locks the row
    holding the count without asking which facet it is looking at.

    PRICE INHERITS BY DEFAULT (AC-M2g.09). `price_cents` NULL means "the sellable's price",
    so an author who wants one price for every combination types it once and never sees a
    second field demanding a number. A value here overrides for this combination only.

    The rows are a SET owned by their sellable: the write API replaces them wholesale, and
    ON DELETE CASCADE means they cannot outlive the extension they qualify. A transaction
    line does NOT point here — it copies the pair as text (ADR-0057), so renaming an option
    value or deleting the sellable never rewrites what someone bought (AC-M2g.05).
    """

    __tablename__ = "mod_ecom_sellable_variant"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("sellable_ext.page_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)

    # The first option set is required — a variant with no options is just the sellable.
    option_1_key: Mapped[str] = mapped_column(String, nullable=False)
    option_1_value: Mapped[str] = mapped_column(String, nullable=False)
    # The second is optional, and there is no third: two is the cap, in the schema rather
    # than in a convention the editor could exceed.
    option_2_key: Mapped[str | None] = mapped_column(String, nullable=True)
    option_2_value: Mapped[str | None] = mapped_column(String, nullable=True)

    # NULL = inherit the sellable's price. Integer cents like every money column.
    price_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # NULL = this combination is not counted (a service has no countable resource at all —
    # it is the null facet, and giving it a fabricated stock number would be a lie).
    count_available: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Author order, so the selector reads the way the matrix was written rather than
    # alphabetically. Sorting by value would put "Large" before "Small".
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomSellableVariant {self.option_1_value!r}/{self.option_2_value!r}>"


class EcomOptionValue(Base):
    """What a variant ROW cannot say about one option VALUE (ECOM-VAR-01).

    Two things attach to a value rather than to a combination:

    THE PICTURE (1a). "Metal: gold" has one photograph whatever the length; storing it per
    combination would store the same pointer N times and make the editor fan it out — the
    "typed twice" AC-M2g.08 exists to avoid. `image_media_id` is a real FK, ON DELETE SET
    NULL: a deleted photo withdraws the picture and the value falls back to the sellable's
    cover, instead of a dangling id that renders as a broken image (a jsonb pointer would).

    THE ADJUSTMENT (1b). A value of the sellable's price-only set (`sellable_ext.price_only_key`)
    carries `price_delta_cents`, added to the chosen row's price at the till. A value of a
    COUNTED set must carry 0 here — its price lives on the combination row (AC-M2g.09) — and
    the write API refuses anything else, so one number never has two homes.

    The set of values a COUNTED key has is still derived from the variant rows (two sources
    for "what are the sizes" is how they drift); a row here for such a value only decorates it.
    The price-only set has no variant rows, so its rows here ARE its values, in author order.
    Owned by the sellable (CASCADE) and replaced wholesale with the variants — one write, one
    matrix, one set of decorations.
    """

    __tablename__ = "mod_ecom_option_value"
    __table_args__ = (
        UniqueConstraint(
            "page_id", "option_key", "option_value", name="mod_ecom_option_value_unique"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("sellable_ext.page_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    option_key: Mapped[str] = mapped_column(String, nullable=False)
    option_value: Mapped[str] = mapped_column(String, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    image_media_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("media.id", ondelete="SET NULL"), nullable=True
    )
    price_delta_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomOptionValue {self.option_key!r}={self.option_value!r}>"


class EcomConfig(ConfigOrderColumns, Base):
    """The merchant's commerce words — a singleton per tenant (BACKLOG-0180).

    `paid_line` is what the buyer reads the moment a card is charged. NULL = the module's
    neutral default (`PAID_LINE_DEFAULT`), which promises only what the module does. Rockstar's
    line lives in ROCKSTAR's row (seeded by its client repo), not in the module.
    """

    __tablename__ = "mod_ecom_config"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False)
    paid_line: Mapped[str | None] = mapped_column(Text, nullable=True)
    # BACKLOG-0195 — the trust strip: `[{"caption": str}, …]`, ≤ 6, each ≤ 40 chars, rendered
    # as the brand's mark over the caption on EVERY product page. NULL = no strip. Validated
    # by `TrustStripItem` at the edge and again on read; the merchant's words, verbatim.
    trust_strip: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=True
    )
    # The strip's own mark (ecom15): a media-library image id, or NULL → the site's icon mark.
    trust_strip_mark_media_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # ecom16 (BACKLOG-0197) — the order value at which shipping is waived, NULL = no
    # threshold. Tested at checkout against the discounted value of the physical goods.
    free_over_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # BACKLOG-0220 — what the Offer JSON-LD may state about shipping and returns. Each is NULL
    # until the merchant says it; NULL means the product page states NOTHING on that subject
    # (no country → no shippingDetails and no return policy; no category → no return policy).
    # `ships_to_country` is ISO 3166-1 alpha-2 ("US"): the one destination the shop ships to.
    ships_to_country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    # `finite` (with `return_days`) | `unlimited` | `not_permitted` — schema.org's categories.
    return_policy_category: Mapped[str | None] = mapped_column(String, nullable=True)
    return_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The page that states the policy in words — a site path ("/shipping-returns").
    returns_path: Mapped[str | None] = mapped_column(String, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )
    __table_args__ = (UniqueConstraint("tenant_id", name="mod_ecom_config_tenant_key"),)


class EcomTaxConfig(Base):
    """Whether this shop charges tax, and where its events happen.

    Singleton per tenant, following `mod_email_config`: one row, created on first write.

    THERE IS NO SHOP-WIDE EVENT STATE. An event is taxed where it is held, and a shop can hold
    events in several states, so that jurisdiction lives on the EVENT (`SellableExt.event_state`)
    rather than here.
    """

    __tablename__ = "mod_ecom_tax_config"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False)

    # OFF by default, and off is also the complete answer for a shop quoting tax-inclusive
    # prices — there is no separate "inclusive" mode to configure.
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Per-category switches. Default TRUE: turning tax on collects on everything rated, and
    # switching a category off is a deliberate act rather than a state a shop drifts into.
    goods_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    events_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    __table_args__ = (UniqueConstraint("tenant_id", name="mod_ecom_tax_config_tenant_key"),)

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomTaxConfig enabled={self.enabled}>"


class EcomTaxRate(Base):
    """One state the merchant files in, and what it charges.

    RATES ARE INTEGER THOUSANDTHS OF A PERCENT — 5750 is 5.750%. Integer because this number
    multiplies money and 8.875% is exact as `8875` and inexact as a double; named for its unit
    because "rate" alone has been read as a fraction, a percent and a basis point by three
    different people on the same afternoon.

    TWO RATES, ONE ROW. Physical goods and events are taxed differently and each carries its
    own, so a basket holding a t-shirt and a ticket taxes at two rates and sums. Services are
    absent by design rather than stored as zero: a zero rate is a merchant's declaration that
    the category is taxable at nothing, and services are not taxable at all here.

    ZERO IS LEGAL AND MEANINGFUL. A state with no tax on the category — or a sales-tax holiday
    — is a rate of zero, which is a different fact from having no row: no row means "not a
    jurisdiction I file in", and that destination is not taxed at all.
    """

    __tablename__ = "mod_ecom_tax_rate"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)

    # Two uppercase letters. Shape-checked in the DB, normalised at the edge.
    state: Mapped[str] = mapped_column(String, nullable=False)

    physical_rate_millipercent: Mapped[int] = mapped_column(Integer, nullable=False)
    event_rate_millipercent: Mapped[int] = mapped_column(Integer, nullable=False)

    # PER STATE, not global: whether separately-stated shipping joins the taxable base
    # genuinely varies by jurisdiction, and one global flag is wrong in half the country
    # whichever way it is set.
    shipping_taxable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    __table_args__ = (UniqueConstraint("tenant_id", "state", name="mod_ecom_tax_rate_state_key"),)

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomTaxRate {self.state} phys={self.physical_rate_millipercent}>"


class EcomShippingTier(Base):
    """One band of a per-order shipping table (ecom08, ADR-0091 §2).

    `[min_items, max_items]` inclusive, `max_items` NULL = open-ended. The set for a tenant
    must be contiguous from 1, non-overlapping, with exactly one open-ended tier — enforced
    by `shipping.validate_tiers` on every write and re-checked on read, because the DB can
    express "min ≥ 1" and "max ≥ min" but not "these rows tile the integers". A table that
    fails the rule refuses to price an order rather than guessing (PQ-5).

    THE COUNT IS PHYSICAL GOODS ONLY. Services and events never ship and never count.
    """

    __tablename__ = "mod_ecom_shipping_tier"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    min_items: Mapped[int] = mapped_column(Integer, nullable=False)
    max_items: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cents: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint("tenant_id", "min_items", name="mod_ecom_shipping_tier_start_key"),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomShippingTier {self.min_items}–{self.max_items or 'up'} {self.cents}c>"


class EcomCoupon(Base):
    """A code with two independent effects: something off the subtotal, and/or free shipping
    (ecom08, ADR-0091 §3).

    `code` is stored UPPER-CASED and matched case-insensitively by normalising the buyer's
    input the same way; the `(tenant_id, code)` unique constraint is therefore the
    case-insensitive one. `kind` ∈ {amount, percent, none}: `value` is CENTS for amount,
    BASIS POINTS for percent (1000 = 10.00%), ignored for none. `none` exists for the
    free-shipping-only code.

    `uses` COUNTS SETTLED PAYMENTS ONLY — incremented in `_mark_paid`, never at checkout
    creation — so an abandoned checkout, or a bot opening a thousand of them, cannot exhaust
    a code that no money ever moved on.
    """

    __tablename__ = "mod_ecom_coupon"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    code: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    value: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    free_shipping: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    active_from: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    active_to: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    max_uses: Mapped[int | None] = mapped_column(Integer, nullable=True)
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    __table_args__ = (UniqueConstraint("tenant_id", "code", name="mod_ecom_coupon_code_key"),)

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomCoupon {self.code} {self.kind}={self.value} free_ship={self.free_shipping}>"
