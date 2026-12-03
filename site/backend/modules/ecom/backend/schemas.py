"""Ecom Pydantic contract — the `sellable_ext` discriminated union (ADR-0058 §3).

`sellable_kind` is the discriminator (Pydantic v2 discriminated union). There is ONE
model per facet, and the honest-empty invariant (PQ-5) is enforced HERE, not in the
DB — because the DB cannot express "NOT NULL only when kind = X" (ADR-0058 §3):

  - the physical-only fields (inventory_units / sku / gtin)
    exist ONLY on the physical models; the service-only field (bookable) exists ONLY
    on the service models;
  - `model_config = extra="forbid"`, so a `service` payload carrying `inventory_units`
    is a validation error — the field is meaningless for it, not a silently-ignored
    extra. This is the half of the invariant a permissive model would lose;
  - `price_cents` is required on BOTH facets; `inventory_units` is required on
    physical and `bookable` on service — so a physical good with no inventory, or a
    service with no bookable flag, is a 422 before any DB write.

`event` (capacity + time slot) is ADR-0058's third facet and lands with M2e — as one
more arm here, one branch in commerce.derive_availability, and nullable columns. That
is the §5 facet-addition rule; adding it must not touch the two arms below.

`digital_good` is RESERVED, not built (§6): it is absent from this union, so a payload
naming it is a 422 rather than a silent accept.

This is the RTS-2 spec-first contract. M2b exposes the READ half (SellableRead +
`sellable_read_from_row`); the *In models are the write contract M2d consumes — they
live here now so the read, the write, and the ORM cannot drift (one source).
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Annotated, Literal, cast

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator, model_validator

from schemas.blocks import SectionContentNode

from .commerce import Availability as _Availability
from .commerce import derive_availability, format_price
from .coupons import normalize_code
from .order_schemas import BuyerNote, GiftIn, ship_line
from .shop_words import (
    GIFT_PLACEHOLDER_DEFAULT,
    PAID_LINE_DEFAULT,
    PAID_LINE_MAX,
    GiftPlaceholderIn,
)

if TYPE_CHECKING:
    from .models import EcomOptionValue, EcomSellableVariant, SellableExt

Bookable = Literal["offered", "paused"]


# --- WRITE contract (M2d consumes; defined here as the single source) ----------


# Core's gallery-binding name shape (schemas/galleries.GalleryBinding.name — SLUG_REGEX,
# max 40). Restated here rather than imported so the module's contract does not reach into
# core's schema package for a value it only needs to VALIDATE against; the migration's CHECK
# constraint says the same thing a third time, at the layer that must still be true when
# both of these have been rewritten.
GALLERY_NAME_PATTERN = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
GALLERY_NAME_MAX = 40


class _SellableInBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brand: str | None = None
    price_cents: int = Field(..., ge=0, description="Integer cents — never a float.")
    currency: str = Field(default="USD", min_length=3, max_length=3, description="ISO-4217.")
    # ECOM-GAL-01 — the author's EXPLICIT choice of which of the page's gallery bindings
    # fills the product template's image slot. On the base, so every facet carries it
    # through one shape: pictures are not a property of being a physical good.
    #
    # None = no product gallery, and that is a real answer rather than an unfinished one —
    # the page falls to its cover, then to the typographic name-cover, and the Commerce
    # control says so in words. The router additionally refuses a name that does not
    # resolve to one of THIS page's bindings; the shape check here cannot see the page.
    gallery_name: str | None = Field(
        default=None,
        max_length=GALLERY_NAME_MAX,
        pattern=GALLERY_NAME_PATTERN,
        description=(
            "Name of one of the page's gallery bindings to show above the fold, or null "
            "for none. Must name a binding that exists on this page."
        ),
        examples=["studio-shots"],
    )
    # The ONE add-on this sellable offers beside itself (John, 2026-09-17): another
    # physical good on this site, rendered as a checkbox in the buy row and added to the
    # cart as its own line. Not itself; not a service or an event (the router checks —
    # the shape cannot see the other row). Null = no add-on, and that is a real answer.
    addon_page_id: uuid.UUID | None = Field(
        default=None,
        description=(
            "Page id of ONE other physical-good sellable offered as an add-on ('add a "
            "chain?'), or null. The add-on lands in the cart as its own removable line "
            "at its own price and count. Refused if it is this page, is not a sellable, "
            "or is not a physical good."
        ),
    )


class ServiceIn(_SellableInBase):
    """The NULL facet (ADR-0058 §4): the bare substrate plus an availability flag."""

    sellable_kind: Literal["service"]
    bookable: Bookable = Field(..., description="Service availability flag (required).")


class PhysicalGoodIn(_SellableInBase):
    """Inventory + identifiers. Adds columns; adds no new invariant.

    Shipping is NOT here since ecom08: it is per ORDER, tiered by item count, on the
    shop's tier table (ADR-0091 §2). A per-sellable `shipping_flat_cents` in a payload is
    rejected by `extra="forbid"` — the field is gone, not ignored.
    """

    sellable_kind: Literal["physical_good"]
    inventory_units: int = Field(..., ge=0, description="Unit count on hand (required).")
    sku: str | None = None
    gtin: str | None = None


class EventIn(_SellableInBase):
    """One occurrence, at one calendar moment, that many people attend (ADR-0058 §4).

    NOT a per-customer appointment slot: there is no slot array and no per-attendee time.
    Recurrence is deliberately absent from v1 and lands later as NEW fields, never by
    re-meaning `starts_at`.
    """

    sellable_kind: Literal["event"]
    capacity: int = Field(..., ge=0, description="Seats at THIS occurrence (required).")
    starts_at: datetime = Field(..., description="The occurrence's instant (required).")
    ends_at: datetime | None = Field(
        default=None, description="Optional — '7pm tonight' often has no stated end."
    )
    # WHERE IT IS HELD, for tax (ecom06). OPTIONAL here on purpose: a shop with tax switched
    # off sells tickets without ever naming a state, and requiring it would make every existing
    # event unsaveable. The requirement is conditional on something this layer cannot see —
    # whether the shop charges tax — so the checkout enforces it, and refuses rather than
    # guessing a jurisdiction.
    event_state: str | None = Field(
        default=None, min_length=2, max_length=2, pattern=r"^[A-Za-z]{2}$"
    )

    @field_validator("event_state")
    @classmethod
    def _upper_event_state(cls, value: str | None) -> str | None:
        return value.upper() if value else None

    @field_validator("starts_at", "ends_at")
    @classmethod
    def _must_be_aware(cls, v: datetime | None) -> datetime | None:
        """A naive datetime is refused rather than assumed to be UTC.

        Assuming a zone silently shifts an event by hours, on the one field where being
        wrong looks exactly like real data. The caller states the offset or it is a 422.
        """
        if v is not None and v.tzinfo is None:
            raise ValueError("must include a timezone offset")
        return v

    @model_validator(mode="after")
    def _window_is_coherent(self) -> EventIn:
        if self.ends_at is not None and self.ends_at <= self.starts_at:
            raise ValueError("ends_at must be after starts_at")
        return self


# The write union — validate an inbound payload with TypeAdapter(SellableExtIn).
SellableExtIn = Annotated[
    ServiceIn | PhysicalGoodIn | EventIn, Field(discriminator="sellable_kind")
]


# --- READ contract (this module emits) ----------------------------------------


class AvailabilityRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display: str | None = Field(
        ...,
        description=(
            "What the page shows: null when quiet (comfortable stock, or an offered "
            "service); else a short cue — 'N left' / 'Out of stock' / 'Unavailable'. "
            "There is deliberately no 'In stock' badge in any state."
        ),
    )
    schema_org: str = Field(
        ..., description="schema.org ItemAvailability token: 'InStock' | 'OutOfStock'."
    )


class VariantRead(BaseModel):
    """One buyable combination, as the storefront needs it (ECOM-FRESH-M2g).

    `price_display` is resolved here — the variant's own price when it has one, the
    sellable's otherwise — so the page and the JSON-LD read the SAME string for the SAME
    combination and price parity survives variants (ADR-0058 §4).
    """

    model_config = ConfigDict(extra="forbid")

    options: list[OptionPair]
    price_cents: int
    price_display: str
    availability: AvailabilityRead
    # The AUTHORED half, for the workbench's variants editor (BACKLOG-0177): the row's own
    # price or null when it inherits the sellable's (AC-M2g.09), and its count. The resolved
    # `price_cents` above cannot say which of the two it was, and the editor must round-trip
    # exactly what the author wrote. `count_available` is null on a service (nothing counted).
    price_override_cents: int | None = None
    count_available: int | None = None


class OptionPair(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    value: str


class OptionValueRead(BaseModel):
    """What one option VALUE carries beyond its name (ECOM-VAR-01): its picture, if the
    author gave it one, and — on the price-only set — its adjustment. Zero on a counted
    set's value, always: that value's price lives on the combination row."""

    model_config = ConfigDict(extra="forbid")

    value: str
    image_media_id: uuid.UUID | None = None
    price_delta_cents: int = 0


class OptionSetRead(BaseModel):
    """One option set and its values, in the author's order — what the selector renders.

    A COUNTED set is derived from the variant rows rather than stored separately: two
    sources for "what are the sizes" is how a set and its combinations drift apart. The
    PRICE-ONLY set (`counts` false, ECOM-VAR-01) has no rows — its values are the
    `mod_ecom_option_value` rows for its key, in author order. `details` runs parallel to
    `values` and says what each value carries; `values` stays as the plain list every
    existing reader (the selector, the editor's chips) already consumes.
    """

    model_config = ConfigDict(extra="forbid")

    key: str
    values: list[str]
    counts: bool = True
    details: list[OptionValueRead] = Field(default_factory=list)


class OfferRead(BaseModel):
    """One PURCHASABLE SELECTION, resolved (ECOM-VAR-01): the counted combination (if any)
    crossed with the price-only value (if any). Where `variants` are the ROWS an author edits
    — one count each — `offers` are what a buyer can put in the cart, each with the price the
    till will charge and the picture the fold shows. The two lists coincide exactly when there
    is no price-only set and no value image, which is most sellables.

    `image_media_id` is the RESOLVED cover for this selection: the first set, in author order,
    whose chosen value carries a picture — else null, meaning "the sellable's own cover". One
    resolution, made here, so the fold, the cart line and the Product node cannot disagree.
    """

    model_config = ConfigDict(extra="forbid")

    options: list[OptionPair]
    price_cents: int
    price_display: str
    availability: AvailabilityRead
    image_media_id: uuid.UUID | None = None


class FoldIn(BaseModel):
    """The Sellable tab's FOLD write — the pitch and the product gallery, on their own
    endpoint (`PUT /sellables/{id}/fold`), so the fold band and the Commerce tab (whole-record
    PUT) cannot clobber each other's field. `pitch: []` and null both mean "no pitch" (the read
    reports null so the render has one empty to test); `gallery_name: null` means no gallery."""

    model_config = ConfigDict(extra="forbid")

    pitch: list[SectionContentNode] = Field(default_factory=list, max_length=40)
    gallery_name: str | None = Field(default=None, min_length=1, max_length=120)


class AddonRead(BaseModel):
    """The add-on as the buy row shows it: the words, the price, and whether it is on offer."""

    model_config = ConfigDict(extra="forbid")

    page_id: uuid.UUID
    slug: str
    title: str
    sellable_kind: Literal["physical_good"]
    price_cents: int
    price_display: str
    availability: AvailabilityRead
    # The add-on's RESOLVED cover (thumbnail → hero → gallery → block), the same picture its
    # own shop card shows. The cart line for an add-on is built from the buy row's checkbox,
    # which knew the words and the price and nothing about the picture — so the add-on was the
    # one line in the drawer with no cover (John, 2026-09-20). UUID-shaped or null.
    image_media_id: str | None = None


class _SellableReadBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page_id: uuid.UUID
    brand: str | None
    price_cents: int = Field(..., description="Integer cents — the machine-readable price.")
    currency: str
    price_display: str = Field(
        ...,
        description=(
            "The server-formatted price. The visible price and the JSON-LD Offer.price "
            "are THIS string, from one format_price call — so a buyer and a crawler "
            "cannot read different numbers (ADR-0058 §4)."
        ),
    )
    availability: AvailabilityRead
    # ECOM-GAL-01 — the chosen gallery binding's name, or null. Read by the module's own
    # renderer to fill the product template's image slot via `ctx.renderGallery(name)`, and
    # by the Commerce tab to seed its control. A NAME is all that crosses: the module never
    # receives the binding's items, media ids, alts or hrefs (ADR-0046 §4).
    gallery_name: str | None = Field(
        default=None,
        description=(
            "The gallery binding shown above the fold, by name; null when none is chosen "
            "(the page falls back to its cover, then to a typographic name-cover)."
        ),
    )

    # ── Pitch (v0.9.83 item 2) ──────────────────────────────────────────────────────────
    # The fold copy beside the cover, as core Section content nodes — authored on the Sellable
    # tab, written through its own endpoint (`PUT /sellables/{id}/pitch`), rendered by core's
    # `renderSectionContent`. On the BASE: every facet has a fold. Read-only HERE — it is not
    # on `SellableExtIn`, so a Commerce-tab save can never overwrite the band's words.
    # (`gallery_name` STAYS on `SellableExtIn` too: the whole-record PUT replaces every column,
    # so the Commerce form round-trips the value it read even though its control moved to the
    # fold band — dropping it there would null the choice on every price edit.)
    pitch: list[SectionContentNode] | None = Field(
        default=None,
        description=(
            "The authored fold copy beside the cover: core Section content nodes (p / h3 / "
            "ul / cta). Null when none is written; the fold then holds the picture, the "
            "price and the controls."
        ),
    )

    # ── Rating (ECOM-PDP-01) ─────────────────────────────────────────────────────────────
    # The rating of the reviews feed this sellable's OWN page places — the media block on the
    # page is the link (BIND-01) — from the SAME derivation the /shop card reads
    # (`feeds.reviews_rating_by_page`, BACKLOG-0153), so the page and the card cannot show
    # different stars. Both None when the page places no rated reviews: the template then
    # renders nothing, never zero stars. On the BASE, like variants: every facet can be
    # reviewed. Read-only — never on the write model; a rating is earned, not authored.
    rating_average: float | None = Field(
        default=None, description="Mean rating of the page's reviews feed, or null when none."
    )
    rating_count: int | None = Field(
        default=None, description="Number of rated reviews on the page's feed, or null when none."
    )

    # ── Variants (ECOM-FRESH-M2g) ──────────────────────────────────────────────────────
    # On the BASE, so all three facets carry them through one shape and no caller branches
    # on kind to find them (AC-M2g.12). Both are EMPTY for a sellable with no variants,
    # which is most of them — and an empty list renders nothing, so today's pages are
    # byte-for-byte what they were (AC-M2g.03).
    option_sets: list[OptionSetRead] = Field(
        default_factory=list,
        description=(
            "The option sets and their values, in the author's order. Empty when the "
            "sellable has no variants."
        ),
    )
    variants: list[VariantRead] = Field(
        default_factory=list,
        description=(
            "Every buyable combination, each with its resolved price and its own availability."
        ),
    )
    offers: list[OfferRead] = Field(
        default_factory=list,
        description=(
            "Every purchasable selection (ECOM-VAR-01): the counted combinations crossed with "
            "the price-only set's values, each with the price the till charges and the "
            "resolved cover. Empty when the sellable has no options at all."
        ),
    )
    price_only_key: str | None = Field(
        default=None,
        description="The option set that adjusts the price without a count of its own, or null.",
    )
    # The add-on, resolved (title, slug, price, availability) — or null when none is named,
    # when the named page is unpublished, or when the caller does not resolve it (the list
    # and feed surfaces do not; only the product page needs it).
    addon: AddonRead | None = Field(
        default=None, description="The offered add-on, resolved, or null."
    )
    # The stored pointer itself, so the editor can round-trip a choice whose target is still a
    # draft (the resolved `addon` above withholds a draft; the author's decision must not
    # vanish from the tab because of it).
    addon_page_id: uuid.UUID | None = Field(
        default=None, description="The add-on page id as stored, resolved or not."
    )


class ServiceRead(_SellableReadBase):
    sellable_kind: Literal["service"]
    bookable: Bookable


class PhysicalGoodRead(_SellableReadBase):
    sellable_kind: Literal["physical_good"]
    inventory_units: int
    sku: str | None
    gtin: str | None


class EventRead(_SellableReadBase):
    sellable_kind: Literal["event"]
    capacity: int
    starts_at: datetime
    ends_at: datetime | None
    event_state: str | None


SellableRead = Annotated[
    ServiceRead | PhysicalGoodRead | EventRead, Field(discriminator="sellable_kind")
]


# ── The variant write contract (ECOM-FRESH-M2g) ──────────────────────────────────────


class VariantIn(BaseModel):
    """One combination as the author states it.

    Keys and values are entirely the author's (AC-M2g.01) — there is no enum of blessed
    names here and no code path anywhere that special-cases "Size" or "Colour".
    """

    model_config = ConfigDict(extra="forbid")

    option_1_key: str = Field(..., min_length=1, max_length=60)
    option_1_value: str = Field(..., min_length=1, max_length=120)
    option_2_key: str | None = Field(default=None, max_length=60)
    option_2_value: str | None = Field(default=None, max_length=120)
    #: NULL inherits the sellable's price — one price typed once (AC-M2g.09).
    price_cents: int | None = Field(default=None, ge=0)
    #: Units for a physical good, seats for an event section. Required on a counted facet
    #: and refused on a service; the facet is known to the ROUTE, not to this model.
    count_available: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _second_set_is_whole(self) -> VariantIn:
        if (self.option_2_key is None) != (self.option_2_value is None):
            raise ValueError("the second option set needs both a key and a value, or neither")
        return self


class OptionValueIn(BaseModel):
    """One option value's decorations (ECOM-VAR-01): a picture and, on the price-only set, an
    adjustment. A counted value may carry a picture and MUST carry 0 — its price is the row's."""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(..., min_length=1, max_length=60)
    value: str = Field(..., min_length=1, max_length=120)
    image_media_id: uuid.UUID | None = None
    #: An adjustment ADDS. Non-negative at the edge (Cesar's cold review of v0.9.88, #5/#6):
    #: the editor's money input cannot express a negative, so a signed delta authored by a
    #: script was silently rewritten to 0 by the next autosave, and the write-time "floor"
    #: that guarded a negative one was neither necessary nor sufficient (a later price cut
    #: was never re-checked). Price the base at the cheapest option; every other option adds.
    price_delta_cents: int = Field(default=0, ge=0, le=1_000_000)


