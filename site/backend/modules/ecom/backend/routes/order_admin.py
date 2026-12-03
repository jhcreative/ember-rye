"""Orders (ecom09, story M8).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, tzinfo
from typing import Any

from fastapi import APIRouter, Depends, Request, status

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.errors import AppError
from core.request_context import client_ip, request_id_of

from .. import order_filters, orders
from ..models import (
    EcomTransaction,
    EcomTransactionLine,
)
from ..order_schemas import (
    OrderFilters,
    OrderNoteIn,
    OrderPage,
    OrderRead,
    order_filter_params,
)
from ._common import _404_DOC, _EDITOR_DEP, _SESSION_DEP, _TENANT
from .payment import _send_receipt_for

router = APIRouter()

_FILTERS_DEP = Depends(order_filter_params)

# ── Orders (ecom09, story M8) ────────────────────────────────────────────────────────────


async def _order_row(session: AsyncSession, order_id: uuid.UUID) -> EcomTransaction:
    row = (
        await session.execute(
            select(EcomTransaction).where(
                EcomTransaction.id == order_id,
                EcomTransaction.tenant_id == _TENANT,
                EcomTransaction.state.in_(orders.ORDER_STATES),
            )
        )
    ).scalar_one_or_none()
    if row is None:
        # A pending, expired or failed checkout is not an order; it 404s here like anything
        # else that is not one, rather than appearing in a list a merchant might ship from.
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return row


async def _order_read(session: AsyncSession, row: EcomTransaction) -> OrderRead:
    """One order, read back whole, its receipt notice dated in the shop's day."""
    zone = await order_filters.shop_zone(session, None)
    lines = await order_filters.order_lines(session, [row])
    return _as_read(row, lines.get(row.id, []), zone)


def _as_read(row: EcomTransaction, lines: list[EcomTransactionLine], zone: tzinfo) -> OrderRead:
    return OrderRead.model_validate(orders.as_record(row, lines, zone))


@router.get("/orders", response_model=OrderPage)
async def list_orders(
    filters: OrderFilters = _FILTERS_DEP,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> OrderPage:
    """One page of a view of the settled orders (BACKLOG-0323): `state`, `q` (number prefix,
    buyer email, ship-to name, city, ZIP), `placed_from` / `placed_to` in the shop's day.
    To ship (`paid`) is oldest first; every other view newest first.

    Only SETTLED states appear. A `pending_payment` row is a hold, not an order, and listing
    it here is how a merchant ships something nobody paid for.
    """
    order_filters.check(filters)
    zone = await order_filters.shop_zone(session, filters.tz)
    rows, total = await order_filters.select_orders(session, filters, zone, paged=True)
    lines = await order_filters.order_lines(session, rows)
    return OrderPage(
        items=[_as_read(r, lines.get(r.id, []), zone) for r in rows],
        total=total,
        page=filters.page,
        page_size=filters.page_size,
        shop_timezone=zone.key,
        ships_to_country=await order_filters.ships_to_country(session),
    )


@router.get("/orders/{order_id}", response_model=OrderRead, responses={404: _404_DOC})
async def read_order(
    order_id: uuid.UUID,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> OrderRead:
    return await _order_read(session, await _order_row(session, order_id))


async def _transition_order(
    session: AsyncSession,
    request: Request,
    claims: dict[str, Any],
    order_id: uuid.UUID,
    to_state: str,
    note: str | None,
) -> OrderRead:
    """One path for both post-payment moves: check, write, audit, return."""
    row = await _order_row(session, order_id)
    now = datetime.now(UTC)
    try:
        from_state = orders.transition(row, to_state, now=now, note=note)
    except orders.IllegalTransition as exc:
        raise AppError(
            "ORDER_STATE_CONFLICT",
            status=status.HTTP_409_CONFLICT,
            message=f"This order is {exc.from_state} and cannot become {exc.to_state}.",
        ) from exc
    await session.commit()
    # Audited like a payment (SEC-05): who moved the order, from what, to what. The actor is
    # the session subject — a merchant's action, not an anonymous checkout.
    await record_event(
        session,
        action=f"order.{to_state}",
        actor=str(claims.get("sub") or "unknown"),
        actor_ip=client_ip(request) or None,
        target_type="transaction",
        target_id=str(row.id),
        request_id=request_id_of(request),
        detail={"state_from": from_state, "state_to": to_state, "note": note},
        commit=True,
    )
    # Expired by the commits above; the read model touches every column.
    await session.refresh(row)
    return await _order_read(session, row)


@router.post("/orders/{order_id}/fulfil", response_model=OrderRead, responses={404: _404_DOC})
async def fulfil_order(
    order_id: uuid.UUID,
    payload: OrderNoteIn,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> OrderRead:
    """paid → fulfilled, with an optional tracking note. Refused from any other state."""
    return await _transition_order(session, request, claims, order_id, "fulfilled", payload.note)


@router.post("/orders/{order_id}/refund", response_model=OrderRead, responses={404: _404_DOC})
async def refund_order(
    order_id: uuid.UUID,
    payload: OrderNoteIn,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> OrderRead:
    """paid | fulfilled → refunded. RECORDS a refund the merchant executed in the processor's
    portal; it does not move money (ADR-0091 §1 — a gateway refund is a later story)."""
    return await _transition_order(session, request, claims, order_id, "refunded", payload.note)


@router.post(
    "/orders/{order_id}/resend-receipt", response_model=OrderRead, responses={404: _404_DOC}
)
async def resend_receipt(
    order_id: uuid.UUID,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> OrderRead:
    """Send the receipt again — the retry for a `receipt_error`, or a buyer who lost it."""
    row = await _order_row(session, order_id)
    await _send_receipt_for(session, row)
    if row.receipt_error:
        # The row records the refusal (that is the point of the column), but the route
        # existed to SEND, and it did not — no 200 OK on failure (CLAUDE.md, DOD-5).
        raise AppError(
            "RECEIPT_NOT_SENT",
            status=status.HTTP_502_BAD_GATEWAY,
            message=orders.receipt_notice(row, await order_filters.shop_zone(session, None))
            or "The receipt could not be sent.",
        )
    return await _order_read(session, row)
