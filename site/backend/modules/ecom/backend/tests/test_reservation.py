"""No oversell — the last unit and the last seat (ECOM-FRESH-M3c, ADR-0055).

Vendored-instance context. Jen gates this file, and the gate has two halves:

  1. The ARITHMETIC runs everywhere — intra-cart duplicates, live holds, expiry, the
     per-variant identity. SQLite proves all of it and it is worth proving cheaply.
  2. The CONCURRENCY runs on Postgres only, and **skips visibly** anywhere else. SQLite has
     no advisory locks, so a green in-tree run proves nothing about two buyers arriving at
     once — and a test that passes without exercising its mechanism is worse than no test,
     because it is quoted as evidence. AC-M3c.03 exists for exactly this.

Run the Postgres half against a SCRATCH database, never an instance anyone might open:

    TAILOR_TEST_DATABASE_URL=postgresql+asyncpg://<user>:<pw>@localhost:<port>/<slug>_scratch \\
      .venv/bin/pytest modules/ecom/backend/tests/test_reservation.py -q

See docs/testing/2026-07-31-m3-commerce-test-strategy.md §3.
"""

from __future__ import annotations

import asyncio
import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import EcomTransaction, EcomTransactionLine, SellableExt
from modules.ecom.backend.reservation import Countable, aggregate
from modules.email.backend.models import EmailConfig

CHECKOUT = "/api/modules/ecom/checkout"

# The concurrency cases need real Postgres. The marker is the injected URL, which is also
# what the strategy doc tells you to set — one signal, no second way to be wrong.
POSTGRES = os.environ.get("TAILOR_TEST_DATABASE_URL", "").startswith("postgresql")
postgres_only = pytest.mark.skipif(
    not POSTGRES,
    reason=(
        "advisory locks are a POSTGRES guarantee; SQLite cannot exercise them and a green "
        "here would prove nothing (AC-M3c.03)"
    ),
)

SHIPPING = {
    "name": "John Hiemstra",
    "line1": "84 Bellows Street",
    "city": "Northampton",
    "postal_code": "01060",
    "country": "US",
}


async def _configure_list(db_session: AsyncSession) -> None:
    existing = (
        await db_session.execute(select(EmailConfig).where(EmailConfig.tenant_id == "default"))
    ).scalar_one_or_none()
    if existing is None:
        db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
        await db_session.commit()


async def _last_one(db_session: AsyncSession, *, kind: str = "physical_good") -> Page:
    """A sellable with exactly ONE left — a unit or a seat, the same problem either way."""
    page = Page(slug=f"last-{uuid.uuid4().hex[:8]}", title="The Last One", status="published")
    db_session.add(page)
    await db_session.flush()
    fields: dict[str, object] = (
        {"inventory_units": 1}
        if kind == "physical_good"
        else {"capacity": 1, "starts_at": datetime.now(UTC) + timedelta(days=7)}
    )
    db_session.add(
        SellableExt(page_id=page.id, sellable_kind=kind, price_cents=2500, currency="USD", **fields)
    )
    await db_session.commit()
    return page


def _body(page: Page, *, quantity: int = 1, physical: bool = True) -> dict[str, object]:
    body: dict[str, object] = {
        "email": "buyer@example.com",
        "lines": [{"page_id": str(page.id), "quantity": quantity}],
    }
    if physical:
        body["shipping"] = SHIPPING
    return body


# --- the arithmetic, everywhere ------------------------------------------------


def test_two_lines_for_one_row_are_one_claim() -> None:
    """AC-M3c.04 — the intra-cart duplicate edge, and it needs no concurrency to bite.

    A cart holding 1 + 1 of a last-one item passes two independent checks and oversells
    itself. Merging first is the whole fix.
    """
    page_id = uuid.uuid4()
    merged = aggregate(
        [
            Countable(page_id, (), 1, 1, "The Last One"),
            Countable(page_id, (), 1, 1, "The Last One"),
        ]
    )
    assert len(merged) == 1
    assert merged[0].quantity == 2