class VariantsIn(BaseModel):
    """The WHOLE set for one sellable — this write replaces, it does not append.

    A set is what an author edits: adding a size means the matrix changes, and a partial
    update would leave the storefront rendering a combination nobody chose. Replacing
    wholesale is also what makes the two-set cap enforceable in one place.

    ECOM-VAR-01 rides the same write: `option_values` (pictures; the price-only set's values
    and adjustments) and `price_only_key` replace wholesale with the rows, so a matrix and
    its decorations are always one author's one save.
    """

    model_config = ConfigDict(extra="forbid")

    variants: list[VariantIn] = Field(default_factory=list, max_length=100)
    option_values: list[OptionValueIn] = Field(default_factory=list, max_length=200)
    price_only_key: str | None = Field(default=None, max_length=60)

    @model_validator(mode="after")
    def _at_most_two_option_sets(self) -> VariantsIn:
        """TWO OPTION SETS IS A HARD CAP (AC-M2g.02), enforced at the write API.

        Checked as the number of DISTINCT KEYS across the set, not per row: three rows each
        carrying two keys can still name three different option sets between them, which is
        the shape a naive per-row check would wave through.
        """
        keys: list[str] = []
        for v in self.variants:
            for key in (v.option_1_key, v.option_2_key):
                if key and key not in keys:
                    keys.append(key)
        counted_keys = list(keys)
        if self.price_only_key is not None:
            if self.price_only_key.strip() == "":
                raise ValueError("the price-only option set needs a name")
            if self.price_only_key in counted_keys:
                raise ValueError(
                    f"“{self.price_only_key}” cannot be both a counted option set and the "
                    "price-only one"
                )
            keys.append(self.price_only_key)
        if len(keys) > 2:
            raise ValueError("a sellable may have at most two option sets")

        # Every row must name the SAME sets, or the matrix is not a matrix: one row keyed
        # "Size" and another keyed "Colour" cannot be rendered as a selector at all.
        if self.variants:
            expected = (self.variants[0].option_1_key, self.variants[0].option_2_key)
            for v in self.variants[1:]:
                if (v.option_1_key, v.option_2_key) != expected:
                    raise ValueError(
                        "every variant must name the same option sets, in the same order"
                    )

        seen: set[tuple[str, str | None]] = set()
        for v in self.variants:
            combo = (v.option_1_value, v.option_2_value)
            if combo in seen:
                raise ValueError("that combination is listed twice")
            seen.add(combo)

        # DECORATIONS NAME REAL VALUES (ECOM-VAR-01). A counted value must exist in the rows,
        # and carries no adjustment (its price is the row's); a price-only value belongs to the
        # named set and may carry one. Anything else is a decoration of nothing.
        counted_values: set[tuple[str, str]] = set()
        for v in self.variants:
            counted_values.add((v.option_1_key, v.option_1_value))
            if v.option_2_key and v.option_2_value:
                counted_values.add((v.option_2_key, v.option_2_value))
        seen_values: set[tuple[str, str]] = set()
        price_only_values = 0
        for ov in self.option_values:
            pair = (ov.key, ov.value)
            if pair in seen_values:
                raise ValueError(f"“{ov.value}” is listed twice under “{ov.key}”")
            seen_values.add(pair)
            if ov.key == self.price_only_key:
                price_only_values += 1
                continue
            if pair not in counted_values:
                raise ValueError(f"“{ov.key}: {ov.value}” is not one of the combinations")
            if ov.price_delta_cents != 0:
                raise ValueError(
                    f"“{ov.key}” counts stock, so “{ov.value}” takes its price from its "
                    "combination, not an adjustment"
                )
        if self.price_only_key is not None and price_only_values == 0:
            raise ValueError(f"“{self.price_only_key}” needs at least one value")
        return self


