"""The outbound mirror: enqueue seam + bounded-retry processor (ADR-0056 §2/§4,
EMAIL-00 AC-2/AC-3/AC-4/AC-7). Consent/reliability-critical; the why is spelled out.

THE TRIGGER POINT (AC-2). `enqueue_mirror` is the seam the `contacts` primitive calls
AFTER it has durably persisted the contact — it does NOT commit; it flushes into the
CALLER'S transaction, so the consent row + the mirror job are atomic with the contacts
write. If the contacts write rolls back, so does the mirror intent — there is no mirror of
a contact we did not keep, and no lost mirror of a contact we did keep. Consumers depend on
`contacts`; contacts depends on this seam; nothing depends on the ESP.

THE CONSENT GATE (AC-4). `enqueue_mirror` refuses to write a job without `consent=true`.
This is belt to the DB's suspenders (the job's NOT NULL FK to a consent row that is itself
CHECK-pinned `consent=true`): no consent record → no mirror, enforced twice.

RELIABILITY (AC-3). The processor (`process_due`) is EVENT-DRIVEN — invoked right after
enqueue and re-invoked on retry by a consumer trigger; there is NO polling/cron
(compute-restraint). A transient failure retries with exponential backoff, CAPPED at
`max_attempts`, then DEAD-LETTERS + audits. Every attempt writes an audit row. The
retry/dedupe state is the set of live (pending/retrying) jobs and is bounded by
terminal-state eviction from the partial-unique dedupe predicate.

HONESTY (AC-7). The result the consumer reads distinguishes pushed-pending from failed;
`sent` means "handed to the ESP, PENDING the user's confirmation" — never "subscribed".
"""

from __future__ import annotations

import hashlib
import hmac
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event

from . import credentials
from .models import EmailConsent, EmailMirrorJob
from .provider import (
    EmailProvider,
    ProviderTransientError,
    normalize_list_ref,
)

# Reliability envelope (AC-3). Small, capped — a wedged ESP must not spin and a signup
# flood must not become a self-inflicted quota-drain (ADR-0056 §4/§8).
MIRROR_MAX_ATTEMPTS = 5
_BACKOFF_BASE = timedelta(seconds=30)  # attempt n waits base * 2^(n-1), capped below
_BACKOFF_CAP = timedelta(hours=1)

# Label for the idempotency digest's derived key (domain-separated, AC-5 / F1 lesson).
_IDEMPOTENCY_LABEL = b"email-mirror-idempotency-v1"

_LIVE_STATES = frozenset({"pending", "retrying"})
_TERMINAL_STATES = frozenset({"sent", "failed", "dead_letter"})
# Legal edges only; anything else raises (an order/history is never silently rewritten).
_LEGAL_TRANSITIONS: dict[str, frozenset[str]] = {
    "pending": frozenset({"sent", "failed", "dead_letter", "retrying"}),
    "retrying": frozenset({"sent", "failed", "dead_letter"}),
    "sent": frozenset(),
    "failed": frozenset(),
    "dead_letter": frozenset(),
}


class ConsentRequired(ValueError):
    """enqueue_mirror was called without consent=true. The mirror is refused (AC-4)."""



# Merge fields are OUTBOUND PAYLOAD to a third party, and until BACKLOG-0130 the only producers
# were ours, so nothing bounded them. That was fine while the answer was "nobody sends any".
# Checkout now sends the buyer's name, and the day a producer takes a value from a public
# request this is the only thing standing between that request and an ESP's API.
#
# The bounds are deliberately small: merge fields are names and short labels, not content.
# Over-long values are TRUNCATED rather than refused, and extra keys are DROPPED rather than
# refused, because a consented signup must never be lost over a merge field — the same rule
# the Kit adapter already applies to unknown keys.
MAX_ATTR_KEYS = 12
MAX_ATTR_KEY_LEN = 64
MAX_ATTR_VALUE_LEN = 200


def sanitize_attrs(attrs: dict[str, str]) -> dict[str, str]:
    """A bounded, copied merge-field map: at most `MAX_ATTR_KEYS` keys, each key and value
    trimmed and capped, blank values dropped. Non-string values are coerced rather than
    raising — the caller is our own code, and losing the consent record to a TypeError would
    be the worse failure."""
    out: dict[str, str] = {}
    for key, value in (attrs or {}).items():
        if len(out) >= MAX_ATTR_KEYS:
            break
        k = str(key).strip()[:MAX_ATTR_KEY_LEN]
        v = str(value).strip()[:MAX_ATTR_VALUE_LEN] if value is not None else ""
        if k and v:
            out[k] = v
    return out


