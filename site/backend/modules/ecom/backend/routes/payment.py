"""Payment (ECOM-FRESH-M4, ADR-0045 re-adopted / ADR-0049).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import asyncio
import json
import os
import uuid
from datetime import UTC, datetime
from typing import Any, NoReturn

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response, status

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy import String, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from core.audit import record_event
from core.config import get_settings
from core.db import async_session_factory
from core.errors import AppError
from core.rate_limit import (
    RateLimiter,
    checkout_limiter,
    make_rate_limit_dependency,
    payment_confirm_limiter,
    payment_limit_notice_limiter,
    payment_webhook_limiter,
)
from core.request_context import client_ip, request_id_of
from core.reviews import visitor_key

from .. import authnet, orders
from ..commerce import format_price
from ..coupons import count_use
from ..esp_capture import capture_paid_buyer
from ..models import (
    EcomTransaction,
    EcomTransactionLine,
)
from ..reservation import consume_stock
from ..schemas import (
    stored_instant,
)
from ._common import _SESSION_DEP, _TENANT, _log
from .duplicate_charge import check_late_charge, record_unsettled_charge

router = APIRouter()

# ── Payment (ECOM-FRESH-M4, ADR-0045 re-adopted / ADR-0049) ──────────────────────────
#
# SAQ-A BY CONSTRUCTION. The card is entered in an Authorize.net-hosted form, rendered in an
# iframe served from THEIR origin. No PAN, no CVV and no card token ever touches this
# instance — not in a request body, not in a log, not in a column. The only thing crossing
# our boundary is an opaque form token we asked for and the transaction id they hand back.
#
# THE AMOUNT IS BOUND SERVER-SIDE. The browser never sends a price and never sends a total:
# the token is issued against the amount already stored on the transaction row, which M3b
# computed from `sellable_ext`. A tampered client can change what it DISPLAYS and nothing
# about what is charged.
#
# FULFILMENT AUTHORITY IS THE WEBHOOK AND THE SERVER CONFIRM — never the browser. The
# iframe's "I'm done" message is a DISPLAY signal: it closes the overlay. A page that marked
# an order paid because the client said so is the oldest e-commerce hole there is.

# ── Payment (ECOM-FRESH-M4, ADR-0045 re-adopted / ADR-0049) ──────────────────────────
#
# SAQ-A BY CONSTRUCTION. The card is entered in an Authorize.net-hosted form, rendered in an
# iframe served from THEIR origin. No PAN, no CVV and no card token ever touches this
# instance — not in a request body, not in a log, not in a column. The only thing crossing
# our boundary is an opaque form token we asked for and the transaction id they hand back.
#
# THE AMOUNT IS BOUND SERVER-SIDE. The browser never sends a price and never sends a total:
# the token is issued against the amount already stored on the transaction row, which M3b
# computed from `sellable_ext`. A tampered client can change what it DISPLAYS and nothing
# about what is charged.
#
# FULFILMENT AUTHORITY IS THE WEBHOOK AND THE SERVER CONFIRM — never the browser. The
# iframe's "I'm done" message is a DISPLAY signal: it closes the overlay. A page that marked
# an order paid because the client said so is the oldest e-commerce hole there is.


class PaymentOriginUnusable(Exception):
    """The origin this instance is reachable at cannot host a hosted-payment session."""


def _payment_origin(request: Request) -> str:
    """The public https origin Authorize.net will call back to.

    AUTHORIZE.NET REFUSES ANYTHING BUT A PUBLIC HTTPS URL, and that is a hard constraint
    rather than a preference — verified against the sandbox on 2026-08-01:

        hostedPaymentReturnOptions   → "url must begin with http:// or https://"  (localhost
                                        is refused even WITH a scheme)
        hostedPaymentIFrameCommunicatorUrl → "must begin with https://"

    So a local `http://localhost:8107` instance can record orders and can never take a card.
    `PUBLIC_SITE_DOMAIN` is preferred when set — that is how a tunnelled or deployed instance
    states the name buyers actually reach it by — and the request's own origin is the
    fallback for the ordinary deployed case.

    Refusing HERE, with the reason, is the point. Passing a localhost URL through would
    surface as "we could not reach the payment provider", which is both untrue and an hour
    of somebody's evening: we reach them perfectly and they decline our callback address.
    """
    domain = os.environ.get("PUBLIC_SITE_DOMAIN", "").strip().rstrip("/")
    if domain:
        origin = domain if domain.startswith("http") else f"https://{domain}"
    else:
        origin = str(request.base_url).rstrip("/")

    host = origin.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0].lower()
    if not origin.startswith("https://") or host in ("localhost", "127.0.0.1", "::1"):
        raise PaymentOriginUnusable(origin)
    return origin


def _payment_urls(request: Request) -> tuple[str, str, str]:
    """Return, cancel and communicator URLs for this instance's public origin."""
    base = _payment_origin(request)
    return f"{base}/shop", f"{base}/shop", f"{base}/authnet-communicator.html"


