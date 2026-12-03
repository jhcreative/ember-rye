"""Payment-script evidence — the recording rules, retention, dispositions and the export.

ECOM-FRESH-M6a. Security-critical, so the why is spelled out per the pedagogical-comments
standard, and Orly's settled decisions (2026-08-03) are cited where they bind.

WHY THIS IS A MODULE AND NOT MORE OF `router.py`. Every rule here is a rule an assessor may
ask us to demonstrate — the rollup grain, the cap, the retention window, which disposition
moves are legal. Rules embedded in request handlers are testable only through HTTP; here they
are ordinary functions with ordinary tests, which is what makes AC-M6a's evidence bar
reachable at all.

WHAT THIS DOES NOT DO, stated because the gap is permanent and not a to-do. This records
detection; it does not prevent anything. A script that already owns the payment page can
suppress its own report, because it runs in the same document (threat model T-P2). M6a makes
the record durable and queryable. It does not change that residual, and no wording produced
here may read as though it did.
"""

from __future__ import annotations

import hashlib
import os
import re
from collections.abc import Iterable, Sequence
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from .models_evidence import (
    EcomScriptEvidenceMeta,
    EcomScriptException,
    EcomScriptExceptionNote,
    EcomScriptObservation,
)

# Orly's D1. Twelve months is what Requirement 10.5.1 asks of audit history; the thirteenth
# is slack, so "the last twelve months" is covered in full no matter what day of the month
# the question is asked. Twelve exactly loses the front of the window every single day.
DEFAULT_RETENTION_DAYS = 396  # 13 months × ~30.5, rounded to a whole number of days

# Orly's D5. The reporting endpoint is ANONYMOUS and now INSERTS: nothing bounds how many
# DISTINCT origins a hostile caller can invent across requests, and unbounded rows in a table
# on a 4 GB VPS is a slow outage reachable from the public internet with no credential.
MAX_DISTINCT_EXCEPTIONS = 500

# BACKLOG-0536. An http(s) origin and NOTHING else: no path, no whitespace, no control
# character. The report endpoint is anonymous, so a reported value is stored only in this
# shape and no longer than an origin can be (`https://`, a 253-character host, `:65535`).
# Anything else would let a caller write sentences into the evidence an assessor is handed.
ORIGIN_SHAPE = re.compile(r"https?://[A-Za-z0-9.-]+(?::\d{1,5})?")
MAX_ORIGIN_LENGTH = len("https://") + 253 + len(":65535")


def is_origin(value: object) -> bool:
    """True for an origin-shaped string of an origin's length. The gate before any store."""
    return (
        isinstance(value, str)
        and len(value) <= MAX_ORIGIN_LENGTH
        and ORIGIN_SHAPE.fullmatch(value) is not None
    )


def printable_origin(value: str) -> str:
    """A stored origin as the export prints it: as is when origin-shaped, escaped otherwise.

    The shape check runs at the report endpoint, so new rows are always origins. A row stored
    before BACKLOG-0536 (or by any other path) is printed escaped and marked, so no stored
    value can add a line to the evidence document.
    """
    if is_origin(value):
        return value
    return "<unshaped: " + value[:80].encode("unicode_escape").decode("ascii") + ">"


OPEN_STATES = ("open", "investigating")
RESOLVED_STATES = ("resolved_authorised", "resolved_removed", "accepted_risk")
ALL_STATES = OPEN_STATES + RESOLVED_STATES

# Orly's D2. Every legal move, and nothing else. Notably absent: any edge INTO a deleted
# state, because there is none — an operator moves an exception's state and annotates it,
# and can never make it go away. That absence is the control.
TRANSITIONS: dict[str, tuple[str, ...]] = {
    "open": ("investigating", "resolved_authorised", "resolved_removed", "accepted_risk"),
    "investigating": ("resolved_authorised", "resolved_removed", "accepted_risk", "open"),
    # A resolved exception can be reopened by a human as well as by a fresh sighting.
    "resolved_authorised": ("open", "investigating"),
    "resolved_removed": ("open", "investigating"),
    "accepted_risk": ("open", "investigating", "resolved_authorised", "resolved_removed"),
}


