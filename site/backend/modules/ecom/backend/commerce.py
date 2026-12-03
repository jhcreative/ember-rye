"""Pure commerce derivations — price formatting + availability (ADR-0058 §4/§5, ADR-0044 §6).

SALVAGED VERBATIM from the removed E7 module (ECOM-FRESH-M2b): the only change is
the E7 vocabulary `product_kind` → ADR-0058's `sellable_kind`. Everything else —
the thresholds, the quiet-when-healthy rule, the raise-on-missing-signal posture —
is the reviewed E7 behaviour, kept because it was right.

These two functions are the SINGLE source for the numbers a sellable page shows.
They are deliberately PURE (no DB, no I/O, no framework): the read router, the
offer rail and the Product/Offer JSON-LD all pass a sellable through the SAME
formatter and the SAME availability derivation. That is how price-parity ("one
number, server-formatted, for buyer and crawler alike") and the quiet-when-healthy
availability invariant stay true across three surfaces instead of being
re-implemented — and drifting — in each. Keep them pure; keep them here.

ADR-0058 §5 rule 8 depends on this file: display and schema.org availability are
returned TOGETHER from one call, so a caller cannot derive one without the other
and they cannot disagree.

The `event` facet's branch lands with ECOM-FRESH-M2e; adding it is one `elif` here
plus one union arm — which is exactly the ADR-0058 §5 facet-addition rule.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Literal

# "N left" appears only at or below this count; above it the page is quiet (ADR-0058
# §4 — a scarcity cue is signal, an "In stock" badge is noise).
LOW_STOCK_THRESHOLD = 5

# "N seats left" appears only at or below this count. Separate from LOW_STOCK_THRESHOLD
# on purpose: a nearly-full class is urgent at a different number than a nearly-empty
# shelf, and tying them together would mean tuning one to break the other.
LOW_SEATS_THRESHOLD = 5

# schema.org ItemAvailability tokens (mapped to the full schema.org URL at render).
# `SoldOut` joins the pair for the event facet: a sold-out class is NOT the same claim as
# an out-of-stock shelf — schema.org distinguishes them, and an event that could be
# restocked tomorrow is exactly what `SoldOut` does not mean.
SchemaAvailability = Literal["InStock", "OutOfStock", "SoldOut"]


@dataclass(frozen=True)
class Availability:
    """The derived availability of a sellable — display + schema, from ONE signal.

    `display` is what the page shows: None when stock is comfortable (quiet), else
    a short cue ("3 left", "Out of stock", "Unavailable"). `schema` is the
    schema.org ItemAvailability token. Both come from one derivation so they cannot
    disagree (ADR-0058 §5 rule 8).
    """

    display: str | None
    schema: SchemaAvailability


def format_price(price_cents: int, currency: str) -> str:
    """Integer cents → a display string. The ONLY place cents become a decimal.

    Money is integer cents end to end (ADR-0044 §6): there is no float in the price
    path, so no floating-point representation error can turn $19.99 into $19.98. This
    minor-unit split feeds BOTH the visible price and the JSON-LD Offer.price — one
    number, one format, no client-side hydration. USD renders "$19.99"; any other
    currency renders "19.99 EUR" (v1 is USD; the generic form keeps a non-USD product
    honest rather than mislabelling it with a $).
    """
    if price_cents < 0:
        raise ValueError("price_cents must be non-negative")
    major, minor = divmod(price_cents, 100)
    amount = f"{major}.{minor:02d}"
    return f"${amount}" if currency == "USD" else f"{amount} {currency}"


def derive_availability(
    sellable_kind: str,
    *,
    inventory_units: int | None = None,
    bookable: str | None = None,
    capacity: int | None = None,
    starts_at: datetime | None = None,
    now: datetime | None = None,
) -> Availability:
    """Derive BOTH the human display and the schema.org availability from one signal.

    physical_good — from `inventory_units`: quiet (display None) while comfortable;
    "N left" at or below LOW_STOCK_THRESHOLD; "Out of stock" at 0. Never an
    "In stock" badge. schema InStock (>0) / OutOfStock (0).

    service — from `bookable`: 'offered' → quiet + InStock; 'paused' → "Unavailable"
    + OutOfStock. A service has NO capacity: a bookable-with-capacity is an `event`
    (ADR-0058 §4).

    event — from `capacity` AND `starts_at`, and it is the ONLY facet whose answer can
    change with no data change, because the second signal is THE CLOCK. A past event is
    unpurchasable however many seats remain, so the time test runs FIRST and outranks the
    seat count (AC-M2e.03) — that ordering is the one place two signals could disagree,
    and it is resolved here rather than left to each caller.

    `now` is INJECTED, never read from the wall clock, so the derivation is a pure
    function of its arguments and a test cannot pass at 6pm and fail at 8pm. Callers pass
    the request's instant; the default exists only so the two clock-free facets need not
    supply one.

    The required signal for the kind is expected present (the Pydantic contract
    guarantees it upstream); a missing signal is a programming error, so it raises
    rather than silently defaulting.

    An unknown kind RAISES rather than returning a benign default. A sellable whose
    availability cannot be derived must not quietly render as purchasable — failing
    loudly here is the honest-systems posture (PQ-5), and it is what makes the
    reserved `digital_good` kind (ADR-0058 §6) unreachable in practice as well as
    unrepresentable in the schema.
    """
    if sellable_kind == "physical_good":
        if inventory_units is None:
            raise ValueError("physical_good requires inventory_units")
        if inventory_units <= 0:
            return Availability(display="Out of stock", schema="OutOfStock")
        if inventory_units <= LOW_STOCK_THRESHOLD:
            return Availability(display=f"{inventory_units} left", schema="InStock")
        return Availability(display=None, schema="InStock")  # quiet — comfortable stock
    if sellable_kind == "service":
        if bookable is None:
            raise ValueError("service requires bookable")
        if bookable == "offered":
            return Availability(display=None, schema="InStock")
        return Availability(display="Unavailable", schema="OutOfStock")  # paused
    if sellable_kind == "event":
        if capacity is None:
            raise ValueError("event requires capacity")
        if starts_at is None:
            raise ValueError("event requires starts_at")
        if now is None:
            # Refused rather than defaulted to "right now": silently reading the wall
            # clock is how a caller ends up with a value that is correct in production
            # and untestable everywhere else. The caller owns the instant.
            raise ValueError("event availability requires the current instant")
        # THE CLOCK OUTRANKS THE SEATS. An event with seats left is still unpurchasable
        # once it has started — offering a ticket to a class already in progress is the
        # dishonest state this ordering prevents.
        if starts_at <= now:
            return Availability(display="This event has passed", schema="OutOfStock")
        if capacity <= 0:
            # SoldOut, not OutOfStock: the seats are gone for THIS occurrence and no
            # restock is coming, which is precisely the distinction schema.org draws.
            return Availability(display="Sold out", schema="SoldOut")
        if capacity <= LOW_SEATS_THRESHOLD:
            unit = "seat" if capacity == 1 else "seats"
            return Availability(display=f"{capacity} {unit} left", schema="InStock")
        return Availability(display=None, schema="InStock")  # quiet — plenty of room
    raise ValueError(f"unknown sellable_kind: {sellable_kind!r}")
