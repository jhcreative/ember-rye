"""A charge that settles nothing is evidence (DOD-3 M-1, ADR-0110 §4).

Security- and money-critical, so the why is spelled out per the pedagogical-comments standard.

WHAT THIS DEFENDS AGAINST. `create_payment_token` may be called again while an order is pending,
so a buyer with two tabs gets two hosted forms and can pay both. Authorize.net then holds two
captured transactions, both carrying this order's `invoiceNumber`, so both pass the 0231 check.
One settles the order. Before this module the other was dropped in silence, by either of two
doors: it lost the claim in `_mark_paid` (whose result `_settle` ignored), or it met the webhook's
"not pending any more" early exit. The buyer was charged twice and the operator had nothing to
find. Before BACKLOG-0306 the concurrent case double-SETTLED, which was at least visible; the
claim made it invisible.

THE RULE. A captured charge for THIS order whose processor id differs from the one the order
settled under writes one `payment.duplicate_charge` audit row — the order, both processor ids,
the amount, the currency, the order's state and the path it came by; never card data, never the
buyer — and one ERROR log line carrying the same ids. A human refunds it; this code never does,
because refunding money is not a decision an unattended webhook should make.

THE NORMAL CASE STAYS SILENT. The same processor id arriving twice — a webhook and a confirm for
one charge, or Authorize.net redelivering — is how every successful hosted payment looks. That is
decided from our own records before anything else, so a repeat costs no processor call and writes
nothing. "What it settled under" is `EcomTransaction.provider_ref`, written by the claim itself
(ecom18), so a request that has just lost the claim reads it the moment it can see `paid`; the
audit trail's `payment.settled`/`payment.charged` rows answer for orders older than the column.

ONE ROW PER DUPLICATE. Authorize.net retries a webhook it did not like, and the second tab's own
confirm reports the same second charge as its webhook does. A duplicate already on record for that
processor id is not written again.

A CHARGE IS VERIFIED BEFORE IT IS BELIEVED. On a non-pending order the id comes from a signed
webhook or a public confirm. Neither is trusted for "this was a captured payment for this order":
the processor is asked, as `_settle` asks it (§2b), and only a captured transaction whose invoice
is this order's is recorded. A junk id, another order's payment, or a refund's own transaction
id writes nothing.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import AuditLog

from .. import authnet
from ..models import EcomTransaction
from ._common import _log

DUPLICATE_ACTION = "payment.duplicate_charge"
# The two actions `_mark_paid` writes when a processor charge settles an order.
_SETTLING_ACTIONS = ("payment.settled", "payment.charged")
# The statuses `_settle` accepts as money taken — the same set, for the same reason.
_CAPTURED = ("capturedpendingsettlement", "settledsuccessfully", "authorizedpendingcapture")


async def _audit_rows(
    session: AsyncSession, transaction: EcomTransaction, actions: tuple[str, ...]
) -> list[dict[str, Any]]:
    rows: Sequence[dict[str, Any] | None] = (
        (
            await session.execute(
                select(AuditLog.detail)
                .where(
                    AuditLog.target_type == "transaction",
                    AuditLog.target_id == str(transaction.id),
                    AuditLog.action.in_(actions),
                )
                .order_by(AuditLog.occurred_at)
            )
        )
        .scalars()
        .all()
    )
    return [d for d in rows if isinstance(d, dict)]


async def _settled_ref(session: AsyncSession, row: EcomTransaction) -> str | None:
    """The processor id this order settled under: the column, else the audit trail (pre-ecom18)."""
    if row.provider_ref:
        return row.provider_ref
    for detail in await _audit_rows(session, row, _SETTLING_ACTIONS):
        ref = detail.get("provider_ref")
        if isinstance(ref, str) and ref:
            return ref
    return None


async def _already_recorded(session: AsyncSession, row: EcomTransaction, provider_ref: str) -> bool:
    return any(
        d.get("provider_ref") == provider_ref
        for d in await _audit_rows(session, row, (DUPLICATE_ACTION,))
    )


async def _is_silent(session: AsyncSession, row: EcomTransaction, provider_ref: str) -> bool:
    """The normal repeat (same id as the settlement) or a duplicate already on record."""
    if await _settled_ref(session, row) == provider_ref:
        return True
    return await _already_recorded(session, row, provider_ref)


async def record_unsettled_charge(
    session: AsyncSession,
    request: Request,
    row: EcomTransaction,
    *,
    provider_ref: str,
    amount_cents: int,
    path: str,
) -> None:
    """A VERIFIED captured charge for `row` that did not settle it — audit it, unless it is the
    settling charge reported again. `row` must reflect the database (the loser of a claim has
    just been refreshed by `_mark_paid`). Never raises past the audit's own fail-soft contract.
    """
    if await _is_silent(session, row, provider_ref):
        await session.commit()  # end the read; nothing was written
        return
    settled = await _settled_ref(session, row)
    # Imported here, not at module level: `payment` imports this module for its two callers.
    from .payment import _audit_payment

    await _audit_payment(
        session,
        request,
        action=DUPLICATE_ACTION,
        transaction_id=row.id,
        detail={
            "provider_ref": provider_ref,
            "settled_ref": settled,
            "amount_cents": amount_cents,
            "currency": row.currency,
            "state": row.state,
            "path": path,
        },
        commit=True,
    )
    # Ids and money only: no buyer email, no name, no address — the log is not the order.
    _log.error(
        "ecom: transaction %s (%s) was charged again by processor transaction %s for %d cents; "
        "it settled under %s. Refund the duplicate.",
        row.id,
        row.state,
        provider_ref,
        amount_cents,
        settled or "nothing",
    )


async def check_late_charge(
    session: AsyncSession, request: Request, row: EcomTransaction, *, provider_ref: str, path: str
) -> None:
    """A charge id reported for an order that is no longer pending (the webhook's early exit, a
    confirm on a paid order). Silent for the settling charge; otherwise verified with the
    processor and, if it is a captured payment for this order, recorded.

    THE READ ENDS BEFORE THE WAIT (BACKLOG-0307), as in `_settle`. A processor failure here is
    logged and swallowed: Authorize.net retries a webhook that 500s, and a retry storm over an
    order that is already settled helps nobody — the log line is the evidence that we could not
    look.
    """
    if not provider_ref or await _is_silent(session, row, provider_ref):
        await session.commit()
        return
    await session.commit()
    try:
        details = await authnet.get_transaction_details(provider_ref)
    except Exception as exc:  # a late look must never turn a settled order into a 500
        _log.error(
            "ecom: could not verify processor transaction %s reported for transaction %s (%s)",
            provider_ref,
            row.id,
            type(exc).__name__,
        )
        return
    status_text = str(details.get("transactionStatus", "")).lower()
    order = details.get("order")
    invoice = str(order.get("invoiceNumber") or "") if isinstance(order, dict) else ""
    if status_text not in _CAPTURED or invoice != row.id.hex[:20]:
        return
    amount = details.get("settleAmount") or details.get("authAmount") or "0"
    await record_unsettled_charge(
        session,
        request,
        row,
        provider_ref=provider_ref,
        amount_cents=int(round(float(amount) * 100)),
        path=path,
    )
