"""The buyer lets go of a hold: `POST /transactions/{id}/release` (BACKLOG-0369).

WHY IT EXISTS. "Back" from the card form returns the buyer to their cart, exactly as it was (John,
2026-10-05). Placing the order again records a NEW transaction, and without this the first one
would still be holding its stock and its one-use coupon for 30 minutes: `reservation.py` derives
what is left from live holds, so a buyer of the last unit would be refused their own item on the
second try.

WHAT IT DOES. A `pending_payment` row's `expires_at` becomes now. No new state: an expired hold is
what an abandoned checkout already is (ADR-0057 §3), so stock, coupons, the 30-day gift purge and
the shop's analytics all read it the way they read every other lapsed checkout.

WHO MAY CALL IT. Whoever holds the transaction id, the same capability `/pay` takes: anyone who
could release a hold could already pay for it. The worst misuse is releasing a stranger's hold
early, which puts their items back on sale while they type; their `/pay` then meets
`TRANSACTION_EXPIRED` and nothing is charged. Rate-limited by `checkout_limiter`, like every
checkout route.

A CHARGE IN FLIGHT WINS, ON THE IN-PAGE FIELDS (Orly's DOD-3, F1). The row is taken `FOR UPDATE
NOWAIT`, as `/pay` takes it: while an in-page charge holds the lock this answers 409
`PAYMENT_IN_PROGRESS` at once. The processor's HOSTED form charges on their side with no lock of
ours, so there the guarantee is the client's: the drawer never releases while that form is up
(`cart-enhance.ts`, `release: !hosted`). Someone holding another buyer's id could still release a
hosted hold early; the payment then settles anyway (`_mark_paid` claims on state, never expiry), and
the cost is units sold twice, not money. The id is the same capability `/pay` and `/confirm` take.
The state is never changed here, so a payment that really happened still settles.

EVERY RELEASE THAT CHANGES A ROW IS AUDITED (Orly, F2; SEC-05): a run of releases against other
people's ids is the precondition of the risk above, and it must leave a trail.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from core.rate_limit import checkout_limiter, make_rate_limit_dependency

from ..models import EcomTransaction
from ..schemas import stored_instant
from ._common import _SESSION_DEP, _TENANT, _lock_not_available
from .payment import _audit_payment

router = APIRouter()


@router.post(
    "/transactions/{transaction_id}/release",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(make_rate_limit_dependency(checkout_limiter))],
)
async def release_hold(
    transaction_id: uuid.UUID,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
) -> Response:
    """Lapse a pending hold now. Idempotent: an already-lapsed hold answers 204 and is untouched."""
    try:
        row = (
            await session.execute(
                select(EcomTransaction)
                .where(
                    EcomTransaction.id == transaction_id,
                    EcomTransaction.tenant_id == _TENANT,
                )
                .with_for_update(nowait=True)
            )
        ).scalar_one_or_none()
    except DBAPIError as exc:
        if not _lock_not_available(exc):
            raise
        await session.rollback()
        raise AppError(
            "PAYMENT_IN_PROGRESS",
            status=status.HTTP_409_CONFLICT,
            message="A payment for this order is in progress, so it can't be changed right now.",
        ) from None
    if row is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    if row.state == "paid":
        raise AppError(
            "TRANSACTION_NOT_PAYABLE",
            status=status.HTTP_409_CONFLICT,
            message="That order has already been paid.",
        )
    now = datetime.now(UTC)
    expires = stored_instant(row.expires_at)
    if row.state == "pending_payment" and (expires is None or expires > now):
        row.expires_at = now
        await _audit_payment(
            session,
            request,
            action="hold.released",
            transaction_id=row.id,
            detail={"state": row.state},
            commit=False,
        )
        await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