class DispositionRefused(Exception):
    """A disposition the rules do not permit. Carries the reason a human needs to read."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def retention_days() -> int:
    """The observation retention window, in days. Configurable, defaulted, and DISPLAYED.

    AC-M6a.07 requires the window be visible in the UI rather than buried here — a retention
    policy an operator cannot read is one they cannot defend to an assessor.
    """
    raw = os.environ.get("ECOM_EVIDENCE_RETENTION_DAYS", "").strip()
    if not raw:
        return DEFAULT_RETENTION_DAYS
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_RETENTION_DAYS
    # A zero or negative window would mean "delete everything on every sweep", which is a
    # misconfiguration that destroys evidence silently. Refuse it and keep the default.
    return value if value > 0 else DEFAULT_RETENTION_DAYS


def classify(
    reported: Iterable[str], *, declared: set[str], own_hosts: set[str]
) -> tuple[list[str], list[str]]:
    """Split reported origins into (authorised, unauthorised). The SERVER's verdict.

    AC-M6a.03 — the allowlist is rebuilt from the installed provider's own declaration at the
    moment of the report. Nothing a client sends can change what counts as authorised, because
    a page tampered with badly enough to lie about its allowlist would otherwise be trusted to
    grade itself.

    OUR OWN ORIGIN IS MATCHED BY HOST, NOT BY FULL ORIGIN, and this is not a nicety. The app
    sits behind Caddy, which terminates TLS, so the app sees `http://` while the browser
    reports `https://`. Comparing full origins flagged the site's own scripts on EVERY
    legitimate checkout — a control that cries wolf every time is worse than no control,
    because it teaches whoever reads it to stop looking. Found live 2026-08-02.
    """
    from urllib.parse import urlparse

    def _is_ours(origin: str) -> bool:
        try:
            return (urlparse(origin).hostname or "") in own_hosts
        except ValueError:
            return False

    authorised: list[str] = []
    unauthorised: list[str] = []
    # Deduplicated per report: a page that loads four scripts from one CDN is ONE observation
    # of that origin, not four. Counting them separately would inflate the evidence with a
    # number that describes our page's structure rather than anything an assessor asked about.
    for origin in dict.fromkeys(o for o in reported if isinstance(o, str) and o):
        if origin in declared or _is_ours(origin):
            authorised.append(origin)
        else:
            unauthorised.append(origin)
    return authorised, unauthorised


async def _bump_observation(
    session: AsyncSession, *, tenant: str, origin: str, authorized: bool, now: datetime
) -> None:
    """Count today's sighting of one origin — updating, never appending (AC-M6a.02).

    The reporting endpoint is on the buy flow. An insert per payment step would be a
    self-inflicted load problem on precisely the page that must not get slower, and a busy
    shop would fill its disk proving that nothing had changed.
    """
    today = now.astimezone(UTC).date()
    row = (
        await session.execute(
            select(EcomScriptObservation).where(
                EcomScriptObservation.tenant_id == tenant,
                EcomScriptObservation.origin == origin,
                EcomScriptObservation.observed_on == today,
            )
        )
    ).scalar_one_or_none()

    if row is None:
        session.add(
            EcomScriptObservation(
                tenant_id=tenant,
                origin=origin,
                observed_on=today,
                authorized=authorized,
                observations=1,
                first_seen_at=now,
                last_seen_at=now,
            )
        )
        return

    row.observations += 1
    row.last_seen_at = now
    # An origin can change side within a day — a provider adds a CDN to its declaration, or
    # the processor is reconfigured. The SERVER's latest verdict wins, because a stale
    # `authorized` would mean the export disagrees with the inventory printed beside it.
    row.authorized = authorized


async def _touch_exception(
    session: AsyncSession, *, tenant: str, origin: str, now: datetime
) -> bool:
    """Open or re-touch the exception for one unauthorised origin. True if a NEW row was made.

    `resolved_removed` REOPENS AUTOMATICALLY (Orly D2). A resolved exception that stays
    resolved while the script comes back is worse than no state at all: it reads as handled
    while the thing it described is live again. `resolved_authorised` does NOT reopen — the
    origin is in the adapter's declaration by then, so it would not reach this function.
    """
    row = (
        await session.execute(
            select(EcomScriptException).where(
                EcomScriptException.tenant_id == tenant,
                EcomScriptException.origin == origin,
            )
        )
    ).scalar_one_or_none()

    if row is None:
        session.add(
            EcomScriptException(
                tenant_id=tenant,
                origin=origin,
                state="open",
                first_seen_at=now,
                last_seen_at=now,
            )
        )
        return True

    row.last_seen_at = now
    if row.state == "resolved_removed":
        row.state = "open"
        row.reopened_count += 1
        session.add(
            EcomScriptExceptionNote(
                exception_id=row.id,
                tenant_id=tenant,
                # Not a person. Attributing an automatic reopen to whoever last touched the
                # row would put words in their mouth in an evidence table.
                author="system",
                body="Reopened automatically: this origin was observed again after being "
                "recorded as removed.",
                state_from="resolved_removed",
                state_to="open",
            )
        )
    return False


async def get_meta(session: AsyncSession, tenant: str) -> EcomScriptEvidenceMeta:
    """The tenant's evidence counters, created on first need."""
    row = await session.get(EcomScriptEvidenceMeta, tenant)
    if row is None:
        row = EcomScriptEvidenceMeta(tenant_id=tenant, overflow_count=0)
        session.add(row)
        await session.flush()
    return row


