"""The discriminated union IS the facet invariant (ADR-0058 §3) — AC-M2b.02/.03/.09.

Pure schema tests: no DB, no client. The union is where PQ-5's honest-empty rule
becomes structural, so these assert it in BOTH directions for BOTH live facets —
a facet carrying another facet's field, and a facet missing its own required one.
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from modules.ecom.backend.schemas import PhysicalGoodIn, SellableExtIn, ServiceIn

_IN: TypeAdapter[ServiceIn | PhysicalGoodIn] = TypeAdapter(SellableExtIn)


def _service(**over: object) -> dict[str, object]:
    return {"sellable_kind": "service", "price_cents": 5000, "bookable": "offered", **over}


def _physical(**over: object) -> dict[str, object]:
    return {
        "sellable_kind": "physical_good",
        "price_cents": 1999,
        "inventory_units": 3,
        **over,
    }


# --- the happy paths, so the refusals below mean something ---------------------


def test_service_validates() -> None:
    model = _IN.validate_python(_service())
    assert model.sellable_kind == "service"
    assert model.currency == "USD"  # the default, not a required field


def test_physical_good_validates() -> None:
    model = _IN.validate_python(_physical(sku="RSB-01"))
    # isinstance, not just a kind check: the union must resolve to the physical ARM,
    # which is what gives the facet's own fields — a `sellable_kind` string equality
    # would pass even if the discriminator had picked the wrong model.
    assert isinstance(model, PhysicalGoodIn)
    assert model.sku == "RSB-01"


def test_per_item_shipping_is_gone_not_ignored() -> None:
    """ecom08 — shipping is per order (ADR-0091); a per-sellable amount is a 422, so a
    stale client cannot believe it set a shipping price that nothing reads."""
    with pytest.raises(ValidationError):
        _IN.validate_python(_physical(shipping_flat_cents=500))


# --- AC-M2b.02: a facet cannot carry another facet's fields --------------------


@pytest.mark.parametrize(
    "field,value",
    [
        ("inventory_units", 3),
        ("sku", "RSB-01"),
        ("gtin", "012345678905"),
    ],
)
def test_service_rejects_physical_fields(field: str, value: object) -> None:
    with pytest.raises(ValidationError) as exc:
        _IN.validate_python(_service(**{field: value}))
    # extra="forbid" — the field is MEANINGLESS for a service, so it must be an
    # error, never a silently-ignored extra. Silent ignore is how a service ends up
    # displaying stock it does not have.
    assert "extra" in str(exc.value).lower()


def test_physical_rejects_service_field() -> None:
    with pytest.raises(ValidationError) as exc:
        _IN.validate_python(_physical(bookable="offered"))
    assert "extra" in str(exc.value).lower()


# --- AC-M2b.03: a facet cannot omit its own required field ---------------------


def test_physical_without_inventory_is_invalid() -> None:
    body = _physical()
    del body["inventory_units"]
    with pytest.raises(ValidationError):
        _IN.validate_python(body)


def test_service_without_bookable_is_invalid() -> None:
    body = _service()
    del body["bookable"]
    with pytest.raises(ValidationError):
        _IN.validate_python(body)


def test_price_is_required_on_both_facets() -> None:
    for body in (_service(), _physical()):
        del body["price_cents"]
        with pytest.raises(ValidationError):
            _IN.validate_python(body)


# --- AC-M2b.04: money is non-negative integer cents ----------------------------


@pytest.mark.parametrize("field", ["price_cents"])
def test_money_cannot_be_negative(field: str) -> None:
    with pytest.raises(ValidationError):
        _IN.validate_python(_physical(**{field: -1}))


def test_inventory_cannot_be_negative() -> None:
    with pytest.raises(ValidationError):
        _IN.validate_python(_physical(inventory_units=-1))


# --- AC-M2b.09: a reserved kind stays reserved --------------------------------


@pytest.mark.parametrize("kind", ["digital_good", "widget"])
def test_unbuilt_and_reserved_kinds_are_refused(kind: str) -> None:
    """`digital_good` is reserved-and-named but NOT built (ADR-0058 §6).

    A hard refusal rather than a silent accept: admitting a kind before its fields exist
    creates a row no surface can render. `event` was here until M2e built it — see
    test_event_facet.py, which now asserts the opposite for that kind.
    """
    with pytest.raises(ValidationError):
        _IN.validate_python({"sellable_kind": kind, "price_cents": 100})


def test_bookable_domain_is_closed() -> None:
    with pytest.raises(ValidationError):
        _IN.validate_python(_service(bookable="maybe"))