class EcomErrorResponse(BaseModel):
    """The module's error envelope — matches core's AppError shape."""

    model_config = ConfigDict(extra="forbid")

    detail: str


def _availability_read(av: _Availability) -> AvailabilityRead:
    return AvailabilityRead(display=av.display, schema_org=av.schema)


def stored_instant(value: datetime | None) -> datetime | None:
    """A stored timestamp, read back as an ABSOLUTE instant.

    Public because the payment route needs it too (M4): any code that COMPARES a stored
    instant needs this, and the second caller is what turned it from a local helper into
    part of the module's own vocabulary.

    Found by M3b, and it is an M2e gap rather than a test artifact: the event facet had
    never been READ BACK through the API in any test (the write tests assert the PUT's own
    response, where the row is still the aware value the caller supplied). The first code
    to re-read a stored event was checkout — and on a store without `timestamptz` the value
    comes back NAIVE, so `starts_at <= now` raised TypeError and the whole read 500'd.

    Every instant this system stores is UTC by construction: the write contract REFUSES a
    naive datetime (see `_require_aware`), so a tz-less value can only have lost its zone in
    transit through the store. Interpreting it as UTC is therefore not a guess — it is
    restoring what was written. The alternative, an unhandled TypeError, is a 500 on a
    product page.

    Postgres (every real instance) returns these aware and this is a no-op. It matters for
    the SQLite test path, which is exactly where the gap hid.
    """
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