async def record_report(
    session: AsyncSession,
    *,
    tenant: str,
    authorised: Sequence[str],
    unauthorised: Sequence[str],
    now: datetime | None = None,
) -> None:
    """Persist one report. The whole of AC-M6a.01, .02 and .10.

    AUTHORISED OBSERVATIONS ARE RECORDED TOO, and that is the point of the story. Recording
    only exceptions leaves an empty result ambiguous between "nothing changed", "no traffic"
    and "someone suppressed the reporter", and an assessor finds that faster than anything
    else. A count of authorised observations over a period is what makes silence mean
    something.

    THE CAP APPLIES ONLY TO UNAUTHORISED ORIGINS (Orly D5). The authorised set is fixed by
    the installed adapter's declaration, so no caller can grow it — capping it would only
    lose real evidence. The unauthorised set is whatever an anonymous caller invents, which
    is why it is bounded and why the overflow is COUNTED rather than dropped: a silent cap
    produces a report that reads "we saw 500 problems" when the truth is "we stopped
    counting" (AC-M6a.10).
    """
    now = now or datetime.now(UTC)

    for origin in authorised:
        await _bump_observation(session, tenant=tenant, origin=origin, authorized=True, now=now)

    if not unauthorised:
        return

    distinct = (
        (
            await session.execute(
                select(EcomScriptException.id).where(EcomScriptException.tenant_id == tenant)
            )
        )
        .scalars()
        .all()
    )
    remaining = MAX_DISTINCT_EXCEPTIONS - len(distinct)
    overflowed = 0

    for origin in unauthorised:
        existing = (
            await session.execute(
                select(EcomScriptException.id).where(
                    EcomScriptException.tenant_id == tenant,
                    EcomScriptException.origin == origin,
                )
            )
        ).scalar_one_or_none()

        # An origin we ALREADY track is never subject to the cap — it costs no new row, and
        # refusing to update it would blind us to the one thing the cap is protecting.
        if existing is None and remaining <= 0:
            overflowed += 1
            continue

        created = await _touch_exception(session, tenant=tenant, origin=origin, now=now)
        if created:
            remaining -= 1
        await _bump_observation(session, tenant=tenant, origin=origin, authorized=False, now=now)

    if overflowed:
        meta = await get_meta(session, tenant)
        meta.overflow_count += overflowed
        meta.overflow_first_at = meta.overflow_first_at or now
        meta.overflow_last_at = now


async def sweep_retention(
    session: AsyncSession, *, tenant: str, now: datetime | None = None
) -> int:
    """Delete observations past the window. Returns how many rows went (AC-M6a.07).

    EXCEPTIONS AND THEIR NOTES ARE NEVER PURGED, and that asymmetry is Orly's D1. An
    observation is a count; an exception carrying a disposition is the record of what we did
    about a problem, and deleting that on a timer destroys the answer to the only question an
    assessor asks about it.
    """
    now = now or datetime.now(UTC)
    cutoff = now.astimezone(UTC).date() - timedelta(days=retention_days())
    result = await session.execute(
        delete(EcomScriptObservation).where(
            EcomScriptObservation.tenant_id == tenant,
            EcomScriptObservation.observed_on < cutoff,
        )
    )
    # `rowcount` is a CursorResult attribute; the async wrapper's static type is the wider
    # `Result`, which does not declare it. The DELETE always yields a cursor result.
    return int(getattr(result, "rowcount", 0) or 0)