@dataclass(frozen=True)
class ConsentInput:
    """What a consumer hands the seam. `list_ref` is raw here (normalized at the seam);
    `occurred_at` defaults to now(UTC) when the consumer does not supply the exact moment."""

    tenant_id: str
    contact_ref: str
    email: str
    consent: bool
    consent_text: str
    consent_version: str
    provider: str
    list_ref: str
    source_surface: str
    occurred_at: datetime | None = None
    attrs: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class EnqueueResult:
    """The outcome of enqueuing (or deduping) a mirror intent."""

    job_id: uuid.UUID
    consent_id: uuid.UUID
    state: str
    deduped: bool


def _now() -> datetime:
    return datetime.now(UTC)


def compute_idempotency_key(tenant_id: str, list_ref: str, normalized_email: str) -> str:
    """Domain-separated digest of the mirror identity (AC-3/AC-5). Keyed under a labeled
    subkey of JWT_SECRET (never raw — the F1 lesson) so it is stable per instance (for
    dedupe) but not a bare, cross-purpose hash. Not a secret; the keying is defense in
    depth + one-key-one-purpose hygiene."""
    subkey = credentials.derive_subkey(_IDEMPOTENCY_LABEL)
    payload = f"{tenant_id}\x00{list_ref}\x00{normalized_email}".encode()
    return hmac.new(subkey, payload, hashlib.sha256).hexdigest()


def _backoff(attempts: int) -> datetime:
    """Next-due time after `attempts` failures — exponential, capped (AC-3)."""
    delay = min(_BACKOFF_BASE * (2 ** max(0, attempts - 1)), _BACKOFF_CAP)
    return _now() + delay


async def _transition(
    session: AsyncSession,
    job: EmailMirrorJob,
    to_state: str,
    *,
    detail: dict[str, object] | None = None,
) -> None:
    """The ONLY writer of `EmailMirrorJob.state`. Enforces the legal edge and audits it in
    the same session (a state change without its audit evidence is unrepresentable)."""
    if to_state not in _LEGAL_TRANSITIONS.get(job.state, frozenset()):
        raise ValueError(f"illegal mirror-job edge {job.state!r} -> {to_state!r}")
    job.state = to_state
    action = {
        "sent": "email.mirror.sent",
        "failed": "email.mirror.failed",
        "dead_letter": "email.mirror.dead_letter",
        "retrying": "email.mirror.retrying",
    }[to_state]
    await record_event(
        session,
        action=action,
        target_type="email_mirror_job",
        target_id=str(job.id),
        detail={**(detail or {}), "attempts": job.attempts, "provider": job.provider},
        commit=False,
    )


async def _find_live_job(
    session: AsyncSession, idempotency_key: str
) -> EmailMirrorJob | None:
    """An existing NON-terminal job for this subscriber+list (the dedupe read). The
    partial-unique index is the DB backstop; this is the app-path check that also holds on
    the SQLite test path (same split as ecom's replay guard)."""
    result = await session.execute(
        select(EmailMirrorJob).where(
            EmailMirrorJob.idempotency_key == idempotency_key,
            EmailMirrorJob.state.in_(tuple(_LIVE_STATES)),
        )
    )
    return result.scalars().first()