def _variant_availability(
    kind: str,
    row: SellableExt,
    *,
    count: int | None,
    now: datetime,
) -> _Availability:
    """One combination's availability, from the SAME derivation the sellable uses.

    The count comes from the variant row (AC-M2g.10/.11); everything else — the clock for
    an event, the bookable flag for a service — still comes from the extension, because
    those are properties of the thing, not of the size you picked. A service has no count
    at all, so its variants are as available as it is.
    """
    if kind == "physical_good":
        return derive_availability("physical_good", inventory_units=count or 0)
    if kind == "event":
        return derive_availability(
            "event",
            capacity=count or 0,
            starts_at=stored_instant(row.starts_at),
            now=now,
        )
    return derive_availability("service", bookable=row.bookable)


def variant_reads(
    row: SellableExt,
    variants: Sequence[EcomSellableVariant],
    *,
    now: datetime,
    option_values: Sequence[EcomOptionValue] = (),
) -> tuple[list[OptionSetRead], list[VariantRead], list[OfferRead]]:
    """Variant ORM rows (+ value decorations) → the option sets, the priced combinations
    and the purchasable OFFERS the storefront needs.

    The COUNTED option sets are derived from the rows rather than stored beside them: two
    sources for "what are the sizes" is how a set and its combinations drift apart. Order is
    the author's (`position`), because sorting by value would put Large before Small. The
    PRICE-ONLY set (ECOM-VAR-01) has no rows; it is read from `option_values` for
    `row.price_only_key`, in author order, and appended after the counted sets.

    OFFERS are the cross of the two: each counted combination (or the sellable itself when
    there are none) with each price-only value (or none). Price = row + adjustment, formatted
    HERE so the page, the cart and the JSON-LD read one string (ADR-0058 §4); availability =
    the counted row's (a price-only value is never sold out — it has nothing to count); cover
    = the first set in author order whose chosen value carries a picture.
    """
    price_only_key: str | None = getattr(row, "price_only_key", None)
    if not variants and price_only_key is None:
        return [], [], []

    kind = row.sellable_kind
    base_price = row.price_cents
    currency = row.currency
    ordered = sorted(variants, key=lambda v: (v.position, v.option_1_value or ""))

    # (key, value) → its decoration row, and the price-only set's values in author order.
    decor: dict[tuple[str, str], EcomOptionValue] = {}
    price_only_rows: list[EcomOptionValue] = []
    for ov in sorted(option_values, key=lambda o: (o.position, o.option_value)):
        decor[(ov.option_key, ov.option_value)] = ov
        if price_only_key is not None and ov.option_key == price_only_key:
            price_only_rows.append(ov)

    def _details(key: str, values: list[str]) -> list[OptionValueRead]:
        out: list[OptionValueRead] = []
        for value in values:
            d = decor.get((key, value))
            out.append(
                OptionValueRead(
                    value=value,
                    image_media_id=d.image_media_id if d is not None else None,
                    price_delta_cents=d.price_delta_cents if d is not None else 0,
                )
            )
        return out

    sets: list[OptionSetRead] = []
    if ordered:
        for key_attr, value_attr in (
            ("option_1_key", "option_1_value"),
            ("option_2_key", "option_2_value"),
        ):
            key = getattr(ordered[0], key_attr)
            if not key:
                continue
            values: list[str] = []
            for v in ordered:
                value = getattr(v, value_attr)
                if value and value not in values:
                    values.append(value)
            sets.append(OptionSetRead(key=key, values=values, details=_details(key, values)))
    if price_only_key is not None and price_only_rows:
        po_values = [r.option_value for r in price_only_rows]
        sets.append(
            OptionSetRead(
                key=price_only_key,
                values=po_values,
                counts=False,
                details=_details(price_only_key, po_values),
            )
        )

    reads: list[VariantRead] = []
    for v in ordered:
        # The variant's own price, or the sellable's — resolved HERE, once, so the page and
        # the JSON-LD read the same string for the same combination (ADR-0058 §4).
        price_cents = v.price_cents if v.price_cents is not None else base_price
        options = [OptionPair(key=v.option_1_key, value=v.option_1_value)]
        if v.option_2_key and v.option_2_value:
            options.append(OptionPair(key=v.option_2_key, value=v.option_2_value))
        av = _variant_availability(kind, row, count=v.count_available, now=now)
        reads.append(
            VariantRead(
                options=options,
                price_cents=price_cents,
                price_display=format_price(price_cents, currency),
                availability=_availability_read(av),
                price_override_cents=v.price_cents,
                count_available=v.count_available,
            )
        )

    # THE OFFERS: counted combinations × price-only values. When there are no rows the
    # sellable itself is the one "combination", judged by its own facet (the same
    # derivation the base availability uses); when there is no price-only set the cross is
    # the rows alone, and an offer is its row plus a resolved cover.
    def _cover_for(options: list[OptionPair]) -> uuid.UUID | None:
        for pair in options:
            d = decor.get((pair.key, pair.value))
            image = d.image_media_id if d is not None else None
            if image is not None:
                return image
        return None

    if reads:
        bases: list[tuple[list[OptionPair], int, AvailabilityRead]] = [
            (r.options, r.price_cents, r.availability) for r in reads
        ]
    else:
        # No rows: the sellable's OWN count governs (AC-M2g.11's other half), so its
        # availability is the facet's, from its extension row — not a variant's with no count.
        own = (
            row.inventory_units
            if kind == "physical_good"
            else row.capacity
            if kind == "event"
            else None
        )
        base_av = _availability_read(_variant_availability(kind, row, count=own, now=now))
        bases = [([], base_price, base_av)]
    extras: list[tuple[OptionPair | None, int]] = (
        [
            (
                OptionPair(key=price_only_key, value=r.option_value),
                r.price_delta_cents,
            )
            for r in price_only_rows
        ]
        if price_only_key is not None and price_only_rows
        else [(None, 0)]
    )
    offers: list[OfferRead] = []
    for options, cents, av_read in bases:
        for extra, delta in extras:
            full = list(options) + ([extra] if extra is not None else [])
            if not full:
                continue
            total = max(cents + delta, 0)
            offers.append(
                OfferRead(
                    options=full,
                    price_cents=total,
                    price_display=format_price(total, currency),
                    availability=av_read,
                    image_media_id=_cover_for(full),
                )
            )
    return sets, reads, offers


