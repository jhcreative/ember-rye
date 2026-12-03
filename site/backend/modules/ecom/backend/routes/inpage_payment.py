"""In-page payment (ECOM-FRESH-M5, ADR-0060).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Request, status

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings
from core.errors import AppError
from core.rate_limit import (
    checkout_limiter,
    make_rate_limit_dependency,
)
from modules.email.backend.models import EmailConfig  # ecom requires email (ADR-0054)

from .. import evidence, payments
from ..models import (
    EcomTransaction,
)
from ..orders import buyer_receipt_on
from ..schemas import (
    stored_instant,
)
from ._common import (
    _SESSION_DEP,
    _TENANT,
    CHECKOUT_CONSENT_TEXTS,
    _env_site_domain,
    _lock_not_available,
    _log,
    consent_version_for,
)
from .duplicate_charge import record_unsettled_charge
from .payment import _audit_payment, _mark_paid

router = APIRouter()

# ── In-page payment (ECOM-FRESH-M5, ADR-0060) ────────────────────────────────────────
#
# The shape John chose so all three processors present ONE form: the provider's own field
# widgets mount in our drawer, hand back a single-use token, and the server charges it.
#
# What the browser can do here is deliberately tiny — send a token. It cannot name an amount,
# a currency, a recipient or a card, because none of those is a parameter.

# ── In-page payment (ECOM-FRESH-M5, ADR-0060) ────────────────────────────────────────
#
# The shape John chose so all three processors present ONE form: the provider's own field
# widgets mount in our drawer, hand back a single-use token, and the server charges it.
#
# What the browser can do here is deliberately tiny — send a token. It cannot name an amount,
# a currency, a recipient or a card, because none of those is a parameter.


@router.get("/checkout/terms")
async def read_checkout_terms(session: AsyncSession = _SESSION_DEP) -> dict[str, Any]:
    """What the checkout's email step shows: the receipt promise and the consent words.

    PUBLIC, and deliberately NOT behind the card processor's gate (Tier 3, 2026-12-02). The words
    a buyer agrees to belong to the shop's list, not to its processor, and a shop on the hosted
    flow (M4) takes cards while `/payments/config` answers 503 for want of the in-page key: read
    from there, its drawer refused every order. The same two values `/payments/config` carries.
    """
    return {
        "receipt_emailed": buyer_receipt_on(get_settings()),
        "consent": await _active_consent(session),
    }


@router.get("/payments/config")
async def read_payment_config(session: AsyncSession = _SESSION_DEP) -> dict[str, Any]:
    """What the browser needs to mount the installed processor's fields.

    PUBLIC VALUES ONLY (AC-M5.05). The provider decides what is public; nothing here reaches
    into the environment itself, so adding a secret would take a deliberate edit to an adapter
    whose own test forbids it.

    503 when no processor is configured — the same honest gate the hosted flow uses. A shop
    that cannot take a card says so before the buyer types one.
    """
    try:
        provider = payments.get_provider()
    except payments.ProviderNotConfigured as exc:
        raise AppError(
            "PAYMENTS_NOT_CONFIGURED",
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
            message="This shop is not set up to take card payments yet.",
        ) from exc

    if not provider.configured():
        raise AppError(
            "PAYMENTS_NOT_CONFIGURED",
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
            message="This shop is not set up to take card payments yet.",
        )

    config = provider.client_config()
    return {
        "provider": config.provider,
        "script_url": config.script_url,
        "values": config.values,
        # Public, and read by the email step: false means the page must not promise a receipt
        # (no sending key, or ECOM_BUYER_RECEIPT off on a demo shop).
        "receipt_emailed": buyer_receipt_on(get_settings()),
        # The checkout consent to render, word for word, and its version (relayed back on
        # checkout as `consent_version`, so the stored record is what this page showed).
        "consent": await _active_consent(session),
    }


async def _active_consent(session: AsyncSession) -> dict[str, str]:
    config = (
        await session.execute(select(EmailConfig).where(EmailConfig.tenant_id == _TENANT))
    ).scalar_one_or_none()
    version = consent_version_for(config.provider if config else None)
    return {"version": version, "text": CHECKOUT_CONSENT_TEXTS[version]}


class PayIn(BaseModel):
    """A payment attempt. One field, and that is the point.

    `extra="forbid"`, so a request carrying an amount, a currency or anything card-shaped is a
    422 rather than a silently-ignored extra a later refactor might start trusting. There is no
    field here through which a browser could influence what is charged (AC-M5.02).
    """

    model_config = ConfigDict(extra="forbid")

    token: str = Field(..., min_length=1, max_length=4096)


def _script_allowlist(request: Request) -> tuple[set[str], set[str]]:
    """What the SERVER says may execute on the payment page: (declared origins, own hosts).

    ONE PLACE, because the report endpoint grades against it and the inventory endpoint
    prints it. Two copies would eventually disagree, and the failure would be an export that
    justifies an origin the grader is flagging — the exact contradiction an assessor reads
    first (AC-M6a.03, AC-M6a.04).

    Our own origin is matched by HOST rather than by full origin: Caddy terminates TLS, so
    the app sees `http://` where the browser reports `https://`, and comparing full origins
    flagged the site's own scripts on every legitimate checkout (found live, 2026-08-02).
    """
    try:
        provider = payments.get_provider()
        declared = set(provider.csp_origins().get("script-src", []))
    except payments.ProviderNotConfigured:
        # No processor: nothing third-party is authorised here at all, so anything
        # off-origin is unexpected by definition.
        declared = set()
    own_hosts = {h for h in (request.url.hostname, _env_site_domain()) if h}
    return declared, own_hosts


def _script_inventory(request: Request) -> list[tuple[str, str]]:
    """Every authorised origin, each with a justification (AC-M6a.04).

    THE JUSTIFICATION IS DERIVED, NEVER TYPED. The AC asks for a reason "traceable to the
    adapter that declared it — not free text typed by whoever built the page", and the reason
    is that hand-written justifications rot: the adapter changes its CDN, the sentence does
    not, and the inventory becomes a description of what someone once believed. Naming the
    adapter and the CSP directive the origin actually came from cannot drift, because it is
    regenerated from the declaration on every read.
    """
    declared, own_hosts = _script_allowlist(request)
    try:
        adapter = payments.get_provider().name
    except payments.ProviderNotConfigured:
        adapter = ""

    rows = [
        (
            origin,
            f"Declared by the {adapter!r} payment adapter as a script-src origin — its card "
            "fields cannot mount without it.",
        )
        for origin in sorted(declared)
    ]
    rows += [
        (f"https://{host}", "This site's own origin — the payment page itself.")
        for host in sorted(own_hosts)
    ]
    return rows


class ScriptReportIn(BaseModel):
    """What executed on the payment surface, as the browser saw it (AC-M5.07).

    `extra="forbid"` and a hard cap: this is an ANONYMOUS endpoint, so the body is bounded
    before it reaches any comparison. A page with 64 distinct script origins is already
    pathological; accepting an unbounded list would make this a cheap way to make us do work.
    """

    model_config = ConfigDict(extra="forbid")

    origins: list[str] = Field(default_factory=list, max_length=64)


@router.post(
    "/payments/script-report",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(make_rate_limit_dependency(checkout_limiter))],
)
async def report_payment_scripts(
    payload: ScriptReportIn,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
) -> None:
    """Report any origin executing on the checkout surface that nobody authorised.

    THE CONTROL THIS IS (AC-M5.07, PCI DSS v4 11.6.1/6.4.3-shaped). Since ADR-0060's
    revision the card fields are OURS, which means an injected script on this page can read
    a PAN. `script-src` stops an origin we never allowed from executing at all; this catches
    what that cannot — something running from an origin we DID allow, or a change in what
    the payment page loads. Between them, "what may execute here" stops being an assumption
    and becomes a thing that is checked.

    THE SERVER DECIDES WHAT IS EXPECTED, not the browser. The client reports only what it
    OBSERVED; the allowlist is rebuilt here from the installed provider's own declaration.
    A page tampered with badly enough to lie about its allowlist would otherwise be trusted
    to grade itself.

    ITS HONEST LIMIT, stated so nobody reads more into a green log than is there: a script
    that has already compromised the page can suppress this report, because it runs in the
    same document. This raises the cost and catches the ordinary cases — a mis-added
    analytics tag, a provider changing its CDN, an injection that did not think to hide —
    and it is not a defence against an attacker who owns the page. Detection, not prevention.

    SINCE M6a IT IS ALSO RECORDED, and the WARNING stays. The log line is what an operator's
    drain alerts on; the row is what an assessor is handed a year later. Neither replaces the
    other — a log line expires with rotation and only exists when something went wrong, and a
    table nobody alerts on is discovered after the fact.

    AND THE AUTHORISED ORIGINS ARE RECORDED TOO, which is the change that matters. Before
    M6a, a quiet month could mean no tampering, no traffic, or a suppressed reporter, and
    nothing distinguished them. A count of authorised observations is what makes silence mean
    something.
    """
    declared, own_hosts = _script_allowlist(request)

    # BACKLOG-0536. Only an origin is evidence. A value that is not origin-shaped, or is
    # longer than an origin can be, is counted in the log line below and never stored: the
    # export an assessor reads prints what is stored, and a browser only ever sends
    # `URL.origin` output, so a legitimate report loses nothing here.
    origins = [o for o in payload.origins if evidence.is_origin(o)]
    malformed = len(payload.origins) - len(origins)
    authorised, reported = evidence.classify(origins, declared=declared, own_hosts=own_hosts)
    expected = declared | {f"https://{h}" for h in own_hosts}

    # RECORDED BEFORE THE LOG LINE, and bounded on the way in (Orly D5, AC-M6a.10). This is
    # an ANONYMOUS endpoint that now INSERTS, so `record_report` caps the number of DISTINCT
    # unauthorised origins it will create rows for and counts the rest — 64 invented origins
    # per request, repeated, would otherwise be unbounded growth in a table on a small VPS,
    # reachable from the public internet with no credential.
    #
    # Never allowed to break the buy flow. This runs at the payment step; a recording outage
    # must cost evidence, not the sale — the same asymmetry SEC-05 rests on.
    try:
        await evidence.record_report(
            session, tenant=_TENANT, authorised=authorised, unauthorised=reported
        )
        await session.commit()
    except Exception:
        _log.exception("ecom: recording the payment-script report failed — AC-M6a.01")
        await session.rollback()

    # NOTHING CLIENT-SUPPLIED REACHES THE LOG UNSHAPED.
    #
    # This value arrives from an ANONYMOUS endpoint and lands in a log line, so a newline in
    # it forges a log entry — "WARNING ecom: payment confirmed for order 12345" is one POST
    # away, and it would mislead exactly the operator who is reading these warnings during an
    # incident, or poison a log-based alert. Found reviewing this endpoint (Orly, 2026-08-02).
    #
    # Only origin-SHAPED values are echoed (the shape check above); anything else is counted,
    # not quoted. A real browser only ever sends `URL.origin` output, so a legitimate report
    # is never truncated by this — and an attacker gets a number instead of a megaphone.
    if reported or malformed:
        _log.warning(
            "ecom: unauthorised script origin on the payment surface: %s%s "
            "(expected: %s) — AC-M5.07",
            ", ".join(sorted(reported)[:16]) or "<none well-formed>",
            f" [+{malformed} malformed]" if malformed else "",
            ", ".join(sorted(expected)) or "<none>",
        )


@router.post(
    "/transactions/{transaction_id}/pay",
    dependencies=[Depends(make_rate_limit_dependency(checkout_limiter))],
)
async def pay_transaction(
    transaction_id: uuid.UUID,
    payload: PayIn,
    request: Request,
    background: BackgroundTasks,
    session: AsyncSession = _SESSION_DEP,
) -> dict[str, str]:
    """Charge a single-use token against a recorded order.

    THE AMOUNT IS READ FROM THE ROW, never from the request. The token carries no amount and
    cannot; that is what makes a tampered client unable to change what is charged.

    ONE TOKEN, ONE CHARGE (AC-M5.03). The row is locked FOR UPDATE before its state is read, so
    of two concurrent attempts on the same transaction the first charges and the second is
    refused — at once, 409 `PAYMENT_IN_PROGRESS`, rather than after waiting (NOWAIT, DOD-3 M-2);
    one arriving after the first committed finds `paid` and is refused. Without the lock both
    could read `pending_payment` and both could charge — the same shape as M3c's oversell, with
    money instead of stock.

    A CONFIRMED AMOUNT THAT DISAGREES LEAVES THE ROW UNPAID. Quietly accepting a different
    number is how an underpayment becomes a shipped parcel.

    THE ONE ROUTE THAT HOLDS ITS CONNECTION ACROSS THE PROCESSOR CALL, ON PURPOSE (BACKLOG-0307
    AC-3, ADR-0110 §3). Every other payment route ends its read before it waits on the
    processor. This one keeps the `FOR UPDATE` across `provider.charge` because that lock is
    the one-token-one-charge control (T-P8): released early, a second `/pay` could charge the
    card again before the first had written `paid`, and the claim in `_mark_paid` would then
    only prevent the second SETTLEMENT, not the second CHARGE. The hold is bounded by
    `checkout_limiter` and the processor timeout. The settlement still goes through the same
    claim as every other path (0306 AC-3), which here always wins: this request holds the lock.
    """
    try:
        provider = payments.get_provider()
    except payments.ProviderNotConfigured as exc:
        raise AppError(
            "PAYMENTS_NOT_CONFIGURED",
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
            message="This shop is not set up to take card payments yet.",
        ) from exc
    if not provider.configured():
        raise AppError(
            "PAYMENTS_NOT_CONFIGURED",
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
            message="This shop is not set up to take card payments yet.",
        )

    # NOWAIT — NOBODY PARKS ON THE LOCK (DOD-3 M-2, ADR-0110 §3). The holder keeps its lock
    # across the charge on purpose; a request that arrived behind it used to WAIT for it, and a
    # waiting `SELECT … FOR UPDATE` holds a pooled connection for as long as the charges ahead
    # take. `checkout_limiter` bounds the RATE (15/min/IP), not how many wait at once: one
    # charging plus fourteen parked was the whole 15-connection pool, for minutes in a processor
    # brownout. Refused at once instead, with its transaction rolled back so the connection goes
    # home before the 409 is written. One token, one charge still holds: the refused request
    # never reached the processor. (SQLite emits no FOR UPDATE at all; the test engine has one
    # connection, so there is nothing to contend for — the behaviour is pinned on Postgres.)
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
            message=(
                "A payment for this order is already in progress. Wait a moment and check "
                "before paying again, so you are not charged twice."
            ),
        ) from None
    if row is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    if row.state == "paid":
        raise AppError(
            "TRANSACTION_NOT_PAYABLE",
            status=status.HTTP_409_CONFLICT,
            message="That order has already been paid.",
        )
    if row.state != "pending_payment":
        raise AppError(
            "TRANSACTION_NOT_PAYABLE",
            status=status.HTTP_409_CONFLICT,
            message="That order is no longer awaiting payment.",
        )
    expires = stored_instant(row.expires_at)
    if expires is not None and expires <= datetime.now(UTC):
        raise AppError(
            "TRANSACTION_EXPIRED",
            status=status.HTTP_409_CONFLICT,
            message="That order was held for 30 minutes and has expired. Please start again.",
        )

    outcome = await provider.charge(
        amount_cents=row.amount_cents,
        currency=row.currency,
        token=payload.token,
        reference=row.id.hex,
    )
    if not outcome.ok:
        # SEC-05 — a decline is recorded, and the reason it matters is not this buyer. A run
        # of declines against one order is what card testing looks like from the inside, and
        # it was completely invisible before this row: the buyer sees a 402, we saw nothing.
        #
        # `commit=True` because the raise below discards anything uncommitted. Nothing
        # unintended rides along: the only prior work on this path is a SELECT (the row is
        # read FOR UPDATE, not written), so this commits the audit row and releases the lock
        # on an order that is deliberately being left `pending_payment`. Same shape as the
        # failed-login case in `core/audit.py`, for the same reason.
        await _audit_payment(
            session,
            request,
            action="payment.declined",
            transaction_id=row.id,
            detail={
                "amount_cents": row.amount_cents,
                "currency": row.currency,
                "state_from": row.state,
                "state_to": row.state,
            },
            commit=True,
        )
        # The processor's own decline text is NEVER shown to a buyer: it is written for
        # merchants and reads like an accusation. The order stays recorded and unpaid.
        raise AppError(
            "PAYMENT_DECLINED",
            status=status.HTTP_402_PAYMENT_REQUIRED,
            message=(
                "That payment was declined. Your order is still held — try another card, "
                "or check the details and try again."
            ),
        )
    if outcome.amount_cents != row.amount_cents:
        # SEC-05 — the processor took an amount we did not record. This is the row a human
        # is meant to find, and the one an assessor asks about. `commit=True` for the same
        # reason as the decline above: the raise would otherwise discard it.
        await _audit_payment(
            session,
            request,
            action="payment.amount_mismatch",
            transaction_id=row.id,
            detail={
                "expected_cents": row.amount_cents,
                "charged_cents": outcome.amount_cents,
                "currency": row.currency,
                "path": "charge",
            },
            commit=True,
        )
        raise AppError(
            "PAYMENT_AMOUNT_MISMATCH",
            status=status.HTTP_409_CONFLICT,
            message="That payment did not match the order total. Nothing has been completed.",
        )

    # The goods leave the shelf HERE, in the same transaction that records the payment.
    # Before this, `paid` silently returned the stock: the row left `pending_payment` so it
    # stopped being a hold, and no column had ever moved (found live, 2026-08-02). The audit
    # row rides the same transaction — see `_mark_paid`.
    if not await _mark_paid(
        session,
        request,
        row,
        action="payment.charged",
        provider_ref=outcome.provider_ref,
        background=background,
    ):
        # Unreachable while the row lock is held across the charge — no other request can move
        # this row out of `pending_payment` in the meantime. Recorded rather than assumed,
        # because if it ever happens a card was charged for an order something else settled:
        # the same `payment.duplicate_charge` row and ERROR line as the hosted paths (DOD-3 M-1).
        await record_unsettled_charge(
            session,
            request,
            row,
            provider_ref=outcome.provider_ref,
            amount_cents=outcome.amount_cents,
            path="charge",
        )
    return {"state": row.state, "reference": outcome.provider_ref}
