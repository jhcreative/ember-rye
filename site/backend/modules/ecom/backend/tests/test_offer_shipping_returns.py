"""BACKLOG-0220 — what a product's Offer may say about shipping and returns.

The merchant states where the shop ships and its return policy on the Shipping panel; the
public storefront read hands those, plus the band a ONE-item order pays, to the product
page's JSON-LD builder. Unset means the Offer says nothing on that subject (PQ-5). These
tests pin the write rules (presence-applied, a window travels with its category), the public
read, and the export.
"""

from __future__ import annotations

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend.portability import export_module

SHIPPING = "/api/modules/ecom/shipping"
STOREFRONT = "/api/modules/ecom/storefront"

# Rockstar's shape: $10 for 1–2 items, $15 for 3+.
_TIERS = [
    {"min_items": 1, "max_items": 2, "cents": 1000},
    {"min_items": 3, "max_items": None, "cents": 1500},
]
_POLICY = {
    "ships_to_country": "US",
    "return_policy_category": "finite",
    "return_days": 30,
    "returns_path": "/shipping-returns",
}


async def test_unset_means_the_storefront_states_nothing(anon_client: AsyncClient) -> None:
    body = (await anon_client.get(STOREFRONT)).json()
    assert body["ships_to_country"] is None
    assert body["return_policy_category"] is None
    assert body["return_days"] is None
    assert body["returns_path"] is None


async def test_the_storefront_carries_the_one_item_band_and_the_policy(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    r = await editor_client.put(
        SHIPPING, json={"tiers": _TIERS, "free_over_cents": 15_000, **_POLICY}
    )
    assert r.status_code == 200, r.text
    assert {k: r.json()[k] for k in _POLICY} == _POLICY
    body = (await anon_client.get(STOREFRONT)).json()
    # The band a one-item order pays — the band starting at 1, never the 3+ band.
    assert body["one_item_shipping_cents"] == 1000
    assert body["free_over_cents"] == 15_000
    # BACKLOG-0220b — the whole rate card, as checkout charges it, in band order.
    assert body["shipping_bands"] == [
        {"min_items": 1, "max_items": 2, "cents": 1000},
        {"min_items": 3, "max_items": None, "cents": 1500},
    ]
    assert {k: body[k] for k in _POLICY} == _POLICY
    data = await export_module(db_session)
    cfg = data["config"][0]
    assert {k: cfg[k] for k in _POLICY} == _POLICY


async def test_a_bands_only_put_leaves_the_policy_alone(editor_client: AsyncClient) -> None:
    await editor_client.put(SHIPPING, json={"tiers": _TIERS, **_POLICY})
    # An older client that sends only the bands and the line must not wipe the statement.
    r = await editor_client.put(SHIPPING, json={"tiers": _TIERS, "free_over_cents": None})
    assert r.status_code == 200, r.text
    assert {k: r.json()[k] for k in _POLICY} == _POLICY
    # Explicit null clears; the window goes with its category.
    r = await editor_client.put(
        SHIPPING,
        json={"tiers": _TIERS, "ships_to_country": None, "return_policy_category": None},
    )
    assert r.json()["ships_to_country"] is None
    assert r.json()["return_policy_category"] is None
    assert r.json()["return_days"] is None
    assert r.json()["returns_path"] == "/shipping-returns"


async def test_the_window_and_its_category_must_agree(editor_client: AsyncClient) -> None:
    finite_no_days = await editor_client.put(
        SHIPPING, json={"tiers": _TIERS, "return_policy_category": "finite"}
    )
    assert finite_no_days.status_code == 422
    days_on_unlimited = await editor_client.put(
        SHIPPING,
        json={"tiers": _TIERS, "return_policy_category": "unlimited", "return_days": 30},
    )
    assert days_on_unlimited.status_code == 422
    ok = await editor_client.put(
        SHIPPING, json={"tiers": _TIERS, "return_policy_category": "not_permitted"}
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["return_days"] is None


async def test_the_edge_refuses_what_a_page_could_not_state(editor_client: AsyncClient) -> None:
    for bad in (
        {"ships_to_country": "usa"},  # alpha-2, upper case
        {"ships_to_country": "U"},
        {"returns_path": "https://elsewhere.example/returns"},  # a site path, not a URL
        {"returns_path": "shipping-returns"},
        {"return_policy_category": "finite", "return_days": 0},
        {"return_policy_category": "sometimes"},
    ):
        r = await editor_client.put(SHIPPING, json={"tiers": _TIERS, **bad})
        assert r.status_code == 422, bad


async def test_anonymous_cannot_write_the_policy(anon_client: AsyncClient) -> None:
    r = await anon_client.put(SHIPPING, json={"tiers": _TIERS, **_POLICY})
    assert r.status_code == 401