async def apply_disposition(
    session: AsyncSession,
    *,
    exception: EcomScriptException,
    to_state: str,
    note: str,
    author: str,
    review_date: date | None,
    declared: set[str],
) -> EcomScriptExceptionNote:
    """Move an exception's state and append a note. Every rule in Orly's D2, server-side.

    THE UI IS NOT ALLOWED TO BE THE ONLY THING ENFORCING ANY OF THIS (AC-M6b.05). A rule that
    lives only in a form is a rule anyone with `curl` can ignore, and the entire value of this
    table is that its contents are trustworthy.

    `resolved_authorised` REQUIRES THE ORIGIN TO BE IN THE ADAPTER'S DECLARATION. Without that
    guard the state becomes a way to wave an origin through without allowing it — the operator
    marks it fine, the allowlist never learns about it, and the inventory printed for the
    assessor quietly stops describing the page. If it belongs, the fix is the allowlist, and
    the disposition follows.

    A NOTE IS ALWAYS REQUIRED. "What did you do about this one?" is the question, and a bare
    state change is not an answer.
    """
    if to_state not in ALL_STATES:
        raise DispositionRefused("INVALID_STATE", f"{to_state!r} is not a disposition state.")

    from_state = exception.state
    if to_state == from_state:
        raise DispositionRefused("NO_CHANGE", "That exception is already in that state.")
    if to_state not in TRANSITIONS.get(from_state, ()):
        raise DispositionRefused(
            "INVALID_TRANSITION",
            f"An exception cannot move from {from_state!r} to {to_state!r}.",
        )

    body = note.strip()
    if not body:
        raise DispositionRefused(
            "NOTE_REQUIRED",
            "A disposition needs a note — an assessor asks what was done, not what it was set to.",
        )

    if to_state == "resolved_authorised" and exception.origin not in declared:
        raise DispositionRefused(
            "ORIGIN_NOT_DECLARED",
            "That origin is not in the installed processor's declared allowlist, so it cannot "
            "be recorded as authorised. Allow it first — otherwise the inventory stops "
            "describing the page.",
        )

    if to_state == "accepted_risk" and review_date is None:
        raise DispositionRefused(
            "REVIEW_DATE_REQUIRED",
            "An accepted risk needs a review date. There is no permanent acceptance.",
        )

    exception.state = to_state
    # The review date belongs to `accepted_risk` and to nothing else. Leaving a stale one
    # behind would show a review pending on an exception nobody is reviewing (PQ-5).
    exception.review_date = review_date if to_state == "accepted_risk" else None

    entry = EcomScriptExceptionNote(
        exception_id=exception.id,
        tenant_id=exception.tenant_id,
        author=author,
        body=body,
        state_from=from_state,
        state_to=to_state,
    )
    session.add(entry)
    return entry


# ── The export (AC-M6a.06, Orly D3) ──────────────────────────────────────────────────

_DIGEST_SEPARATOR = "-" * 78

_NOT_AN_ATTESTATION = (
    "This document is EVIDENCE, not an attestation. It does not state or imply that this "
    "instance is PCI DSS compliant, that any requirement is met, or that any SAQ level "
    "applies. Determining the applicable SAQ level is the acquirer's; the attestation and "
    "the quarterly ASV scan remain the merchant's own."
)

# Orly's D4, verbatim in the document. A report titled as payment-page monitoring evidence
# that silently covers only half of 11.6.1 misleads the person relying on it — and that
# person is the client signing something.
_HEADER_GAP = (
    "SCOPE LIMIT: this report covers scripts executing on the payment page. HTTP response "
    "header monitoring is NOT covered."
)

# The honest limit, carried into the document so nobody reads more into a quiet report than
# is there (threat model T-P2).
_DETECTION_LIMIT = (
    "LIMIT OF THE MECHANISM: the check runs in the payment page itself, so a script that has "
    "already compromised that page can suppress its own report. This detects the ordinary "
    "cases — a mis-added tag, a provider changing its CDN, an injection that did not think to "
    "hide. It is not a defence against an attacker who owns the page."
)


