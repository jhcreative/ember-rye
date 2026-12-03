"""DB-backed read tests for GET /api/modules/ecom/sellables/{page_id} (M2b).

Vendored-instance context (needs core fixtures + the created `sellable_ext` table).
Covers AC-M2b.05 (availability derived once), AC-M2b.06 (CASCADE), AC-M2b.08 (the
draft-disclosure boundary — Orly's gate).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import SellableExt


async def _make_page(db_session: AsyncSession, *, status: str = "published") -> Page:
    page = Page(slug=f"sell-{uuid.uuid4().hex[:8]}", title="Sellable", status=status)
    db_session.add(page)
    await db_session.flush()
    return page


async def _attach(db_session: AsyncSession, page: Page, **fields: object) -> None:
    db_session.add(SellableExt(page_id=page.id, **fields))
    await db_session.commit()


# --- the composed read, per facet --------------------------------------------


async def test_read_physical_good(anon_client: AsyncClient, db_session: AsyncSession) -> None:
    page = await _make_page(db_session)
    await _attach(
        db_session,
        page,
        sellable_kind="physical_good",
        price_cents=1999,
        currency="USD",
        inventory_units=3,
        sku="RSB-01",
    )
    r = await anon_client.get(f"/api/modules/ecom/sellables/{page.id}")
    assert r.status_code == 200
    body = r.json()
    assert body["sellable_kind"] == "physical_good"
    assert body["price_cents"] == 1999
    assert body["price_display"] == "$19.99"  # price parity: ONE formatted number
    assert body["availability"] == {"display": "3 left", "schema_org": "InStock"}
    # honest-empty (PQ-5): the service-only field is simply not in a physical response
    assert "bookable" not in body


async def test_read_service(anon_client: AsyncClient, db_session: AsyncSession) -> None:
    page = await _make_page(db_session)
    await _attach(db_session, page, sellable_kind="service", price_cents=5000, bookable="offered")
    r = await anon_client.get(f"/api/modules/ecom/sellables/{page.id}")
    assert r.status_code == 200
    body = r.json()
    assert body["sellable_kind"] == "service"
    assert body["price_display"] == "$50.00"
    # quiet when healthy — no "In stock" badge
    assert body["availability"] == {"display": None, "schema_org": "InStock"}
    # honest-empty: no physical-only field appears on a service
    for physical in ("inventory_units", "sku", "gtin"):
        assert physical not in body


async def test_paused_service_says_so_in_both_places(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M2b.05 — the visible cue and the schema.org token come from ONE derivation."""
    page = await _make_page(db_session)
    await _attach(db_session, page, sellable_kind="service", price_cents=5000, bookable="paused")
    body = (await anon_client.get(f"/api/modules/ecom/sellables/{page.id}")).json()
    assert body["availability"] == {"display": "Unavailable", "schema_org": "OutOfStock"}


async def test_out_of_stock_is_honest(anon_client: AsyncClient, db_session: AsyncSession) -> None:
    page = await _make_page(db_session)
    await _attach(
        db_session, page, sellable_kind="physical_good", price_cents=1000, inventory_units=0
    )
    body = (await anon_client.get(f"/api/modules/ecom/sellables/{page.id}")).json()
    assert body["availability"] == {"display": "Out of stock", "schema_org": "OutOfStock"}


# --- AC-M2b.08: the draft-disclosure boundary (Orly's gate) -------------------