def test_different_variants_of_one_sellable_stay_separate() -> None:
    """Small and Large are different rows and different counts — merging them would refuse
    a sale the shop can honour."""
    page_id = uuid.uuid4()
    merged = aggregate(
        [
            Countable(page_id, ("Small",), 1, 1, "Tee"),
            Countable(page_id, ("Large",), 1, 4, "Tee"),
        ]
    )
    assert len(merged) == 2


def test_claims_come_back_in_a_deterministic_order() -> None:
    """Locks are taken in key order so two carts holding the same two sellables in opposite
    orders cannot deadlock. A deadlock in checkout is a 500 for a buyer with their card out."""
    a, b = uuid.UUID(int=1), uuid.UUID(int=2)
    forward = aggregate([Countable(a, (), 1, 5, "A"), Countable(b, (), 1, 5, "B")])
    backward = aggregate([Countable(b, (), 1, 5, "B"), Countable(a, (), 1, 5, "A")])
    assert [c.key for c in forward] == [c.key for c in backward]


async def test_a_cart_of_two_of_the_last_one_is_refused(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3c.04 end to end, and AC-M3c.06: the refusal names the thing and is a 409."""
    await _configure_list(db_session)
    page = await _last_one(db_session)

    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {"page_id": str(page.id), "quantity": 1},
                {"page_id": str(page.id), "quantity": 1},
            ],
            "shipping": SHIPPING,
        },
    )
    assert res.status_code == 409
    body = res.json()["error"]
    assert body["code"] == "SELLABLE_JUST_TAKEN"
    assert "The Last One" in body["message"]
    # Legible, not a stack trace and not a silent quantity change.
    assert "while you were checking out" in body["message"]


async def test_a_live_hold_blocks_the_next_buyer(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The pending row IS the hold: no reservation table, no decrement to undo."""
    await _configure_list(db_session)
    page = await _last_one(db_session)

    first = await anon_client.post(CHECKOUT, json=_body(page))
    assert first.status_code == 201, first.text

    second = await anon_client.post(CHECKOUT, json=_body(page))
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "SELLABLE_JUST_TAKEN"

    # The stock column is untouched — availability is DERIVED (what the row has, minus what
    # live holds claim), which is why an abandoned checkout needs nothing undone.
    row = await db_session.get(SellableExt, page.id)
    assert row is not None
    assert row.inventory_units == 1


async def test_an_expired_hold_releases_what_it_held(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3c.05 — the release mechanism is EXPIRY, stated rather than assumed, and it is a
    WHERE clause rather than a sweeper that has to be running."""
    await _configure_list(db_session)
    page = await _last_one(db_session)

    first = await anon_client.post(CHECKOUT, json=_body(page))
    assert first.status_code == 201

    # The buyer wandered off. Age their hold past its window.
    #
    # Scoped to THIS page's line, not `select(EcomTransaction)` — the function-scoped engine
    # gives every test a fresh in-memory SQLite, but against a real Postgres scratch database
    # rows accumulate across the run, and a global query then finds another test's row. That
    # is the trap the strategy doc names (§3), and it caught this file on its first Postgres
    # run.
    held_id = (
        (
            await db_session.execute(
                select(EcomTransactionLine.transaction_id).where(
                    EcomTransactionLine.page_id == page.id
                )
            )
        )
        .scalars()
        .one()
    )
    held = await db_session.get(EcomTransaction, held_id)
    assert held is not None
    held.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    await db_session.commit()

    second = await anon_client.post(CHECKOUT, json=_body(page))
    assert second.status_code == 201, second.text


async def test_a_hold_on_small_does_not_block_large(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3c.08 — the lock points at the row that is BOUGHT. Two buyers of different sizes
    must never contend, and the last Small and the last Large never share a number."""
    await _configure_list(db_session)
    page = Page(slug=f"tee-{uuid.uuid4().hex[:8]}", title="Tee", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=2800,
            currency="USD",
            inventory_units=99,
        )
    )
    await db_session.commit()
    authored = await editor_client.put(
        f"/api/modules/ecom/sellables/{page.id}/variants",
        json={
            "variants": [
                {"option_1_key": "Size", "option_1_value": "Small", "count_available": 1},
                {"option_1_key": "Size", "option_1_value": "Large", "count_available": 1},
            ]
        },
    )
    assert authored.status_code == 200, authored.text

    def line(value: str) -> dict[str, object]:
        return {
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(page.id),
                    "quantity": 1,
                    "variant": [{"key": "Size", "value": value}],
                }
            ],
            "shipping": SHIPPING,
        }

    assert (await anon_client.post(CHECKOUT, json=line("Small"))).status_code == 201
    # Large is untouched by Small's hold...
    assert (await anon_client.post(CHECKOUT, json=line("Large"))).status_code == 201
    # ...and Small's own last one is genuinely gone.
    assert (await anon_client.post(CHECKOUT, json=line("Small"))).status_code == 409


