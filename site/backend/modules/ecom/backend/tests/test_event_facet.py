"""The event facet (M2e) — capacity, one calendar moment, and a time-aware derivation.

An event is "a group class at 7pm tonight": ONE occurrence, at ONE moment, that many
people attend. It is the only facet whose availability answer can change with NO data
change, because the second signal is the clock.

EVERY test here injects the instant. A test that reads the wall clock passes at 6pm and
fails at 8pm, which is worse than no test — so `now` is always explicit.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.commerce import LOW_SEATS_THRESHOLD, derive_availability
from modules.ecom.backend.models import SellableExt
from modules.ecom.backend.schemas import SellableExtIn, sellable_read_from_row

_IN = TypeAdapter(SellableExtIn)

# A fixed instant. Nothing here is relative to "now" in the wall-clock sense.
NOW = datetime(2026, 8, 15, 18, 0, tzinfo=UTC)
FUTURE = NOW + timedelta(hours=1)
PAST = NOW - timedelta(hours=1)


def _event(**over: object) -> dict[str, object]:
    return {
        "sellable_kind": "event",
        "price_cents": 2500,
        "capacity": 12,
        "starts_at": FUTURE.isoformat(),
        **over,
    }


# --- AC-M2e.01: an event is ONE moment ---------------------------------------


def test_event_validates() -> None:
    model = _IN.validate_python(_event())
    assert model.sellable_kind == "event"
    assert model.capacity == 12


def test_starts_at_is_required() -> None:
    body = _event()
    del body["starts_at"]
    with pytest.raises(ValidationError):
        _IN.validate_python(body)


def test_capacity_is_required() -> None:
    body = _event()
    del body["capacity"]
    with pytest.raises(ValidationError):
        _IN.validate_python(body)


def test_ends_at_is_optional() -> None:
    """'7pm tonight' frequently has no stated end."""
    assert _IN.validate_python(_event()).ends_at is None


def test_there_is_no_recurrence_field() -> None:
    """Recurring is explicitly not v1 (John, 2026-07-30).

    Asserted structurally so a later recurrence story must ADD a field rather than
    re-mean `starts_at` — the ADR-0058 §5 rule this facet is the first user of.
    """
    for field in ("recurrence", "rrule", "repeats", "slots"):
        with pytest.raises(ValidationError):
            _IN.validate_python(_event(**{field: "weekly"}))


def test_a_naive_datetime_is_refused_not_assumed_utc() -> None:
    """Assuming a zone silently shifts an event by hours on the one field where being
    wrong looks exactly like real data."""
    with pytest.raises(ValidationError):
        _IN.validate_python(_event(starts_at="2026-08-15T19:00:00"))


def test_an_incoherent_window_is_refused() -> None:
    with pytest.raises(ValidationError):
        _IN.validate_python(_event(ends_at=(FUTURE - timedelta(hours=2)).isoformat()))


# --- AC-M2e.04: capacity does not borrow inventory ---------------------------


def test_event_cannot_carry_inventory() -> None:
    with pytest.raises(ValidationError):
        _IN.validate_python(_event(inventory_units=5))


def test_physical_cannot_carry_capacity() -> None:
    with pytest.raises(ValidationError):
        _IN.validate_python(
            {
                "sellable_kind": "physical_good",
                "price_cents": 100,
                "inventory_units": 1,
                "capacity": 5,
            }
        )


def test_service_cannot_carry_a_start_time() -> None:
    """A bookable-with-a-time is an event, not a service."""
    with pytest.raises(ValidationError):
        _IN.validate_python(
            {
                "sellable_kind": "service",
                "price_cents": 100,
                "bookable": "offered",
                "starts_at": FUTURE.isoformat(),
            }
        )


# --- AC-M2e.02: availability is TIME-AWARE ----------------------------------


def test_future_event_with_room_is_quiet() -> None:
    av = derive_availability("event", capacity=50, starts_at=FUTURE, now=NOW)
    assert av.display is None
    assert av.schema == "InStock"


def test_future_event_low_on_seats_says_so() -> None:
    av = derive_availability("event", capacity=LOW_SEATS_THRESHOLD, starts_at=FUTURE, now=NOW)
    assert av.display == f"{LOW_SEATS_THRESHOLD} seats left"
    assert av.schema == "InStock"


def test_one_seat_is_singular() -> None:
    av = derive_availability("event", capacity=1, starts_at=FUTURE, now=NOW)
    assert av.display == "1 seat left"


def test_sold_out_future_event_is_SoldOut_not_OutOfStock() -> None:
    """schema.org distinguishes them, and the distinction is real: an out-of-stock shelf
    can be restocked, a sold-out occurrence cannot."""
    av = derive_availability("event", capacity=0, starts_at=FUTURE, now=NOW)
    assert av.display == "Sold out"
    assert av.schema == "SoldOut"


def test_a_passed_event_is_unpurchasable() -> None:
    av = derive_availability("event", capacity=50, starts_at=PAST, now=NOW)
    assert av.display == "This event has passed"
    assert av.schema == "OutOfStock"


def test_an_event_starting_exactly_now_has_started() -> None:
    """The boundary belongs to the past: selling a ticket to a class beginning this
    second is the dishonest state the rule exists to prevent."""
    av = derive_availability("event", capacity=50, starts_at=NOW, now=NOW)
    assert av.display == "This event has passed"


# --- AC-M2e.03: the clock OUTRANKS the seat count ---------------------------


def test_a_passed_event_with_seats_left_is_still_past() -> None:
    """The one place two signals could disagree; the ordering is resolved in the
    derivation rather than left to each caller."""
    av = derive_availability("event", capacity=100, starts_at=PAST, now=NOW)
    assert av.schema == "OutOfStock"
    assert "left" not in (av.display or "")


def test_a_passed_sold_out_event_reads_as_passed_not_sold_out() -> None:
    av = derive_availability("event", capacity=0, starts_at=PAST, now=NOW)
    assert av.display == "This event has passed"


# --- the derivation refuses to invent a clock -------------------------------


def test_event_availability_requires_an_injected_instant() -> None:
    """Silently reading the wall clock is how a value becomes correct in production and
    untestable everywhere else."""
    with pytest.raises(ValueError, match="current instant"):
        derive_availability("event", capacity=5, starts_at=FUTURE)


@pytest.mark.parametrize("missing", ["capacity", "starts_at"])
def test_event_missing_its_own_signal_raises(missing: str) -> None:
    kwargs: dict[str, Any] = {"capacity": 5, "starts_at": FUTURE, "now": NOW}
    del kwargs[missing]
    with pytest.raises(ValueError):
        derive_availability("event", **kwargs)


# --- the composed read ------------------------------------------------------


def _row(**over: object) -> SellableExt:
    fields: dict[str, object] = {
        "page_id": uuid.uuid4(),
        "sellable_kind": "event",
        "price_cents": 2500,
        "currency": "USD",
        "capacity": 3,
        "starts_at": FUTURE,
        "ends_at": None,
        "brand": None,
    }
    fields.update(over)
    return SellableExt(**fields)


def test_read_composes_an_event() -> None:
    read = sellable_read_from_row(_row(), now=NOW)
    assert read.sellable_kind == "event"
    assert read.price_display == "$25.00"
    assert read.availability.display == "3 seats left"
    assert read.availability.schema_org == "InStock"


def test_read_of_a_passed_event_says_so() -> None:
    read = sellable_read_from_row(_row(starts_at=PAST), now=NOW)
    assert read.availability.schema_org == "OutOfStock"


# --- HTTP round trip --------------------------------------------------------


async def _make_page(db_session: AsyncSession, *, status: str = "published") -> Page:
    page = Page(slug=f"evt-{uuid.uuid4().hex[:8]}", title="Class", status=status)
    db_session.add(page)
    await db_session.commit()
    return page


async def test_editor_creates_an_event(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    r = await editor_client.put(f"/api/modules/ecom/sellables/{page.id}", json=_event(capacity=12))
    assert r.status_code == 200
    body = r.json()
    assert body["sellable_kind"] == "event"
    assert body["capacity"] == 12
    assert body["price_display"] == "$25.00"
    # honest-empty: no other facet's fields appear
    for absent in ("inventory_units", "bookable", "sku"):
        assert absent not in body


async def test_switching_to_an_event_clears_the_physical_fields(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The facet switch, now with three facets — the conditional-column list must have
    grown with the facet or a stale `inventory_units` survives on an event."""
    page = await _make_page(db_session)
    url = f"/api/modules/ecom/sellables/{page.id}"
    await editor_client.put(
        url,
        json={
            "sellable_kind": "physical_good",
            "price_cents": 100,
            "inventory_units": 9,
            "sku": "X",
        },
    )
    assert (await editor_client.put(url, json=_event())).status_code == 200

    row = await db_session.get(SellableExt, page.id)
    await db_session.refresh(row)
    assert row.sellable_kind == "event"
    assert row.capacity == 12
    assert row.inventory_units is None
    assert row.sku is None


async def test_switching_away_from_an_event_clears_its_fields(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    url = f"/api/modules/ecom/sellables/{page.id}"
    await editor_client.put(url, json=_event())
    await editor_client.put(
        url,
        json={"sellable_kind": "service", "price_cents": 100, "bookable": "offered"},
    )
    row = await db_session.get(SellableExt, page.id)
    await db_session.refresh(row)
    assert row.capacity is None
    assert row.starts_at is None
    assert row.ends_at is None
