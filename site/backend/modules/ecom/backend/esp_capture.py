"""The buyer becomes a customer when they PAY (BACKLOG-0337; was AC-M3b.09 at checkout).

M3b captured the buyer into the ESP while recording an UNPAID transaction, because M3b ended
there: payment was M4, and "a completed checkout" then meant the recorded intent. When M4 added
payment the capture stayed where it was. So a buyer who typed an email, saw the total and left
was added to the shop's checkout form, and the ESP's double-opt-in email ("join our VIP customer
list") went to someone who never bought anything. John received one on rockstarblends.com,
2026-10-03. ECOM-FRESH-00 principle 1 says every on-site CUSTOMER becomes a subscriber; a person
who did not pay is not one.

WHERE THIS RUNS. Only from `_mark_paid`, and only on the request that won the claim (ADR-0110).
The claim is what makes it exactly once: a webhook and a confirm for one payment, or five
confirms, all reach `_mark_paid`, and only one of them moves the row out of `pending_payment`.
`enqueue_mirror`'s own (tenant, list, email) dedupe is the second line, not the first.

AFTER THE PAYMENT COMMITS, AND FAIL-SOFT. The card is already debited when this runs. An error
here must not roll back `paid`, so the enqueue gets its own commit and a failure is logged with
the transaction id (never the address). The order is never lost to the list; at worst the list
lags, and the log says which order to re-capture. That is AC-M3b.10's promise, kept.

THE DESTINATION IS READ AT SETTLE. Checkout still refuses with EMAIL_LIST_NOT_CONFIGURED before
any money moves (that is a configuration refusal, not a capture). If the shop clears its list
between checkout and payment, there is nowhere honest to send the buyer, so this says so in the
log and sends nothing rather than guessing a list.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime

from fastapi import BackgroundTasks
from sqlalchemy import inspect, select
from sqlalchemy.ext.asyncio import AsyncSession

from modules.email.backend import mirror
from modules.email.backend.models import EmailConfig
from modules.email.backend.router import deliver_mirror_job

from .models import EcomTransaction
from .routes._common import CHECKOUT_CONSENT_TEXTS

_log = logging.getLogger(__name__)


async def _reload(session: AsyncSession, row: EcomTransaction, txn_id: object) -> None:
    """Reload only an expired row, and end the read's transaction: the post-response jobs must
    find no request session still holding a pooled connection (BACKLOG-0243 AC-3)."""
    if not inspect(row).expired_attributes:
        return
    try:
        await session.refresh(row)
        await session.commit()
    except Exception:  # never let a reload turn a paid order into a 500
        _log.exception("paid transaction %s: reload after buyer capture failed", txn_id)


def _attrs(row: EcomTransaction) -> dict[str, str]:
    """The BUYER's name (BACKLOG-0130). On a gift the address names the recipient, who is not our
    customer, so nothing is sent (BACKLOG-0325)."""
    if row.is_gift or not row.ship_name:
        return {}
    return {"name": row.ship_name}


async def capture_paid_buyer(
    session: AsyncSession, row: EcomTransaction, background: BackgroundTasks | None
) -> None:
    """Enqueue the paid buyer into the shop's checkout form, then push it after the response."""
    # The id from the identity map, which never loads: a fail-soft audit before this call may have
    # rolled the session back and expired `row`, and a lazy load here is a MissingGreenlet.
    identity = inspect(row).identity
    txn_id = identity[0] if identity else None
    try:
        # Reload what the rollback may have expired, the async way (AC-SEC05.05's audit outage).
        if inspect(row).expired_attributes:
            await session.refresh(row)
        config = (
            await session.execute(select(EmailConfig).where(EmailConfig.tenant_id == row.tenant_id))
        ).scalar_one_or_none()
        if config is None or not config.provider or not config.default_list_ref:
            _log.warning("paid transaction %s: no customer list, buyer not captured", txn_id)
            await session.commit()  # end the read; nothing is written
            return
        # The words THIS buyer was shown (ecom22). None shown means none given: no consent row,
        # no list job (no consent, no mirror, ADR-0056). Also every order placed before ecom22.
        version = row.consent_version
        if version is None:
            _log.info("paid transaction %s: no consent shown, buyer not captured", txn_id)
            await session.commit()  # end the read; nothing is written
            return
        enqueued = await mirror.enqueue_mirror(
            session,
            mirror.ConsentInput(
                tenant_id=row.tenant_id,
                contact_ref=row.buyer_email,
                email=row.buyer_email,
                consent=True,
                consent_text=CHECKOUT_CONSENT_TEXTS[version],
                consent_version=version,
                provider=config.provider,
                # EMAIL-F3: the checkout form when the site has one, else the signup form.
                list_ref=config.checkout_list_ref or config.default_list_ref,
                source_surface="checkout",
                occurred_at=datetime.now(UTC),
                attrs=_attrs(row),
            ),
        )
        await session.commit()
    except Exception:  # the payment is durable; the list must never take it down
        await session.rollback()
        _log.exception("paid transaction %s: buyer capture failed", txn_id)
        return
    finally:
        # The callers read `row` after this (the receipt job's id, confirm's state). A fail-soft
        # audit inside `enqueue_mirror` rolls back and expires it; reload it here, async.
        await _reload(session, row, txn_id)
    # A deduped enqueue is a live job another request is already driving; pushing it twice is
    # how a double-opt-in email arrives twice.
    if background is not None and not enqueued.deduped:
        background.add_task(deliver_mirror_job, enqueued.job_id)
