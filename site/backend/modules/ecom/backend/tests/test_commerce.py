"""The salvaged pure derivations — AC-M2b.04/.05 (ADR-0058 §4/§5 rule 8).

`commerce.py` came over from E7 verbatim but for the `product_kind` → `sellable_kind`
rename, so these tests are the proof the salvage behaves as reviewed. They are pure:
no DB, no client, no fixtures.

The load-bearing property is that display and schema.org availability are returned
TOGETHER from ONE call — a caller cannot derive one without the other, so they cannot
disagree.
"""

from __future__ import annotations

import pytest

from modules.ecom.backend.commerce import (
    LOW_STOCK_THRESHOLD,
    derive_availability,
    format_price,
)

# --- format_price: the only place cents become a decimal ----------------------


@pytest.mark.parametrize(
    "cents,currency,expected",
    [
        (1999, "USD", "$19.99"),
        (0, "USD", "$0.00"),
        (5, "USD", "$0.05"),  # the minor-unit pad — not "$0.5"
        (100000, "USD", "$1000.00"),
        (1999, "EUR", "19.99 EUR"),  # non-USD is labelled, never mislabelled with $
    ],
)
def test_format_price(cents: int, currency: str, expected: str) -> None:
    assert format_price(cents, currency) == expected


def test_format_price_refuses_negative() -> None:
    with pytest.raises(ValueError):
        format_price(-1, "USD")


def test_no_float_rounding_can_occur() -> None:
    """$19.99 must never become $19.98 — the reason money is integer cents.

    Exhaustive over every minor unit, because a representation error is exactly the
    kind of bug that shows up on one price in a catalogue of hundreds.
    """
    for minor in range(100):
        assert format_price(1900 + minor, "USD") == f"$19.{minor:02d}"


# --- derive_availability, physical_good: quiet when healthy -------------------


def test_physical_is_quiet_above_the_threshold() -> None:
    av = derive_availability("physical_good", inventory_units=LOW_STOCK_THRESHOLD + 1)
    # No "In stock" badge in ANY state — a scarcity cue is signal, a health badge is
    # noise (PQ-2). `display is None` is what "quiet" means.
    assert av.display is None
    assert av.schema == "InStock"


def test_physical_shows_a_scarcity_cue_at_the_threshold() -> None:
    av = derive_availability("physical_good", inventory_units=LOW_STOCK_THRESHOLD)
    assert av.display == f"{LOW_STOCK_THRESHOLD} left"
    assert av.schema == "InStock"


def test_physical_out_of_stock_agrees_with_itself() -> None:
    av = derive_availability("physical_good", inventory_units=0)
    assert av.display == "Out of stock"
    assert av.schema == "OutOfStock"  # the pair cannot disagree — one derivation


def test_physical_without_inventory_raises_rather_than_defaulting() -> None:
    """A missing signal is a programming error, not a benign default.

    A sellable whose availability cannot be derived must not quietly render as
    purchasable (PQ-5).
    """
    with pytest.raises(ValueError):
        derive_availability("physical_good")


# --- derive_availability, service: the NULL facet ----------------------------


def test_offered_service_is_quiet() -> None:
    av = derive_availability("service", bookable="offered")
    assert av.display is None
    assert av.schema == "InStock"


def test_paused_service_is_unavailable() -> None:
    av = derive_availability("service", bookable="paused")
    assert av.display == "Unavailable"
    assert av.schema == "OutOfStock"


def test_service_without_bookable_raises() -> None:
    with pytest.raises(ValueError):
        derive_availability("service")


# --- an unknown kind fails loudly (ADR-0058 §6) ------------------------------


@pytest.mark.parametrize("kind", ["digital_good", "widget", ""])
def test_unknown_kind_raises(kind: str) -> None:
    # `event` was in this list until M2e built it — the facet becoming real is exactly
    # what should break a "this kind does not exist" test. `digital_good` stays here:
    # it is reserved-and-named, not built (ADR-0058 §6).
    with pytest.raises(ValueError, match="unknown sellable_kind"):
        derive_availability(kind, inventory_units=1, bookable="offered")