async def enqueue_mirror(session: AsyncSession, consent_in: ConsentInput) -> EnqueueResult:
    """Record consent + enqueue the outbound mirror job in the CALLER'S transaction
    (AC-2 — contacts writes first and durably, THEN calls this; we flush, we do NOT
    commit — `process_job` runs later on a FRESH session AFTER this txn commits).
    Refuses without consent (AC-4). Deduplicates a second live intent for the same
    (tenant, list_ref, email), whether it races us or precedes us (AC-3).

    CONCURRENCY (the TOCTOU fix): `_find_live_job` then insert is check-then-act — two
    simultaneous identical signups both pass the check, both insert, and the partial-
    unique index catches the loser. Because we run INSIDE the caller's (contacts)
    transaction, an UNCAUGHT IntegrityError here would abort that transaction and roll
    back the contacts write too — the double-signup would lose the contact, not just
    500. So the inserts run in a SAVEPOINT (`begin_nested`): on a unique violation we
    roll back ONLY our inserts (the caller's contacts write is untouched), refetch the
    winner's now-committed job, and return it as a dedupe. Same shape as E7's webhook
    replay guard — the DB uniqueness is the authority; the app degrades to idempotent."""
    if not consent_in.consent:
        # No consent record → no mirror. Refused before any row is written; the DB CHECK
        # + NOT NULL FK are the structural backstop.
        raise ConsentRequired("mirror requires consent=true")

    list_ref = normalize_list_ref(consent_in.list_ref)
    normalized_email = consent_in.email.strip().lower()
    idem = compute_idempotency_key(consent_in.tenant_id, list_ref, normalized_email)

    existing = await _find_live_job(session, idem)
    if existing is not None:
        # A live job already owns this subscriber+list (committed before we looked) — do
        # NOT write a second consent row or job. Idempotent.
        return EnqueueResult(
            job_id=existing.id,
            consent_id=existing.consent_id,
            state=existing.state,
            deduped=True,
        )

    consent = EmailConsent(
        tenant_id=consent_in.tenant_id,
        contact_ref=consent_in.contact_ref,
        email=consent_in.email,
        normalized_email=normalized_email,
        consent=True,
        consent_text=consent_in.consent_text,
        consent_version=consent_in.consent_version,
        provider=consent_in.provider,
        list_ref=list_ref,
        source_surface=consent_in.source_surface,
        occurred_at=consent_in.occurred_at or _now(),
    )
    job: EmailMirrorJob
    try:
        async with session.begin_nested():  # SAVEPOINT — scopes a unique-violation rollback
            session.add(consent)
            await session.flush()  # assign consent.id — the job's FK needs it (invariant order)
            job = EmailMirrorJob(
                consent_id=consent.id,
                tenant_id=consent_in.tenant_id,
                provider=consent_in.provider,
                list_ref=list_ref,
                normalized_email=normalized_email,
                idempotency_key=idem,
                pending_handoff=True,
                # Merge fields ride the job to the provider (email02), BOUNDED here — the one
                # place every producer passes through (BACKLOG-0130). `sanitize_attrs` copies,
                # so a caller mutating its own map after enqueue cannot change what we push.
                attrs=sanitize_attrs(consent_in.attrs),
                state="pending",
                attempts=0,
                max_attempts=MIRROR_MAX_ATTEMPTS,
                next_attempt_at=_now(),  # due now; processor runs event-driven next
            )
            session.add(job)
            await session.flush()  # the partial-unique index fires HERE on a race loser
    except IntegrityError:
        # A concurrent enqueue won the race; the savepoint rolled back our consent+job,
        # leaving the caller's contacts write intact. The winner has committed (the unique
        # index blocked us until it did), so refetch it and degrade to dedupe.
        winner = await _find_live_job(session, idem)
        if winner is None:
            # Not the dedupe race we guard — an unexpected constraint. Surface honestly.
            raise
        return EnqueueResult(
            job_id=winner.id, consent_id=winner.consent_id, state=winner.state, deduped=True
        )

    await record_event(
        session,
        action="email.consent.recorded",
        target_type="email_consent",
        target_id=str(consent.id),
        detail={
            "provider": consent_in.provider,
            "list_ref": list_ref,
            "source_surface": consent_in.source_surface,
            "consent_version": consent_in.consent_version,
        },
        commit=False,
    )
    await record_event(
        session,
        action="email.mirror.enqueued",
        target_type="email_mirror_job",
        target_id=str(job.id),
        detail={"provider": consent_in.provider, "list_ref": list_ref},
        commit=False,
    )
    return EnqueueResult(job_id=job.id, consent_id=consent.id, state="pending", deduped=False)