def _availability_over_variants(
    reads: Sequence[VariantRead], fallback: AvailabilityRead
) -> AvailabilityRead:
    """The SELLABLE's availability when it has variants.

    In stock if ANY combination is — a shirt with Large left is not out of stock — and the
    page stays quiet in that case, because the per-option cue belongs on the selector where
    the buyer is choosing (AC-M2g.06). When nothing is left, the first combination's own
    wording is used: it is the facet's honest phrase ("Out of stock", "Sold out"), already
    derived, rather than a second sentence invented here.
    """
    if not reads:
        return fallback
    live = [r for r in reads if r.availability.schema_org == "InStock"]
    if live:
        return AvailabilityRead(display=None, schema_org="InStock")
    return reads[0].availability


_pitch_node_adapter: TypeAdapter[SectionContentNode] = TypeAdapter(SectionContentNode)


def _pitch_read(row: SellableExt) -> list[SectionContentNode] | None:
    """The stored pitch, re-validated on the way OUT like core's blocks (the column is opaque
    json; the schema is the contract), and null for an empty list."""
    raw = getattr(row, "pitch", None)
    if not raw:
        return None
    return [_pitch_node_adapter.validate_python(n) for n in raw]


def sellable_read_from_row(
    row: SellableExt,
    *,
    now: datetime | None = None,
    variants: Sequence[EcomSellableVariant] = (),
    addon: AddonRead | None = None,
    rating: tuple[float, int] | None = None,
    option_values: Sequence[EcomOptionValue] = (),
) -> ServiceRead | PhysicalGoodRead | EventRead:
    """Compose the read model from a `SellableExt` ORM row.

    The ONE place a stored row becomes a rendered offer. Both the price string and
    the availability pair are derived here, from `commerce`, so every downstream
    surface (the page body, the JSON-LD, the admin list) consumes the SAME derived
    values instead of re-deriving them and drifting (ADR-0058 §5 rule 8).

    `now` is the instant the EVENT facet is judged against. It defaults to the current
    UTC time so the two clock-free facets need no caller change — but a test passes it
    explicitly, which is the whole reason `derive_availability` takes it as an argument
    rather than reading the wall clock itself.

    A facet whose required field is NULL in the DB raises out of
    `derive_availability` rather than rendering a default. That is deliberate: such a
    row is incoherent (the API cannot create one — see the module docstring), and a
    sellable whose availability is unknown must not quietly render as purchasable.
    """
    kind = row.sellable_kind
    price_display = format_price(row.price_cents, row.currency)
    at = now if now is not None else datetime.now(UTC)
    # Derived ONCE and shared by all three arms — the same reason the price string is:
    # a second derivation is a second opinion (ADR-0058 §5 rule 8).
    option_sets, variant_list, offers = variant_reads(
        row, variants, now=at, option_values=option_values
    )
    price_only_key: str | None = getattr(row, "price_only_key", None)

    if kind == "service":
        av = derive_availability(kind, bookable=row.bookable)
        # `derive_availability` raises on a NULL `bookable`, and the DB CHECK admits only
        # 'offered' | 'paused' — so this narrows for the type checker, as `starts_at` does
        # in the event arm, without a second runtime check that could only disagree.
        bookable = cast(Bookable, row.bookable)
        return ServiceRead(
            page_id=row.page_id,
            sellable_kind="service",
            brand=row.brand,
            price_cents=row.price_cents,
            currency=row.currency,
            price_display=price_display,
            availability=_availability_over_variants(variant_list, _availability_read(av)),
            option_sets=option_sets,
            variants=variant_list,
            offers=offers,
            price_only_key=price_only_key,
            gallery_name=row.gallery_name,
            pitch=_pitch_read(row),
            addon=addon,
            rating_average=rating[0] if rating else None,
            rating_count=rating[1] if rating else None,
            addon_page_id=row.addon_page_id,
            bookable=bookable,
        )

    if kind == "physical_good":
        av = derive_availability(
            kind,
            inventory_units=row.inventory_units,
        )
        # Raised above when NULL (an incoherent row the API cannot create), so present here.
        inventory_units = cast(int, row.inventory_units)
        return PhysicalGoodRead(
            page_id=row.page_id,
            sellable_kind="physical_good",
            brand=row.brand,
            price_cents=row.price_cents,
            currency=row.currency,
            price_display=price_display,
            availability=_availability_over_variants(variant_list, _availability_read(av)),
            option_sets=option_sets,
            variants=variant_list,
            offers=offers,
            price_only_key=price_only_key,
            gallery_name=row.gallery_name,
            pitch=_pitch_read(row),
            addon=addon,
            rating_average=rating[0] if rating else None,
            rating_count=rating[1] if rating else None,
            addon_page_id=row.addon_page_id,
            inventory_units=inventory_units,
            sku=row.sku,
            gtin=row.gtin,
        )

    if kind == "event":
        starts_at = stored_instant(row.starts_at)
        ends_at = stored_instant(row.ends_at)
        av = derive_availability(
            kind,
            capacity=row.capacity,
            starts_at=starts_at,
            now=at,
        )
        # `derive_availability` raises when an event's `starts_at` is NULL — an incoherent
        # row the API cannot create — so reaching this line means it is present. The cast
        # narrows for the type checker without adding a second runtime check that could
        # only ever disagree with the first.
        starts_at = cast(datetime, starts_at)
        capacity = cast(int, row.capacity)  # raised above when NULL, same reasoning
        return EventRead(
            page_id=row.page_id,
            sellable_kind="event",
            brand=row.brand,
            price_cents=row.price_cents,
            currency=row.currency,
            price_display=price_display,
            availability=_availability_over_variants(variant_list, _availability_read(av)),
            option_sets=option_sets,
            variants=variant_list,
            offers=offers,
            price_only_key=price_only_key,
            gallery_name=row.gallery_name,
            pitch=_pitch_read(row),
            addon=addon,
            rating_average=rating[0] if rating else None,
            rating_count=rating[1] if rating else None,
            addon_page_id=row.addon_page_id,
            capacity=capacity,
            starts_at=starts_at,
            ends_at=ends_at,
            event_state=row.event_state,
        )

    # Unreachable through the API (the union refuses any other kind) — but a row
    # written around it must fail loudly rather than render as something it is not.
    raise ValueError(f"unknown sellable_kind: {kind!r}")


# ── The checkout contract (ECOM-FRESH-M3b, ADR-0057) ─────────────────────────────────
#
# RTS-2, spec-first: these models were drafted and reviewed BEFORE the endpoint code
# (Angela + Pete, with Orly in at design), because the shape of `CheckoutIn` is where two
# of this story's guarantees are enforced structurally rather than by review discipline:
#
#   1. THERE IS NO FIELD A PRICE COULD ARRIVE IN. A line carries a reference and a
#      quantity. With `extra="forbid"`, a payload that adds `price_cents` or `total` is a
#      422 — not a silently-ignored extra that a later refactor might start trusting
#      (AC-M3b.08).
#   2. THERE IS NO FIELD AN EMAIL COULD ARRIVE IN, on the recognition side. `RecognitionRead`
#      has no request model at all: the token travels as an HttpOnly cookie, so the endpoint
#      cannot be called with an address (AC-M3b.03). If the code to leak it does not exist,
#      it cannot eventually be called.


def _shaped_like_an_address(candidate: str) -> bool:
    """The same conservative edge check the email module's signup applies.

    Deliberately MIRRORED rather than imported: this module hard-requires `email` at the
    manifest level (ADR-0054), but importing another module's ROUTER to borrow a validator
    would couple their import graphs for ten lines of predicate. The justification for
    checking shape at all is the same one signup gives — this address is SHIPPED to a third
    party, so a malformed value spends the tenant's ESP quota and poisons their list. The
    provider's own confirmation remains the real validator; this only rejects the
    obviously-not-an-address.
    """
    local, _, domain = candidate.partition("@")
    return bool(
        local
        and domain
        and "@" not in domain
        and "." in domain
        and not domain.startswith(".")
        and not domain.endswith(".")
        and not any(ch.isspace() for ch in candidate)
    )