@router.post(
    "/transactions/{transaction_id}/payment-token",
    dependencies=[Depends(make_rate_limit_dependency(checkout_limiter))],
)
async def create_payment_token(
    transaction_id: uuid.UUID,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
) -> dict[str, str]:
    """Issue an Accept Hosted form token for a transaction that is still awaiting payment.

    503 WHEN UNCONFIGURED, honestly. A shop whose owner has not entered Authorize.net
    credentials cannot take money, and saying so plainly beats a payment form that fails at
    the last step (`authnet.configured()` is the gate).

    409 ONCE THE WINDOW HAS PASSED. The pending row is also M3c's hold; issuing a payment
    token against an expired one would let a buyer pay for stock that has already been
    released to someone else. The refusal is the same honest sentence checkout gives.
    """
    if not authnet.configured():
        raise AppError(
            "PAYMENTS_NOT_CONFIGURED",
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
            message="This shop is not set up to take card payments yet.",
        )

    row = await session.get(EcomTransaction, transaction_id)
    if row is None or row.tenant_id != _TENANT:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    if row.state != "pending_payment":
        raise AppError(
            "TRANSACTION_NOT_PAYABLE",
            status=status.HTTP_409_CONFLICT,
            message="That order is no longer awaiting payment.",
        )
    # `stored_instant`, not a bare compare: a store without timestamptz returns this NAIVE
    # and the comparison raises TypeError — a 500 on the payment step, which is the worst
    # possible place for one. Same reason the sellable read normalises `starts_at`.
    expires = stored_instant(row.expires_at)
    if expires is not None and expires <= datetime.now(UTC):
        raise AppError(
            "TRANSACTION_EXPIRED",
            status=status.HTTP_409_CONFLICT,
            message="That order was held for 30 minutes and has expired. Please start again.",
        )
    # END THE READ BEFORE THE WAIT (BACKLOG-0307). What the processor needs is copied out, and
    # the read's transaction — and the pooled connection under it — is released before the
    # outbound call, which may take up to 30 s. Nothing is written here, so the commit writes
    # nothing. The amount is still the STORED one: it is read from the row above, never from
    # the request.
    txn_id, amount_cents, currency = row.id, row.amount_cents, row.currency
    await session.commit()

    try:
        return_url, cancel_url, communicator_url = _payment_urls(request)
    except PaymentOriginUnusable as exc:
        raise AppError(
            "PAYMENTS_REQUIRE_PUBLIC_HTTPS",
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
            message=(
                "Card payment needs this site to be reachable at a public https address — "
                "Authorize.net refuses to call back to "
                f"“{exc.args[0]}”. Deploy it, or point a tunnel at it, and set "
                "PUBLIC_SITE_DOMAIN."
            ),
        ) from exc
    try:
        token = await authnet.get_hosted_payment_token(
            transaction_id=txn_id,
            # THE STORED amount, not anything the caller said. This is the whole
            # server-binds-the-price guarantee in one argument.
            amount_cents=amount_cents,
            currency=currency,
            return_url=return_url,
            cancel_url=cancel_url,
            communicator_url=communicator_url,
            # The instance's own brand colour, so the processor's button is not a stranger
            # in our panel. One colour is all Accept Hosted accepts (probed 2026-08-01).
            accent_color=os.environ.get("PUBLIC_PRIMARY_COLOR", "").strip() or "#1E2A38",
            button_text=f"Pay {format_price(amount_cents, currency)}",
            merchant_name=os.environ.get("PUBLIC_SITE_NAME", "").strip(),
        )
    except authnet.AuthnetError as exc:
        # The processor's own words are not shown to a buyer, and no credential can reach
        # this response — `AuthnetError` carries only our text and public result codes.
        raise AppError(
            "PAYMENT_UNAVAILABLE",
            status=status.HTTP_502_BAD_GATEWAY,
            message="We could not reach the payment provider. Nothing has been charged.",
        ) from exc

    return {"token": token, "form_url": authnet.gateway_form_url()}