async def process_job(
    session: AsyncSession, provider: EmailProvider, job: EmailMirrorJob
) -> EmailMirrorJob:
    """Attempt ONE outbound push for a live job through the provider seam, advancing its
    state machine and auditing the attempt (AC-3/AC-7). A no-op if the job is terminal.

    SESSION CONTRACT (Cesar DOD-3 — load-bearing): `process_job` runs on its OWN session,
    AFTER the enqueue transaction has COMMITTED. It is NOT part of the contacts/enqueue
    unit of work: the enqueue flushes into the consumer's transaction and returns; the
    consumer commits (making the contact + consent + job durable); THEN — on a fresh
    session, event-driven — this processor runs and commits its OWN unit of work (a state
    change is durable independent of the consumer). Passing the SAME not-yet-committed
    session would let this method's commit publish a half-finished contacts write — never
    do it. The idempotency-key row is committed before we get here, so a retry re-reads a
    real job.

    Outcome mapping (see provider.py): accepted → sent; rejected → failed (permanent);
    deferred OR a transport error → retry with backoff, then dead_letter at the cap.
    NEVER paints a failed push as success (PQ-5)."""
    if job.state not in _LIVE_STATES:
        return job  # already terminal — nothing to do (idempotent re-invocation)

    job.attempts += 1
    audit: dict[str, object] = {"list_ref": job.list_ref, "attempt": job.attempts}

    try:
        # Merge fields now ride the job (email02, ECOM-FRESH-M1a2): F2a accepted `attrs` at
        # the seam with nowhere to store them and passed {} here; the Kit adapter consumes
        # them, so the column landed and this threads them through. An adapter drops keys its
        # provider does not model rather than forwarding whatever it was handed.
        result = await provider.subscribe(
            email=job.normalized_email, attrs=job.attrs, list_ref=job.list_ref
        )
    except credentials.EmailCredsNotConfigured:
        # NO CREDENTIAL FOR THIS PROVIDER. Before the database became the only store this was
        # nearly unreachable after deploy; now it is an ordinary operational state — a key
        # cleared in the editor, a `JWT_SECRET` rotation that invalidated the stored ciphertext,
        # a restore. Left unhandled it reproduced the exact silent loss this primitive exists to
        # prevent: the visitor was told "check your inbox", the exception escaped past the audit
        # write, the session rolled back, and the job sat `pending` with attempts=0, no recorded
        # error and no retry — indistinguishable from a job that had never been tried.
        #
        # So it is recorded honestly and the job is left LIVE and retryable. The attempt is NOT
        # counted against the retry budget: that budget exists for a flaky provider, and burning
        # it on a configuration problem would dead-letter consented subscribers for something an
        # operator can still fix. `router.flush_pending_for` re-drives these the moment a key is
        # installed — event-driven, no sweeper (compute-restraint holds).
        job.attempts -= 1
        job.last_result = "not_configured"
        job.last_error = "EmailCredsNotConfigured"
        audit.update(result="not_configured", error=job.last_error)
        await record_event(
            session,
            action="email.mirror.attempt",
            target_type="email_mirror_job",
            target_id=str(job.id),
            detail=audit,
            commit=False,
        )
        await session.commit()
        return job
    except ProviderTransientError as exc:
        # Transport failure — the request got no answer. Retry within the cap, else give up.
        job.last_error = type(exc).__name__
        job.last_result = "transient_error"
        audit.update(result="transient_error", error=job.last_error)
        await _retry_or_dead_letter(session, job, audit)
    else:
        job.provider_ref = result.provider_ref
        job.last_result = result.outcome
        job.last_error = None
        audit.update(result=result.outcome, provider_ref=result.provider_ref)
        if result.outcome == "accepted":
            await _transition(session, job, "sent", detail=audit)
        elif result.outcome == "rejected":
            await _transition(session, job, "failed", detail=audit)  # permanent no
        else:  # deferred — the ESP said "not now"; treat as transient.
            await _retry_or_dead_letter(session, job, audit)

    # EVERY attempt writes its own audit row (AC-3), on every path — the difference
    # between "we synced" and "we think we synced". Terminal edges add their own audit
    # on top (via _transition); a retrying reschedule is captured here even when it is
    # not a state EDGE.
    await record_event(
        session,
        action="email.mirror.attempt",
        target_type="email_mirror_job",
        target_id=str(job.id),
        detail=audit,
        commit=False,
    )
    await session.commit()
    return job


async def _retry_or_dead_letter(
    session: AsyncSession, job: EmailMirrorJob, detail: dict[str, object]
) -> None:
    """Schedule the next bounded retry, or dead-letter when the cap is spent (AC-3)."""
    if job.attempts >= job.max_attempts:
        await _transition(
            session, job, "dead_letter", detail={**detail, "gave_up_after": job.attempts}
        )
        return
    job.next_attempt_at = _backoff(job.attempts)
    if job.state != "retrying":
        await _transition(session, job, "retrying", detail=detail)
    # else: already retrying — a further transient failure just reschedules; not a new edge.