class VariantPairIn(BaseModel):
    """One option set as chosen — "Size"/"Small" (ECOM-FRESH-M2g)."""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(..., min_length=1, max_length=60)
    value: str = Field(..., min_length=1, max_length=120)


class CheckoutLineIn(BaseModel):
    """One cart line, as the CLIENT may state it: a reference and a quantity.

    Note what is absent and cannot be added by a caller: any money field. The server reads
    `sellable_ext` for every line and computes every amount itself.
    """

    model_config = ConfigDict(extra="forbid")

    page_id: uuid.UUID
    quantity: int = Field(..., ge=1, le=99)
    # Two option sets maximum, ever — the cap that keeps the line's shape (and the
    # transaction's columns) small and knowable.
    variant: list[VariantPairIn] = Field(default_factory=list, max_length=2)


class ShippingIn(BaseModel):
    """A structured shipping address — asked for ONLY when a physical good is in the cart.

    Structured, not a free-text blob, for the same reason the line items are columns: a
    label printer, an export and a tax question all need the parts, and re-parsing a blob
    later is a migration (ECOM-FRESH-00 principle 5).
    """

    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, ship_line(200)] = Field(..., min_length=1, max_length=200)
    line1: Annotated[str, ship_line(200)] = Field(..., min_length=1, max_length=200)
    line2: Annotated[str, Field(max_length=200), ship_line(200, required=False)] | None = None
    city: Annotated[str, ship_line(120)] = Field(..., min_length=1, max_length=120)
    # Not required: plenty of countries have no state/province (PQ-5). BACKLOG-0331: every
    # field is one line of visible text (`ship_line`); a line break is a 422 naming it.
    region: Annotated[str, Field(max_length=120), ship_line(120, required=False)] | None = None
    postal_code: Annotated[str, ship_line(40)] = Field(..., min_length=1, max_length=40)
    country: Annotated[str, ship_line(100, min_chars=2)] = Field(..., min_length=2, max_length=100)


class CheckoutIn(BaseModel):
    """A checkout submission. Email is the ONLY universally required field (AC-M3b.01)."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(..., min_length=3, max_length=254)  # RFC 5321 SMTP envelope max
    lines: list[CheckoutLineIn] = Field(..., min_length=1, max_length=50)
    # Conditionally required: present iff the cart carries a physical good. The check runs
    # in the ROUTER, not here, because only the server knows each line's facet — asking the
    # client to declare it would be trusting the client with a validation it can lie about.
    shipping: ShippingIn | None = None
    # The buyer's consent decision, relayed by the client (CONSENT-01 owns the asking). False,
    # the default, writes NO recognition token: a client that never asks opts nobody in (M3b.06).
    remember_me: bool = False
    # ecom22: the checkout consent version the page rendered (GET /payments/config `consent`).
    consent_version: str | None = Field(default=None, max_length=40)
    # A coupon code as typed (ecom08), normalised and checked server-side; an invalid code is a
    # named refusal (`COUPON_INVALID` + reason), never a silent no-op (DOD-5).
    coupon_code: str | None = Field(default=None, max_length=40)
    note: BuyerNote | None = None  # BACKLOG-0324: normalised + capped in `order_extras`
    gift: GiftIn | None = None  # BACKLOG-0325: refused (409) unless the shop offers it here

    @field_validator("email")
    @classmethod
    def _email_shape(cls, v: str) -> str:
        candidate = v.strip()
        if not _shaped_like_an_address(candidate):
            raise ValueError("that does not look like an email address")
        return candidate


class CheckoutLineOut(BaseModel):
    """A priced line, echoed back — every number computed server-side."""

    model_config = ConfigDict(extra="forbid")

    page_id: uuid.UUID
    title: str
    slug: str
    sellable_kind: str
    quantity: int
    unit_price_cents: int
    unit_price_display: str
    line_total_cents: int
    line_total_display: str
    variant: list[VariantPairIn] = Field(default_factory=list)


#: The trust strip's bounds (BACKLOG-0195): five across is the shape; six is the cap so a
#: sixth promise wraps rather than crushes. A caption is two short lines, uppercase by CSS.
TRUST_STRIP_MAX_ITEMS = 6
TRUST_STRIP_CAPTION_MAX = 40


class TrustStripItem(BaseModel):
    """One promise: the brand's mark (drawn by the renderer — one asset, not per item) over a
    caption. No link, no click (John, 2026-09-21: "no clicks or anything")."""

    model_config = ConfigDict(extra="forbid")

    caption: str = Field(..., min_length=1, max_length=TRUST_STRIP_CAPTION_MAX)

    @field_validator("caption")
    @classmethod
    def _one_line(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("a caption needs words")
        return cleaned


TrustStrip = Annotated[list[TrustStripItem], Field(max_length=TRUST_STRIP_MAX_ITEMS)]


class CommerceConfigRead(BaseModel):
    """The merchant's commerce words, for the Orders tab and the checkout."""

    model_config = ConfigDict(extra="forbid")

    #: The stored line, or null when the merchant has not written one (the default speaks).
    paid_line: str | None
    #: What the buyer actually reads: the merchant's line, the default, or 0314's no-claim line.
    paid_line_effective: str
    receipt_emailed: bool = True  # 0314: false = no sending key, the buyer reads the no-claim line
    paid_line_default: str = PAID_LINE_DEFAULT
    #: BACKLOG-0195 — the strip as stored; empty when none. The Commerce tab edits it here;
    #: the product page reads it through `StorefrontRead`.
    trust_strip: list[TrustStripItem] = Field(default_factory=list)
    #: The strip's own mark — a media id, or null → the site's icon mark (ecom15).
    trust_strip_mark_media_id: str | None = None


class CommerceConfigWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: Blank or null clears the merchant's line and the default speaks again; OMITTED leaves
    #: it (BACKLOG-0195 — two forms share this PUT).
    paid_line: str | None = Field(default=None, max_length=PAID_LINE_MAX)
    #: BACKLOG-0195 — omitted leaves the strip as it is; `[]` clears it. Applied only when
    #: present (`model_fields_set`), so the paid-line form's own PUT never wipes the strip.
    trust_strip: TrustStrip | None = None
    #: The strip's mark: a media-library id (UUID-shaped — it lands in a URL the browser
    #: requests, like every media reference); null clears it; omitted leaves it.
    trust_strip_mark_media_id: str | None = Field(
        default=None,
        pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    )


#: schema.org MerchantReturnPolicy categories, by their plain names (BACKLOG-0220).
ReturnPolicyCategory = Literal["finite", "unlimited", "not_permitted"]


class StorefrontShippingBand(BaseModel):
    """One band of the shop's rate card as the public storefront states it (BACKLOG-0220b):
    `[min_items, max_items]` inclusive, `max_items` null = open-ended, `cents` what an order
    of that many physical items pays. The same rows checkout charges from, read-only."""

    model_config = ConfigDict(extra="forbid")

    min_items: int
    max_items: int | None = None
    cents: int