async def _audit_payment(
    session: AsyncSession,
    request: Request,
    *,
    action: str,
    transaction_id: uuid.UUID,
    detail: dict[str, Any],
    commit: bool,
) -> None:
    """Write one `audit_log` row for a payment event (SEC-05, T-R4).

    Security-critical, so the why is spelled out per the pedagogical-comments standard.

    WHAT THIS DEFENDS AGAINST. Requirement 10 asks who did what to which order and when.
    Without it a charge, a decline and a forged webhook are indistinguishable after the fact,
    and a run of declines against one order — which is what card testing looks like — leaves
    no trace at all. SEC-03 built `audit_log` explicitly as the table the payment flow would
    log into; the E7 removal in M0a took the only caller with it, so the substrate has been
    sitting unused ever since.

    NO CARD DATA REACHES A ROW (AC-SEC05.02) — not a PAN, not a token, not an expiry, not a
    CVV, not a last-four. `detail` is assembled by the caller from the transaction row and
    the processor's own reference, never from the request body. The buyer's payment token is
    single-use and worthless afterwards, but a token in a log is still a card artefact in a
    table that is deliberately never deleted.

    THE ACTOR IS NULL, HONESTLY (AC-SEC05.04). A buyer has no session, so there is no `sub`
    to record. NULL is what `audit_log` means by an unauthenticated event; a placeholder
    string would be a fake identity in an evidence table.

    `client_ip` RATHER THAN `request.client.host`: the app sits behind Caddy, so the socket
    peer is the proxy. AC-M5.07 hit exactly this on 2026-08-02 and flagged every legitimate
    checkout as a result — here it would silently record the same IP for every buyer alive.

    IT NEVER RAISES, BY CONTRACT (AC-SEC05.05). `record_event` is fail-soft, and that
    direction is the only safe one: an audit failure that 500s a charge AFTER the processor
    has taken the money leaves the buyer's card debited and their order unpaid. A missing
    audit row is a gap; a 500 here is a lost order against a real charge.
    """
    await record_event(
        session,
        action=action,
        # No `actor`: checkout is anonymous by design (AC-SEC05.04).
        actor=None,
        # `or None` so an absent peer records as NULL rather than an empty string.
        # `audit_log.actor_ip` is nullable precisely to mean "not known"; "" would be a
        # value that reads as one and is not.
        actor_ip=client_ip(request) or None,
        target_type="transaction",
        target_id=str(transaction_id),
        request_id=request_id_of(request),
        detail=detail,
        commit=commit,
    )