def build_export_body(
    *,
    site: str,
    start: date,
    end: date,
    inventory: Sequence[tuple[str, str]],
    observations: Sequence[EcomScriptObservation],
    exceptions: Sequence[tuple[EcomScriptException, Sequence[EcomScriptExceptionNote]]],
    overflow_count: int,
    retention: int,
) -> str:
    """Render the evidence body — the bytes the digest covers.

    DETERMINISTIC BY CONSTRUCTION, because AC-M6a.06 requires a re-run over the same range to
    reproduce the same digest. Nothing here reads a clock and every sequence is sorted, so the
    only thing that can change the output is the data.

    WHY `generated_at` AND THE OPERATOR ARE NOT IN THIS STRING. A document cannot contain its
    own digest, and a document containing a timestamp cannot reproduce a digest. So the body
    is the evidence and the header is the provenance: the header carries `generated_at`, the
    operator and the digest OF THIS BODY, and the body below the separator is hashed exactly
    as emitted. That satisfies Orly's D3 — the digest covers bytes the recipient can see and
    re-hash themselves, not a pre-render structure that was then formatted into something
    else, which she rightly called theatre.
    """
    lines: list[str] = []
    add = lines.append

    add(f"Site: {site}")
    add(f"Period: {start.isoformat()} to {end.isoformat()}")
    add(f"Observation retention: {retention} days")
    add("")
    add(_HEADER_GAP)
    add("")
    add(_DETECTION_LIMIT)
    add("")
    add(_NOT_AN_ATTESTATION)
    add("")

    add("== 1. Authorised script inventory (6.4.3) ==")
    add("")
    if not inventory:
        # Not "none found" — an empty inventory means no processor is installed, and saying so
        # is the difference between a fact and an implication.
        add("No payment processor is installed, so no third-party script origin is authorised.")
    else:
        for origin, justification in sorted(inventory):
            add(f"  {origin}")
            add(f"      justification: {justification}")
    add("")

    add("== 2. Observation history (11.6.1) ==")
    add("")
    if not observations:
        # AC-M6a.09. An empty table with a tidy header reads as a clean bill of health; this
        # says what is actually true, which is that we do not know.
        add(
            "No observations recorded in this period. This means the check has not run — a "
            "shop with no traffic reaches no payment step — NOT that no change was detected."
        )
    else:
        add("  date        status         origin                                    count")
        for row in sorted(observations, key=lambda r: (r.observed_on, r.origin)):
            status = "authorised" if row.authorized else "UNAUTHORISED"
            add(
                f"  {row.observed_on.isoformat()}  {status:<13}  "
                f"{printable_origin(row.origin):<40}  {row.observations}"
            )
        total = sum(r.observations for r in observations)
        days = len({r.observed_on for r in observations})
        add("")
        add(f"  {total} observations across {days} day(s) on which the check ran.")
    add("")

    add("== 3. Exceptions and dispositions ==")
    add("")
    if not exceptions:
        add("No unauthorised script origin has been observed.")
    else:
        for exc, notes in sorted(exceptions, key=lambda pair: pair[0].origin):
            add(f"  {printable_origin(exc.origin)}")
            add(f"      state: {exc.state}")
            add(f"      first seen: {exc.first_seen_at.date().isoformat()}")
            add(f"      last seen:  {exc.last_seen_at.date().isoformat()}")
            if exc.review_date is not None:
                add(f"      review by:  {exc.review_date.isoformat()}")
            if exc.reopened_count:
                add(f"      reopened {exc.reopened_count} time(s) after being recorded as removed")
            if not notes:
                add("      (no disposition recorded)")
            for note in sorted(notes, key=lambda n: n.created_at):
                stamp = note.created_at.date().isoformat()
                add(f"      [{stamp}] {note.author}: {note.state_from} -> {note.state_to}")
                add(f"          {note.body}")
            add("")

    if overflow_count:
        add("== 4. Recording limit reached ==")
        add("")
        # AC-M6a.10 — never silent. Without this the section above reads as the complete set.
        add(
            f"  {overflow_count} further unauthorised origin sighting(s) were NOT recorded in "
            f"detail, because this instance reached its cap of {MAX_DISTINCT_EXCEPTIONS} "
            "distinct unauthorised origins."
        )
        add(
            "  The list above is therefore INCOMPLETE. Reaching this cap means the shop is "
            "either under attack or badly misconfigured; both need investigation."
        )
        add("")

    return "\n".join(lines).rstrip() + "\n"


def digest_of(body: str) -> str:
    """SHA-256 over the emitted body bytes (Orly D3)."""
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def render_export(*, body: str, generated_at: datetime, operator: str) -> tuple[str, str]:
    """Wrap the body in its provenance header. Returns (document, digest).

    The digest covers everything below the separator line, and the header says so — so the
    recipient can verify it with `tail -n +N file | sha256sum` and no special tooling. An
    evidence digest a recipient cannot independently reproduce is decoration.
    """
    checksum = digest_of(body)
    header = [
        "PAYMENT PAGE SCRIPT EVIDENCE",
        "",
        f"Generated at: {generated_at.astimezone(UTC).isoformat()}",
        f"Generated by: {operator}",
        f"Body SHA-256: {checksum}",
        "",
        "The digest above covers every byte below the following line, exactly as emitted.",
        _DIGEST_SEPARATOR,
    ]
    return "\n".join(header) + "\n" + body, checksum