class StorefrontRead(BaseModel):
    """The shop-level words a PRODUCT PAGE renders — public, unauthenticated (BACKLOG-0195).

    Separate from `SellableRead` on purpose: the strip is the shop's, not the sellable's, and a
    per-sellable read carrying a per-shop field would restate it N times."""

    model_config = ConfigDict(extra="forbid")

    trust_strip: list[TrustStripItem]
    #: The strip's mark as a same-origin media URL (uncropped rendition), or null → the site
    #: mark. Resolved server-side so the renderer never builds a URL from a stored id.
    trust_strip_mark_url: str | None = None
    #: BACKLOG-0197 — the live free-shipping line as the shop would say it ("$150"), or null
    #: when the shop has none. The strip's captions stay the merchant's own words; this is
    #: what a cart line or caption CAN quote so the page and the till say one number.
    free_shipping_over_display: str | None = None
    #: BACKLOG-0220 — what one item's Offer may state about shipping and returns, resolved
    #: here so the JSON-LD builder derives nothing. `one_item_shipping_cents` is the band a
    #: ONE-item order pays (the band starting at 1), null with no bands. The rest are the
    #: merchant's settings verbatim, null when unset — and unset means the Offer says nothing.
    one_item_shipping_cents: int | None = None
    free_over_cents: int | None = None
    #: BACKLOG-0220b — the whole rate card, band by band, so the Offer can state the shop's
    #: shipping as the till applies it: by item count per ORDER, waived when the whole cart
    #: reaches `free_over_cents`. Empty with no bands.
    shipping_bands: list[StorefrontShippingBand] = Field(default_factory=list)
    ships_to_country: str | None = None
    return_policy_category: ReturnPolicyCategory | None = None
    return_days: int | None = None
    returns_path: str | None = None
    gift_offered: bool = False  # BACKLOG-0325: the drawer offers "Gift?" only when true
    gift_placeholder: str = GIFT_PLACEHOLDER_DEFAULT  # BACKLOG-0370: the shop's, else default


class CheckoutOut(BaseModel):
    """The recorded, UNPAID transaction.

    `state` is `pending_payment` and the response says so. M3b ends here: reporting an
    order as confirmed before money moves would be exactly the fake status PQ-5 forbids,
    and M4 is what makes any other state reachable.
    """

    model_config = ConfigDict(extra="forbid")

    transaction_id: uuid.UUID
    # BACKLOG-0168 — the human handle (`orders.order_number`: first 8 hex, upper-cased), the
    # SAME string the receipt, the merchant notification and the Orders tab carry. The buyer's
    # screen used to derive its own and got the casing wrong; one reference, one source.
    number: str
    state: str
    currency: str
    subtotal_cents: int
    subtotal_display: str
    shipping_cents: int
    shipping_display: str
    tax_cents: int = 0
    # NULL when there is no tax to show, and that is the point (ecom06). A `$0.00` tax row
    # reads as "no tax is due here" — a statement about the buyer's tax position that this
    # shop has not earned the right to make, and which is often simply false (the shop may
    # not collect in that state; someone else may). The client renders the row only when this
    # is present, so "no tax line" and "zero tax" stay different things on screen.
    tax_display: str | None = None
    # ecom08 — the coupon's effect, echoed so the buyer sees exactly what was applied.
    # `discount_display` is NULL when no code was used (no "−$0.00" row); `shipping_waived`
    # is true when the code set the shipping line to zero, so the client can say "Free"
    # rather than "$0.00" for a reason it can name.
    discount_cents: int = 0
    discount_display: str | None = None
    coupon_code: str | None = None
    shipping_waived: bool = False
    #: BACKLOG-0197 — `threshold` | `coupon` | null: why the shipping line is zero, so the
    #: drawer can say "Free shipping over $150" or "Free with CODE" and not just "Free".
    shipping_waived_reason: Literal["threshold", "coupon"] | None = None
    total_cents: int
    total_display: str
    lines: list[CheckoutLineOut]
    #: 0180: the paid ending, server-resolved. 0314: `receipt_emailed` false = no "emailed" claim.
    paid_line: str = PAID_LINE_DEFAULT
    receipt_emailed: bool = True
    is_gift: bool = False  # 0325, S4 review #2: what was RECORDED, never what the drawer held


class RecognitionRead(BaseModel):
    """What a RECOGNISED device gets back: a name to greet, and an address to prefill.

    There is no request model. The token arrives as an HttpOnly cookie and nothing else is
    accepted, which is AC-M3b.03 made structural. An unknown device gets 204 — no body, no
    hint, and the same response whether or not the person behind it has ever bought
    anything.
    """

    model_config = ConfigDict(extra="forbid")

    greeting_name: str | None
    shipping: ShippingIn | None


# ── Sales tax configuration (ecom06) ────────────────────────────────────────────────────
#
# THE MERCHANT DECLARES THEIR OWN NEXUS. Adding a state IS the declaration that they collect
# there. Nothing in this module determines where nexus exists, and no message it returns may
# suggest it does — the same posture the SAQ level takes.


class TaxRateWrite(BaseModel):
    """One state the merchant files in."""

    model_config = ConfigDict(extra="forbid")

    # Normalised, not merely validated: a merchant typing "oh" means Ohio, and storing it that
    # way would silently fail to match a destination the resolver normalises to "OH".
    state: str = Field(min_length=2, max_length=2, pattern=r"^[A-Za-z]{2}$")

    # THOUSANDTHS OF A PERCENT — 5750 is 5.750%. Integer end to end, because this multiplies
    # money and a float rate makes 8.875% inexact. The editor does the decimal↔integer
    # conversion so the merchant types "5.75"; the wire and the column stay integers.
    physical_rate_millipercent: int = Field(ge=0, le=100_000)
    event_rate_millipercent: int = Field(ge=0, le=100_000)

    # Per state, because whether separately-stated shipping is taxable genuinely varies.
    shipping_taxable: bool = False

    @field_validator("state")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.upper()


class TaxRateRead(TaxRateWrite):
    """A stored rate row."""

    model_config = ConfigDict(extra="forbid")


class TaxConfigWrite(BaseModel):
    """The whole tax configuration, written as one document.

    WHY THE FULL SET RATHER THAN PER-ROW ROUTES. The rates are one coherent declaration — "here
    is where I collect" — and a partial write cannot express removing a state. A merchant who
    stops filing in a jurisdiction must be able to say so, and with per-row DELETEs that is a
    second endpoint, a second failure mode and a second thing to get wrong halfway.
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False

    # Per-category switches. Both default TRUE so an older client that omits them cannot
    # silently stop a shop collecting — an absent field must never be the destructive value.
    goods_enabled: bool = True
    events_enabled: bool = True

    rates: list[TaxRateWrite] = Field(default_factory=list)

    @field_validator("rates")
    @classmethod
    def _no_duplicate_states(cls, value: list[TaxRateWrite]) -> list[TaxRateWrite]:
        """One row per state, refused at the edge as well as in the DB.

        The unique constraint would catch this as a 500-shaped integrity error after a partial
        write; refusing here names the actual problem. Two rows for one state would make "the
        rate for OH" depend on row order, which is how two customers get charged differently.
        """
        seen = {rate.state for rate in value}
        if len(seen) != len(value):
            raise ValueError("each state may appear only once")
        return value


class TaxConfigRead(BaseModel):
    """What the editor renders, and what the storefront never sees.

    THERE IS NO PUBLIC READ OF THIS. A rate table is not secret, but it is also not something a
    buyer's browser needs: the tax on an order is computed server-side and arrives with the
    recorded transaction. Publishing the table would invite a client-side "estimate" that
    disagrees with the charge.
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool
    goods_enabled: bool
    events_enabled: bool
    rates: list[TaxRateRead]