async def test_a_service_is_never_reserved(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A service has no countable resource at all — it is the null facet, and inventing a
    number for it would be a fabrication. Two bookings must both succeed."""
    await _configure_list(db_session)
    page = Page(slug=f"svc-{uuid.uuid4().hex[:8]}", title="Planning", status="published")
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

    for _ in range(2):
        res = await anon_client.post(CHECKOUT, json=_body(page, physical=False))
        assert res.status_code == 201, res.text


# --- the concurrency, Postgres only -------------------------------------------


async def _race(client: AsyncClient, body: dict[str, object], attempts: int) -> list[int]:
    """Fire N checkouts at once and return their statuses.

    `asyncio.gather` on one client is genuine concurrency here: each request gets its own
    session and its own database transaction (the conftest override mirrors production), so
    they contend in Postgres exactly as two browsers would.
    """
    results = await asyncio.gather(
        *(client.post(CHECKOUT, json=body) for _ in range(attempts)),
        return_exceptions=True,
    )
    statuses: list[int] = []
    for r in results:
        if isinstance(r, BaseException):
            raise r
        statuses.append(r.status_code)
    return statuses


@postgres_only
async def test_the_last_unit_cannot_be_sold_twice(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3c.01 — N concurrent checkouts for a one-unit good: exactly one 201."""
    await _configure_list(db_session)
    page = await _last_one(db_session, kind="physical_good")

    statuses = await _race(anon_client, _body(page), attempts=5)

    assert statuses.count(201) == 1, f"expected exactly one sale, got {statuses}"
    # The rest are REFUSED, distinguishably — not 500s, not silent successes.
    assert statuses.count(409) == 4, f"expected four honest refusals, got {statuses}"

    # Scoped to this page for the same reason as above: the scratch database is shared
    # across the run, and "how many were sold" is a question about THIS sellable.
    lines = (
        (
            await db_session.execute(
                select(EcomTransactionLine).where(EcomTransactionLine.page_id == page.id)
            )
        )
        .scalars()
        .all()
    )
    assert sum(line.quantity for line in lines) == 1


@postgres_only
async def test_the_last_seat_cannot_be_sold_twice(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3c.02 — the same test for a capacity-1 event, through the same mechanism.

    Not a second implementation: units and seats are one problem wearing different nouns,
    and if this ever needs its own code path AC-M3c.07 has been broken.
    """
    await _configure_list(db_session)
    page = await _last_one(db_session, kind="event")

    statuses = await _race(anon_client, _body(page, physical=False), attempts=5)

    assert statuses.count(201) == 1, f"expected exactly one sale, got {statuses}"
    assert statuses.count(409) == 4, f"expected four honest refusals, got {statuses}"