async def _mark_paid(
    session: AsyncSession,
    request: Request,
    row: EcomTransaction,
    *,
    action: str,
    provider_ref: str | None,
    background: BackgroundTasks | None = None,
) -> bool:
    """The ONE place a transaction becomes paid — the state, the stock and the audit together.

    Returns True when THIS call settled the row, False when another request already had.

    WHY THESE THREE ARE WELDED. Each has already been shipped broken on its own. `paid`
    without `consume_stock` released the goods it had just sold (found live, 2026-08-02), and
    `paid` without an audit row is the Requirement 10 gap this story closes. Keeping them in
    one function means a fourth payment path cannot be added that quietly performs two of the
    three — the failure mode in both prior cases was a second call site, not a wrong line.

    THE PAYMENT COMMITS BEFORE THE AUDIT ROW IS ATTEMPTED, AND THE ORDER IS LOAD-BEARING.
    `record_event` is fail-soft by ROLLING THE SESSION BACK and swallowing (`core/audit.py`),
    which is safe only for a caller whose primary action is already durable — which is why
    every core caller commits first. Auditing inside the payment's own transaction would
    invert this story's entire premise: a failed audit write would roll back the `paid` state
    and the stock consumption AFTER the processor had taken the money, leaving a debited card
    against an order the shop still believes is unpaid. A missing evidence row is a gap; that
    is a lost order and a manual refund.

    The callers therefore do NOT commit after this returns — this is the commit point.

    THE ROW IS CLAIMED, NOT CHECKED (BACKLOG-0306, ADR-0110). Security-critical, so the why:

    WHAT THIS DEFENDS AGAINST. Every caller used to decide with a READ — `row.state ==
    "pending_payment"` — and then, after waiting on Authorize.net, write `paid`. A webhook and a
    confirm for the same order (an ordinary accident: the buyer's browser confirms as the
    webhook lands), or a buyer firing parallel confirms on purpose, all passed that read inside
    the processor's round trip. On Postgres each later UPDATE waited for the earlier commit and
    then applied anyway, because nothing in its WHERE said "still pending". Measured by Orly,
    2026-10-01: five confirms on one paid order → stock 5 → 0, five `payment.settled` rows,
    five receipts, five coupon uses. One unit bought could sell out a product or exhaust a
    `max_uses` code.

    HOW. One conditional write is the decision: `UPDATE … SET state = 'paid' WHERE id = :id
    AND state = 'pending_payment'`. Postgres runs it under the row lock and re-checks the WHERE
    against the newest committed row, so of any number of concurrent requests exactly one
    matches a row; the rest match none. Only that one goes on to consume the stock, count the
    coupon, write the audit row and queue the receipt. The in-memory `row.state` is not
    consulted at all — it is whatever this request read, possibly long ago.

    NO INTERMEDIATE STATE, SO NOTHING CAN STICK. The claim, `consume_stock` and `count_use` are
    one database transaction, committed together below. A crash anywhere before that commit
    rolls all of it back and the row is still `pending_payment` — exactly where it was, for
    Authorize.net's webhook retry or the buyer's next confirm to settle. There is no
    `settling` state for a dead process to strand.

    THE LOSER changes nothing and raises nothing: it rolls back its (empty) transaction,
    reloads the row so the caller reports the state another request wrote, and returns False.
    """
    claimed = await session.execute(
        update(EcomTransaction)
        .where(EcomTransaction.id == row.id, EcomTransaction.state == "pending_payment")
        # The charge that settled it rides the claim itself (ecom18, DOD-3 M-1), so a request
        # that loses this race can tell "the same charge again" from "a second charge" at once.
        .values(state="paid", provider_ref=provider_ref)
        # The in-memory row is synchronised by hand below, and only on a win: "evaluate" would
        # mark a stale loser's row `paid` in Python without asking the database.
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount != 1:
        await session.rollback()
        await session.refresh(row)
        return False
    # What the database now holds, recorded as already-persisted so the commit does not write
    # the state a second time.
    set_committed_value(row, "state", "paid")
    set_committed_value(row, "provider_ref", provider_ref)
    await consume_stock(session, row.id)
    # The coupon's use is counted HERE and nowhere else (ecom08): a settled payment, in the
    # same commit as the state — an abandoned checkout never spends a code.
    over_cap = await count_use(session, tenant_id=row.tenant_id, code=row.coupon_code)
    # The payment is durable from here. Nothing below may endanger it.
    await session.commit()

    await _audit_payment(
        session,
        request,
        action=action,
        transaction_id=row.id,
        detail={
            "amount_cents": row.amount_cents,
            # The tax inside that amount (ecom06). Without it the trail can say what was
            # charged but not what part of it the merchant is holding for a state, which is
            # the one decomposition a reconciliation actually needs.
            "tax_cents": row.tax_cents,
            "currency": row.currency,
            "state_from": "pending_payment",
            "state_to": "paid",
            "provider_ref": provider_ref,
        },
        commit=True,
    )

    # A code settled past its cap (BACKLOG-0530): counted above, recorded here, after the
    # payment is durable, like every audit row on this path.
    if over_cap is not None:
        await _audit_payment(
            session,
            request,
            action="coupon.over_cap",
            transaction_id=row.id,
            detail={
                "code": over_cap.code,
                "uses": over_cap.uses,
                "max_uses": over_cap.max_uses,
            },
            commit=True,
        )

    # The buyer becomes a customer HERE, on the claim's winner only (BACKLOG-0337).
    await capture_paid_buyer(session, row, background)

    # THE RECEIPT (ecom09), after the payment AND its audit row are durable — and OFF the
    # request (Cesar's review, 2026-09-08): a buyer whose card was just debited must not wait
    # on two Resend POSTs, and nothing in the send path may be able to turn a paid order into
    # a 500. With a `BackgroundTasks` it runs after the response on its own session, like the
    # ESP mirror; without one (tests) it runs inline and is fail-soft either way.
    if background is not None:
        background.add_task(send_receipt_job, row.id)
    else:
        await _send_receipt_for(session, row)
    return True


async def send_receipt_job(transaction_id: uuid.UUID) -> None:
    """Send the receipt for a paid transaction on a session of its own (post-response).

    Same contract as the email module's `deliver_mirror_job`: failures are logged and
    dropped. The buyer has already been told the order is paid, and that is true.
    """
    try:
        async with async_session_factory() as session:
            row = await session.get(EcomTransaction, transaction_id)
            if row is None:
                return
            await _send_receipt_for(session, row)
    except Exception:  # a post-response job must never surface as a 500
        _log.exception("receipt job failed for transaction %s", transaction_id)


async def _send_receipt_for(session: AsyncSession, row: EcomTransaction) -> None:
    """Send the buyer's receipt (and the merchant's copy) for a PAID row; record the outcome.

    FAIL-SOFT END TO END. The payment is already durable when this runs; the worst this may
    do is leave `receipt_sent_at` NULL with an error beside it — which the orders surface
    shows and `POST /orders/{id}/resend-receipt` retries. Nothing here raises, and the row
    is left LOADED on the way out (a rollback expires it, and the caller's response reads it).
    """
    outcome = orders.ReceiptOutcome(sent=False, error="receipt not attempted")
    try:
        # Usually EXPIRED here — a commit just happened — and the sender reads the columns
        # on a worker thread, where a lazy refresh cannot run. Load everything first.
        await session.refresh(row)
        lines = list(
            (
                await session.execute(
                    select(EcomTransactionLine).where(EcomTransactionLine.transaction_id == row.id)
                )
            )
            .scalars()
            .all()
        )
        settings = get_settings()
        site_name = settings.SITE_NAME or "the shop"
        # The shop pillar's Orders tab (2026-09-09); "shop" is module.json's mount.page_key.
        order_url = f"{settings.APP_BASE_URL}/workbench/shop/x/orders?order={row.id}"
        merchant_to = settings.ORDER_NOTIFY_EMAIL.strip() or None
        outcome = await asyncio.to_thread(
            orders.send_receipt,
            settings,
            row=row,
            lines=lines,
            site_name=site_name,
            merchant_to=merchant_to,
            order_url=order_url,
        )
    except Exception as exc:  # the receipt must never take the payment down
        # Class name only: exception text can quote a header value, i.e. the sending key.
        outcome = orders.ReceiptOutcome(sent=False, error=type(exc).__name__)
    try:
        if outcome.sent:
            row.receipt_sent_at = datetime.now(UTC)
            row.receipt_error = None
        else:
            row.receipt_error = outcome.error or "send failed"
        await session.commit()
    except Exception:
        _log.exception("could not record receipt outcome for transaction %s", row.id)
        await session.rollback()
    try:
        await session.refresh(row)
    except Exception:
        _log.exception("could not reload transaction %s after the receipt", row.id)


async def _settle(
    session: AsyncSession,
    request: Request,
    row: EcomTransaction,
    *,
    provider_transaction_id: str,
    path: str,
    background: BackgroundTasks | None = None,
) -> None:
    """Confirm with Authorize.net and move the row — the ONE place `paid` is written.

    §2b: the status and the amount are read from the processor server-to-server. A webhook
    body is not trusted for either, even after its signature verifies — a valid signature
    proves the message came from Authorize.net, not that it says what we think it says.

    THE AMOUNT IS RE-CHECKED. If what settled is not what we recorded, the row is left
    `pending_payment` and a human looks: quietly accepting a different number is how an
    underpayment becomes a shipped parcel.

    THE READ ENDS BEFORE THE WAIT (BACKLOG-0307). The caller's read of `row` opened a
    transaction, and with it a pooled connection. Awaiting Authorize.net (up to 30 s,
    `authnet._TIMEOUT_SECONDS`) with that still open let a processor brownout — or a stream of
    confirms — hold the whole pool while every page on the shop waited for it. Nothing is
    pending in the session here (the caller only read), so the commit writes nothing; it
    releases the connection. The row stays loaded (`expire_on_commit=False`), and nothing
    below trusts its `state`: the claim in `_mark_paid` re-decides that in the database.
    """
    await session.commit()
    details = await authnet.get_transaction_details(provider_transaction_id)
    settled = str(details.get("transactionStatus", "")).lower()
    if settled not in (
        "capturedpendingsettlement",
        "settledsuccessfully",
        "authorizedpendingcapture",
    ):
        return

    # THE PAYMENT MUST BE THIS ROW'S (Orly, BACKLOG-0231). The confirm route is public and
    # `/pay` returns the processor's transaction id to the buyer, so without this check one
    # real payment settles any other pending order of the same total: pay once, open a second
    # checkout, confirm it with the first id, receive two parcels. Both charge paths write
    # `row.id.hex[:20]` into `order.invoiceNumber` (authnet.py), so the processor's own
    # record says whose payment it is. A payment that names another order — or none — settles
    # nothing, and the attempt is kept as evidence.
    order = details.get("order")
    invoice = str(order.get("invoiceNumber") or "") if isinstance(order, dict) else ""
    if invoice != row.id.hex[:20]:
        await _audit_payment(
            session,
            request,
            action="payment.reference_mismatch",
            transaction_id=row.id,
            detail={"path": "settle", "provider_ref": provider_transaction_id},
            commit=True,
        )
        return

    amount = details.get("settleAmount") or details.get("authAmount") or "0"
    cents = int(round(float(amount) * 100))
    if cents != row.amount_cents:
        # SEC-05 — this return was previously SILENT, and it is the one place in the whole
        # flow where the processor and our own record disagree about money. A human is
        # supposed to look at it; before this row there was nothing for them to find.
        # `commit=True` because the caller commits only on the settle path and this one
        # returns early — without it the row would be discarded by the next rollback.
        await _audit_payment(
            session,
            request,
            action="payment.amount_mismatch",
            transaction_id=row.id,
            detail={
                "expected_cents": row.amount_cents,
                "settled_cents": cents,
                "currency": row.currency,
                "path": "settle",
            },
            commit=True,
        )
        return

    # Same consumption as the charge path — a hosted-flow sale removes stock too. The callers'
    # `pending_payment` read only saves a processor call on an order that is plainly settled;
    # it is NOT what stops a double settlement (BACKLOG-0306 — two requests inside the
    # processor's round trip both pass it). The claim inside `_mark_paid` is: a webhook and a
    # confirm for the same order produce ONE `payment.settled` row (AC-SEC05.06) because only
    # one of them can move the row out of `pending_payment`.
    #
    # A LOST CLAIM IS NOT ALWAYS A REPEAT (DOD-3 M-1). For the same processor id it is, and
    # stays silent. For a DIFFERENT, verified charge — two tabs, two hosted forms, both paid —
    # the buyer has paid twice, and `record_unsettled_charge` writes `payment.duplicate_charge`.
    if not await _mark_paid(
        session,
        request,
        row,
        action="payment.settled",
        provider_ref=provider_transaction_id,
        background=background,
    ):
        await record_unsettled_charge(
            session,
            request,
            row,
            provider_ref=provider_transaction_id,
            amount_cents=cents,
            path=path,
        )


async def _refuse_over_limit(
    session: AsyncSession, request: Request, *, route: str, limiter: RateLimiter
) -> NoReturn:
    """Refuse a payment-path call that is over its strict budget: 429 with an honest Retry-After.

    BACKLOG-0239. Both payment routes are public, and each REJECTED call there writes an
    `audit_log` row as evidence (a bad webhook signature; a confirm naming another order's
    payment). Unlimited, that evidence becomes an anonymous, unbounded write into a table that is
    never deleted. The strict limiter bounds it; this records the FLOOD itself once per key per
    window (`payment.rate_limited`), never once per refused request, which would make the refusal
    the unbounded write it exists to stop. Raises; never returns normally.
    """
    ip = client_ip(request)
    if payment_limit_notice_limiter.check(f"{route}:{visitor_key(ip)}"):
        await record_event(
            session,
            action="payment.rate_limited",
            actor=None,
            actor_ip=ip,
            request_id=request_id_of(request),
            detail={"route": route},
            commit=True,
        )
    raise AppError(
        "RATE_LIMITED",
        status=status.HTTP_429_TOO_MANY_REQUESTS,
        headers={"Retry-After": str(int(limiter.window_seconds))},
    )


@router.post("/payments/webhook", status_code=status.HTTP_204_NO_CONTENT)
async def payment_webhook(
    request: Request,
    background: BackgroundTasks,
    session: AsyncSession = _SESSION_DEP,
) -> Response:
    """Authorize.net's settlement notification — the fulfilment trigger (T-S6).

    THE SIGNATURE IS VERIFIED BEFORE A SINGLE BYTE IS PARSED, with a constant-time compare,
    and an unsigned or mismatched body is a 401 with nothing done. Without that control,
    anyone who can reach this public URL POSTs "payment approved" and takes free goods —
    which is why it fails CLOSED: no signature key configured means no webhook is ever valid.

    204 on success and on an already-settled repeat: Authorize.net retries, and a webhook
    that 500s on its second delivery earns itself a retry storm.
    """
    raw = await request.body()
    if not authnet.verify_webhook_signature(raw, request.headers.get("X-ANET-Signature")):
        # BACKLOG-0239 — only a call that FAILS its signature spends the strict budget, so a
        # genuine Authorize.net delivery (and its retries) is never refused by this limiter.
        # The HMAC is checked first because it is cheap and it is what tells the two apart.
        if not payment_webhook_limiter.check(visitor_key(client_ip(request))):
            await _refuse_over_limit(
                session, request, route="webhook", limiter=payment_webhook_limiter
            )
        # SEC-05 — the highest-value row in this story. A public URL that grants goods on
        # "payment approved" is the first thing an attacker probes, and until now every
        # attempt 401'd in total silence. NOTHING FROM THE BODY IS RECORDED: the signature
        # failed, so no byte of that request is trusted enough to store — recording a
        # caller-supplied invoice number here would let anyone write arbitrary strings into
        # the audit table. The fact and the IP are what evidence needs, and they are all
        # that is available honestly.
        #
        # No `transaction_id`: we do not know which order was targeted, and guessing from
        # an unverified body is exactly the mistake above. `commit=True` because the next
        # line raises, and an uncommitted row would be discarded with it.
        await record_event(
            session,
            action="payment.webhook_rejected",
            actor=None,
            actor_ip=client_ip(request),
            request_id=request_id_of(request),
            detail={"reason": "signature_invalid", "body_bytes": len(raw)},
            commit=True,
        )
        raise AppError("UNAUTHENTICATED", status=status.HTTP_401_UNAUTHORIZED)

    try:
        body = json.loads(raw)
    except ValueError:
        raise AppError(
            "VALIDATION_ERROR",
            status=status.HTTP_400_BAD_REQUEST,
            message="That webhook body is not JSON.",
        ) from None

    payload = body.get("payload") or {}
    provider_id = str(payload.get("id") or "")
    invoice = str(payload.get("invoiceNumber") or "")
    if not provider_id or not invoice:
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # `invoiceNumber` carries our transaction id's hex prefix (20 chars of 32). Matched on
    # the prefix rather than parsed as a uuid, because that is genuinely what was sent.
    row = (
        (
            await session.execute(
                select(EcomTransaction).where(
                    EcomTransaction.tenant_id == _TENANT,
                    func.replace(func.cast(EcomTransaction.id, String), "-", "").like(
                        f"{invoice}%"
                    ),
                )
            )
        )
        .scalars()
        .first()
    )
    # ONLY A HOLD MAY SETTLE (Cesar's review, 2026-09-08). The guard used to exclude `paid`
    # alone, so a redelivered webhook against a `fulfilled` or `refunded` order fell through to
    # `_mark_paid`, which would have set it back to `paid`, consumed stock and counted the coupon
    # a second time, and re-sent the receipt. Same rule the in-page charge path already applies.
    # This read is the cheap early exit; the claim in `_mark_paid` (BACKLOG-0306) is what makes
    # a webhook racing a confirm settle once.
    if row is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    if row.state != "pending_payment":
        # A settled order's own charge, redelivered, is silent; a DIFFERENT captured charge for
        # it is a duplicate the operator must find (DOD-3 M-1). 204 either way.
        await check_late_charge(session, request, row, provider_ref=provider_id, path="webhook")
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # No commit here: `_settle` ends this read before it waits on the processor (0307) and
    # commits at its own durability point (see `_mark_paid`). A lost claim is a settled repeat,
    # and answers 204 like one.
    await _settle(
        session,
        request,
        row,
        provider_transaction_id=provider_id,
        path="webhook",
        background=background,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/transactions/{transaction_id}/confirm")
async def confirm_payment(
    transaction_id: uuid.UUID,
    provider_transaction_id: str,
    request: Request,
    background: BackgroundTasks,
    session: AsyncSession = _SESSION_DEP,
) -> dict[str, str]:
    """The buyer came back from the hosted form — confirm SERVER-SIDE and report the state.

    This exists because a webhook can be late, and a buyer staring at "processing" while the
    money has left their account is a support call. It reaches the same `_settle` path, so
    the browser's claim is never the authority: the id it hands over is only a lookup key,
    and everything that matters is read from Authorize.net.
    """
    # BACKLOG-0239 — before any lookup: every confirm on a hold costs an outbound processor call
    # with the merchant's keys, and a mismatch writes an audit row. A buyer's browser makes one
    # confirm per payment, so the budget never touches a real checkout.
    if not payment_confirm_limiter.check(visitor_key(client_ip(request))):
        await _refuse_over_limit(session, request, route="confirm", limiter=payment_confirm_limiter)
    row = await session.get(EcomTransaction, transaction_id)
    if row is None or row.tenant_id != _TENANT:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    if row.state == "pending_payment":
        # `_settle` owns its own commit — see `_mark_paid`. Any other state — paid, fulfilled,
        # refunded, expired — is left exactly as it is: a confirm cannot un-fulfil an order.
        # A confirm that loses the claim to a concurrent webhook or confirm (BACKLOG-0306) gets
        # its row reloaded by `_mark_paid`, so it reports `paid` — no error the buyer sees.
        await _settle(
            session,
            request,
            row,
            provider_transaction_id=provider_transaction_id,
            path="confirm",
            background=background,
        )
    else:
        # The second tab's confirm on an order the first tab's payment settled (DOD-3 M-1).
        await check_late_charge(
            session, request, row, provider_ref=provider_transaction_id, path="confirm"
        )
    return {"state": row.state}