# ── Shipping tiers (ecom08) ──────────────────────────────────────────────────────────────
#
# WRITTEN by the editor only, like the tax table. The shipping on an order is computed
# server-side from the count of physical items and arrives with the recorded transaction; the
# storefront never estimates a cart's shipping. Since BACKLOG-0220b the public storefront read
# STATES the band table (the shop's published rate card) for the Offer's structured data.


class ShippingTierWrite(BaseModel):
    """One band: `[min_items, max_items]` inclusive; `max_items` NULL = open-ended."""

    model_config = ConfigDict(extra="forbid")

    min_items: int = Field(ge=1)
    max_items: int | None = Field(default=None, ge=1)
    cents: int = Field(ge=0)


class ShippingTierRead(ShippingTierWrite):
    model_config = ConfigDict(extra="forbid")


class ShippingConfigWrite(BaseModel):
    """The whole tier table as one document — a REPLACE, for the same reason the tax table is
    written whole: the set is one statement ("this is how I charge"), and contiguity is a
    property of the set, not of any row. Validated by `shipping.validate_tiers` in the router
    so the merchant sees the gap or overlap named."""

    model_config = ConfigDict(extra="forbid")

    tiers: list[ShippingTierWrite] = Field(default_factory=list, max_length=20)
    #: BACKLOG-0197 — the order value at which shipping is waived, in cents; null = no
    #: threshold. Part of the same statement as the tiers ("this is how I charge"), so it is
    #: written with them. Tested at checkout against the DISCOUNTED value of the physical
    #: goods (ADR-0091 §3, amended).
    free_over_cents: int | None = Field(default=None, ge=0)
    # BACKLOG-0220 — what a product's Offer JSON-LD may state. Applied ONLY when the request
    # carries the field (`model_fields_set`), so a client that still sends just the bands and
    # the free-over line never wipes them; `null` clears. `return_days` is written only WITH
    # `return_policy_category` — a window is a property of its category, never set alone.
    # Each unset field means the product page states nothing on that subject — never a guess
    # (PQ-5).
    ships_to_country: str | None = Field(default=None, pattern=r"^[A-Z]{2}$")
    return_policy_category: ReturnPolicyCategory | None = None
    return_days: int | None = Field(default=None, ge=1, le=3650)
    returns_path: str | None = Field(
        default=None, max_length=300, pattern=r"^/[A-Za-z0-9._~/%-]*$"
    )
    gift_enabled: bool | None = None  # BACKLOG-0325: applied only when sent (null = leave it)
    gift_placeholder: GiftPlaceholderIn = None  # 0370: cleaned, then held to 80 (shop_words)

    @model_validator(mode="after")
    def _window_matches_category(self) -> ShippingConfigWrite:
        """A return window exists only for a `finite` policy, and a `finite` policy has one —
        checked only when the request states the category, so a days-only PUT is not refused
        for a category it did not send."""
        if "return_policy_category" in self.model_fields_set:
            if self.return_policy_category == "finite" and self.return_days is None:
                raise ValueError("A limited return window needs its number of days.")
            if self.return_policy_category != "finite" and self.return_days is not None:
                raise ValueError("Return days apply only to a limited return window.")
        return self


class ShippingConfigRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tiers: list[ShippingTierRead]
    free_over_cents: int | None = None
    ships_to_country: str | None = None
    return_policy_category: ReturnPolicyCategory | None = None
    return_days: int | None = None
    returns_path: str | None = None
    gift_enabled: bool = False  # BACKLOG-0325: off until the merchant offers it
    gift_placeholder: str | None = None  # BACKLOG-0370: the shop's words; null = the default


# ── Coupons (ecom08) ─────────────────────────────────────────────────────────────────────


CouponKind = Literal["amount", "percent", "none"]


class CouponWrite(BaseModel):
    """One code. `value` is CENTS for `amount`, BASIS POINTS for `percent` (1000 = 10.00%),
    and must be 0 for `none` (the free-shipping-only code)."""

    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")
    kind: CouponKind
    value: int = Field(default=0, ge=0)
    free_shipping: bool = False
    active_from: datetime | None = None
    active_to: datetime | None = None
    max_uses: int | None = Field(default=None, ge=1)
    enabled: bool = True

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        # ONE normalisation, shared with the lookup side, so a code is stored exactly the way
        # a buyer's input is matched against it.
        return normalize_code(value)

    @field_validator("active_from", "active_to")
    @classmethod
    def _must_be_aware(cls, v: datetime | None) -> datetime | None:
        """A naive window edge is refused, not assumed (same rule as an event's start).

        Comparing a naive edge with an aware one raised TypeError inside `_coherent` — a 500
        for a typo, found in review. A 422 that says "include a timezone offset" is the answer.
        """
        if v is not None and v.tzinfo is None:
            raise ValueError("must include a timezone offset")
        return v

    @model_validator(mode="after")
    def _coherent(self) -> CouponWrite:
        if self.kind == "percent" and self.value > 10_000:
            raise ValueError("a percent coupon cannot exceed 100%")
        if self.kind == "none" and self.value != 0:
            raise ValueError("a free-shipping-only coupon carries no value")
        if self.kind == "none" and not self.free_shipping:
            raise ValueError("a coupon must do something — set a kind or free shipping")
        if self.active_from and self.active_to and self.active_to < self.active_from:
            raise ValueError("a coupon cannot end before it starts")
        return self


class CouponRead(CouponWrite):
    """A stored code, plus how many settled payments have used it."""

    model_config = ConfigDict(extra="forbid")

    uses: int = 0


class CouponsWrite(BaseModel):
    """The whole code list as one document — a REPLACE keyed on `code`. `uses` is never
    written by the client: a code that survives the replace keeps its count."""

    model_config = ConfigDict(extra="forbid")

    coupons: list[CouponWrite] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def _unique(self) -> CouponsWrite:
        seen: set[str] = set()
        for coupon in self.coupons:
            if coupon.code in seen:
                raise ValueError(f"the code {coupon.code} appears twice")
            seen.add(coupon.code)
        return self


class CouponsRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    coupons: list[CouponRead]


# ── The priced storefront list (ecom09) ──────────────────────────────────────────────────
#
# PUBLIC, published-only. What a card needs and nothing a page does not already say: the
# price the sellable's own page shows, and whether it is a "from" price (variants at
# different prices). One read for the whole index, keyed by slug for the cards to match.


class SellableListItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str
    # The sellable's page id — the cart line's identity, so the storefront card can carry the
    # page's own buy wrapper and add to the cart without a second read (M10 refinement,
    # John 2026-09-08: every product card is the same card, everywhere).
    page_id: uuid.UUID
    sellable_kind: str
    price_cents: int
    price_display: str
    # True when variants carry different prices and `price_display` is the LOWEST — the card
    # says "from" rather than stating a number some combinations exceed (PQ-5).
    from_price: bool
    # schema.org availability of the sellable as the page derives it, so a sold-out card can
    # say so without a second read.
    availability: str
    # The page's own sentence for a not-in-stock state; null when healthy (quiet).
    availability_display: str | None = None
    has_variants: bool = False  # a variant sellable's card action is the page, not a button
    max_qty: int | None = None  # the cart's ceiling (inventory / capacity); null for a service
    # The rating of the reviews feed the sellable's own page places (stars + count on the card,
    # John 2026-09-14); both null when it places none: no stars, never "0 reviews".
    rating_average: float | None = None
    rating_count: int | None = None
    starts_at: str | None = Field(default=None, exclude_if=lambda v: v is None)  # SH1, BACKLOG-0557
    starts_at_display: str | None = Field(default=None, exclude_if=lambda v: v is None)
    starts_at_unzoned: bool | None = Field(default=None, exclude_if=lambda v: v is None)


class SellableList(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[SellableListItem]