async def test_draft_sellable_is_hidden_from_the_public(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A draft price is a DISCLOSURE, not a cosmetic bug."""
    page = await _make_page(db_session, status="draft")
    await _attach(
        db_session, page, sellable_kind="physical_good", price_cents=1999, inventory_units=1
    )
    assert (await anon_client.get(f"/api/modules/ecom/sellables/{page.id}")).status_code == 404


async def test_anonymous_preview_flag_does_not_reveal_a_draft(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The COOKIE is the credential; `?preview=1` is a flag any visitor can type.

    Without this, the whole draft catalogue is one query string away from public.
    """
    page = await _make_page(db_session, status="draft")
    await _attach(
        db_session, page, sellable_kind="physical_good", price_cents=1999, inventory_units=1
    )
    r = await anon_client.get(f"/api/modules/ecom/sellables/{page.id}?preview=1")
    assert r.status_code == 404


async def test_authenticated_without_preview_flag_still_404s(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Cookie-presence ALONE must not reveal a draft (core's D-03 leak).

    The public SSR render path forwards the visitor's cookie, so gating on the cookie
    alone would serve draft commerce data to any merely-authenticated browser.
    """
    page = await _make_page(db_session, status="draft")
    await _attach(db_session, page, sellable_kind="service", price_cents=5000, bookable="offered")
    assert (await editor_client.get(f"/api/modules/ecom/sellables/{page.id}")).status_code == 404


async def test_editor_with_preview_flag_reads_the_draft(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Both halves present → the draft is readable. This is the half E7 shipped
    broken and had to retrofit (ECOM-E1a): an editor must read back what it wrote."""
    page = await _make_page(db_session, status="draft")
    await _attach(db_session, page, sellable_kind="service", price_cents=5000, bookable="offered")
    r = await editor_client.get(f"/api/modules/ecom/sellables/{page.id}?preview=1")
    assert r.status_code == 200
    assert r.json()["price_display"] == "$50.00"


# --- not-a-sellable is a 404, never a 200 with an empty body -----------------


async def test_page_without_a_sellable_row_is_404(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    await db_session.commit()
    assert (await anon_client.get(f"/api/modules/ecom/sellables/{page.id}")).status_code == 404


async def test_preview_widens_lifecycle_gate_not_is_a_sellable_gate(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session, status="draft")
    await db_session.commit()
    assert (
        await editor_client.get(f"/api/modules/ecom/sellables/{page.id}?preview=1")
    ).status_code == 404


async def test_unknown_page_id_is_404(anon_client: AsyncClient) -> None:
    r = await anon_client.get(f"/api/modules/ecom/sellables/{uuid.uuid4()}")
    assert r.status_code == 404


# --- AC-M2b.06: the extension cannot outlive its page ------------------------


async def test_deleting_the_page_cascades_to_the_extension(
    db_session: AsyncSession,
) -> None:
    """AC-M2b.06 — the extension cannot outlive its page.

    ON DELETE CASCADE is a POSTGRES-RUNTIME guarantee. The SQLite unit path does not
    enforce FKs (no `PRAGMA foreign_keys=ON`), so it CANNOT honestly assert the
    cascade — a green here on SQLite would be a green that proves nothing. The
    DECLARATION is verified statically in test_migration.py; this runtime check runs
    for real in the Docker/Postgres truth-pass (PP-14). Skip rather than assert
    something the dialect does not enforce (PQ-5 — no dishonest green).
    """
    if db_session.get_bind().dialect.name == "sqlite":
        pytest.skip("ON DELETE CASCADE runtime is verified on Postgres, not SQLite")
    page = await _make_page(db_session)
    await _attach(
        db_session, page, sellable_kind="physical_good", price_cents=100, inventory_units=1
    )
    page_id = page.id
    await db_session.delete(page)
    await db_session.commit()
    rows = (
        (await db_session.execute(select(SellableExt).where(SellableExt.page_id == page_id)))
        .scalars()
        .all()
    )
    assert rows == []


async def test_public_read_of_a_stored_event(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The event facet, READ BACK — the case no test covered until M3b needed it.

    M2e's tests all assert the PUT's own response, where `starts_at` is still the aware
    value the caller supplied. Nothing ever stored an event and then read it again, so a
    store that returns the instant NAIVE (SQLite, the unit path) went unnoticed until
    checkout became the first re-reader and the availability comparison raised TypeError.

    This is the gap, closed where it belongs: write it as an author does, then read it as
    a visitor does.
    """
    page = await _make_page(db_session)
    # The PUT below runs in the app's own session. On SQLite it shared this test's connection and
    # saw the flushed page; on Postgres an uncommitted page is correctly a 404 (BACKLOG-0260).
    await db_session.commit()
    starts_at = (datetime.now(UTC) + timedelta(days=14)).isoformat()
    put = await editor_client.put(
        f"/api/modules/ecom/sellables/{page.id}",
        json={
            "sellable_kind": "event",
            "brand": None,
            "price_cents": 3500,
            "currency": "USD",
            "capacity": 50,
            "starts_at": starts_at,
        },
    )
    assert put.status_code == 200, put.text

    read = await anon_client.get(f"/api/modules/ecom/sellables/{page.id}")
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["sellable_kind"] == "event"
    assert body["price_display"] == "$35.00"
    # A future event with seats is purchasable, and the availability derivation did not
    # raise on the way here — which is the whole point of the test.
    assert body["availability"]["schema_org"] == "InStock"
