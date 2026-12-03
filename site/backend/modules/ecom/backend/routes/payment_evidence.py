"""Payment-script evidence, the read + disposition surface (ECOM-FRESH-M6a).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Request, status

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.errors import AppError
from core.request_context import client_ip, request_id_of

from .. import evidence
from ..models_evidence import (
    EcomScriptEvidenceMeta,
    EcomScriptException,
    EcomScriptExceptionNote,
    EcomScriptObservation,
)
from ._common import _EDITOR_DEP, _SESSION_DEP, _TENANT, _env_site_domain
from .inpage_payment import _script_allowlist, _script_inventory

router = APIRouter()

# ── Payment-script evidence, the read + disposition surface (ECOM-FRESH-M6a) ──────────
#
# EDITOR-GATED, ALL OF IT (AC-M6a.11). These routes describe the site's payment surface and
# its unresolved exceptions — a map of what executes where money is taken, plus a list of the
# things we have not yet explained. That is reconnaissance for anyone else. The REPORT
# endpoint above stays anonymous, because it is called from the buyer's payment step and has
# no session to present.
#
# NOTHING HERE CLAIMS COMPLIANCE (AC-M6a.08). No field asserts that this instance is PCI
# compliant, that 6.4.3 or 11.6.1 is met, or that an SAQ level applies. The client's
# attestation is the client's, the ASV scan is procured externally, and a screen implying
# otherwise would stop them doing something they still have to do (PQ-5).

# ── Payment-script evidence, the read + disposition surface (ECOM-FRESH-M6a) ──────────
#
# EDITOR-GATED, ALL OF IT (AC-M6a.11). These routes describe the site's payment surface and
# its unresolved exceptions — a map of what executes where money is taken, plus a list of the
# things we have not yet explained. That is reconnaissance for anyone else. The REPORT
# endpoint above stays anonymous, because it is called from the buyer's payment step and has
# no session to present.
#
# NOTHING HERE CLAIMS COMPLIANCE (AC-M6a.08). No field asserts that this instance is PCI
# compliant, that 6.4.3 or 11.6.1 is met, or that an SAQ level applies. The client's
# attestation is the client's, the ASV scan is procured externally, and a screen implying
# otherwise would stop them doing something they still have to do (PQ-5).


class EvidenceSummaryOut(BaseModel):
    """The at-a-glance four, for M6b's Commerce-tab panel. Nothing that needs a table."""

    authorised_origin_count: int
    last_observation_on: date | None
    open_exception_count: int
    retention_days: int
    overflow_count: int
    # Distinct from `last_observation_on is None` for the reader's sake: AC-M6a.09 wants a
    # surface that says "no observations recorded yet" rather than rendering emptiness as
    # health, and a boolean the UI can branch on is how that stays a decision and not a guess.
    has_ever_run: bool


class InventoryEntryOut(BaseModel):
    origin: str
    justification: str


class ObservationOut(BaseModel):
    observed_on: date
    origin: str
    authorized: bool
    observations: int


class ExceptionNoteOut(BaseModel):
    author: str
    body: str
    state_from: str
    state_to: str
    created_at: datetime


class ExceptionOut(BaseModel):
    id: uuid.UUID
    origin: str
    state: str
    review_date: date | None
    first_seen_at: datetime
    last_seen_at: datetime
    reopened_count: int
    notes: list[ExceptionNoteOut]
    # What the server will actually accept next, so M6b renders only legal moves — and so the
    # rules stay in one place rather than being re-implemented in a form (AC-M6b.05).
    allowed_transitions: list[str]


class DispositionIn(BaseModel):
    """A disposition move. Every rule is re-checked server-side; this only shapes the input."""

    model_config = ConfigDict(extra="forbid")

    state: str
    note: str = Field(min_length=1, max_length=2000)
    review_date: date | None = None


class ExportOut(BaseModel):
    document: str
    digest: str
    generated_at: datetime


def _exception_out(
    row: EcomScriptException, notes: Sequence[EcomScriptExceptionNote]
) -> ExceptionOut:
    return ExceptionOut(
        id=row.id,
        origin=row.origin,
        state=row.state,
        review_date=row.review_date,
        first_seen_at=row.first_seen_at,
        last_seen_at=row.last_seen_at,
        reopened_count=row.reopened_count,
        notes=[
            ExceptionNoteOut(
                author=n.author,
                body=n.body,
                state_from=n.state_from,
                state_to=n.state_to,
                created_at=n.created_at,
            )
            for n in sorted(notes, key=lambda n: n.created_at)
        ],
        allowed_transitions=list(evidence.TRANSITIONS.get(row.state, ())),
    )


async def _notes_by_exception(
    session: AsyncSession, exception_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, list[EcomScriptExceptionNote]]:
    """All notes for a set of exceptions, in one query rather than one per row."""
    if not exception_ids:
        return {}
    rows = (
        (
            await session.execute(
                select(EcomScriptExceptionNote).where(
                    EcomScriptExceptionNote.tenant_id == _TENANT,
                    EcomScriptExceptionNote.exception_id.in_(exception_ids),
                )
            )
        )
        .scalars()
        .all()
    )
    grouped: dict[uuid.UUID, list[EcomScriptExceptionNote]] = {}
    for note in rows:
        grouped.setdefault(note.exception_id, []).append(note)
    return grouped


@router.get("/payments/evidence/summary", response_model=EvidenceSummaryOut)
async def read_evidence_summary(
    request: Request,
    _claims: dict[str, Any] = _EDITOR_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> EvidenceSummaryOut:
    """The four figures M6b's panel shows. Anything needing a table has its own route (PQ-2)."""
    declared, own_hosts = _script_allowlist(request)

    last_on = (
        await session.execute(
            select(func.max(EcomScriptObservation.observed_on)).where(
                EcomScriptObservation.tenant_id == _TENANT
            )
        )
    ).scalar_one_or_none()

    open_count = (
        await session.execute(
            select(func.count())
            .select_from(EcomScriptException)
            .where(
                EcomScriptException.tenant_id == _TENANT,
                EcomScriptException.state.in_(evidence.OPEN_STATES),
            )
        )
    ).scalar_one()

    meta = await session.get(EcomScriptEvidenceMeta, _TENANT)

    return EvidenceSummaryOut(
        authorised_origin_count=len(declared) + len(own_hosts),
        last_observation_on=last_on,
        open_exception_count=int(open_count or 0),
        retention_days=evidence.retention_days(),
        overflow_count=meta.overflow_count if meta else 0,
        has_ever_run=last_on is not None,
    )


@router.get("/payments/evidence/inventory", response_model=list[InventoryEntryOut])
async def read_evidence_inventory(
    request: Request,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> list[InventoryEntryOut]:
    """The 6.4.3 inventory — every authorised origin, and why it is authorised."""
    return [
        InventoryEntryOut(origin=origin, justification=justification)
        for origin, justification in _script_inventory(request)
    ]


@router.get("/payments/evidence/observations", response_model=list[ObservationOut])
async def read_evidence_observations(
    start: date | None = None,
    end: date | None = None,
    _claims: dict[str, Any] = _EDITOR_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> list[ObservationOut]:
    """The daily rollups over a range. Defaults to the full retention window."""
    end = end or datetime.now(UTC).date()
    start = start or (end - timedelta(days=evidence.retention_days()))
    rows = (
        (
            await session.execute(
                select(EcomScriptObservation)
                .where(
                    EcomScriptObservation.tenant_id == _TENANT,
                    EcomScriptObservation.observed_on >= start,
                    EcomScriptObservation.observed_on <= end,
                )
                .order_by(EcomScriptObservation.observed_on.desc(), EcomScriptObservation.origin)
            )
        )
        .scalars()
        .all()
    )
    return [
        ObservationOut(
            observed_on=r.observed_on,
            origin=r.origin,
            authorized=r.authorized,
            observations=r.observations,
        )
        for r in rows
    ]


@router.get("/payments/evidence/exceptions", response_model=list[ExceptionOut])
async def read_evidence_exceptions(
    _claims: dict[str, Any] = _EDITOR_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> list[ExceptionOut]:
    """Every unauthorised origin ever seen, with its disposition history.

    NOT filtered to the open ones by default. A resolved exception is evidence that something
    was dealt with, which is exactly what an assessor asks to see — hiding it would leave the
    surface looking as though nothing had ever happened here.
    """
    rows = (
        (
            await session.execute(
                select(EcomScriptException)
                .where(EcomScriptException.tenant_id == _TENANT)
                .order_by(EcomScriptException.last_seen_at.desc())
            )
        )
        .scalars()
        .all()
    )
    notes = await _notes_by_exception(session, [r.id for r in rows])
    return [_exception_out(r, notes.get(r.id, [])) for r in rows]


@router.patch("/payments/evidence/exceptions/{exception_id}", response_model=ExceptionOut)
async def disposition_evidence_exception(
    exception_id: uuid.UUID,
    payload: DispositionIn,
    request: Request,
    claims: dict[str, Any] = _EDITOR_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> ExceptionOut:
    """Move an exception's state and append a note (AC-M6a.05).

    THE RULES ARE ENFORCED HERE, not in the form. `evidence.apply_disposition` re-checks the
    transition, the note, the review date and the allowlist guard, because a rule that lives
    only in a UI is a rule anyone with `curl` can ignore — and the entire value of this table
    is that what it says can be trusted.

    THE NOTE IS APPENDED, NEVER EDITED, and there is deliberately no delete route. An operator
    who can remove an inconvenient exception has a report that says what the operator wants.
    """
    row = await session.get(EcomScriptException, exception_id)
    if row is None or row.tenant_id != _TENANT:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)

    declared, _own = _script_allowlist(request)
    author = str(claims.get("sub") or "unknown")
    # Captured BEFORE the move, because `apply_disposition` mutates `row.state` in place and
    # the audit row below wants both ends of the transition.
    from_state = row.state
    try:
        await evidence.apply_disposition(
            session,
            exception=row,
            to_state=payload.state,
            note=payload.note,
            author=author,
            review_date=payload.review_date,
            declared=declared,
        )
    except evidence.DispositionRefused as exc:
        # 409, not 422: the body is well-formed and the refusal is about the exception's
        # current state, which the operator can act on. A validation error would send them
        # looking at their own typing.
        raise AppError(exc.code, status=status.HTTP_409_CONFLICT, message=exc.message) from exc

    await session.commit()

    # SEC-05's table, but NOT its `_audit_payment` helper, and the difference matters.
    # That helper hardcodes `actor=None` because a buyer has no session — correct there, and
    # wrong here: a disposition is a named person's judgement about the payment surface, and
    # WHO made it is the whole reason Requirement 10 wants the row. Caught on the instance
    # truth-pass, 2026-08-03, where the row came back with an empty actor.
    #
    # `target_type` is the exception, not a transaction. There is no order involved.
    await record_event(
        session,
        action="payment.script_exception_dispositioned",
        actor=author,
        actor_ip=client_ip(request) or None,
        target_type="script_exception",
        target_id=str(row.id),
        request_id=request_id_of(request),
        detail={"origin": row.origin, "state_from": from_state, "state_to": row.state},
        commit=True,
    )

    notes = await _notes_by_exception(session, [row.id])
    return _exception_out(row, notes.get(row.id, []))


@router.post("/payments/evidence/export", response_model=ExportOut)
async def export_evidence(
    request: Request,
    start: date | None = None,
    end: date | None = None,
    claims: dict[str, Any] = _EDITOR_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> ExportOut:
    """The document an assessor is handed (AC-M6a.06, Orly D3).

    THE DIGEST COVERS THE BYTES EMITTED, not a structure that was later formatted — Orly
    called the latter theatre, because it certifies something the recipient never saw. The
    body is deterministic (everything sorted, no clock read inside it), so a re-run over the
    same range reproduces the same digest; the provenance header carries `generated_at`, the
    operator and the digest itself, since a document cannot contain its own hash.

    THE DIGEST IS ALSO WRITTEN TO `audit_log`, which is the point of having one. It puts the
    fingerprint somewhere the person who generated the document cannot edit, so "this is the
    file your system produced" is a checkable claim rather than an assurance.

    POST rather than GET because it writes — the audit row, and the retention sweep.
    """
    end = end or datetime.now(UTC).date()
    start = start or (end - timedelta(days=evidence.retention_days()))

    # Retention is enforced HERE rather than on a schedule (compute restraint, and no cron on
    # a generated instance). The export is the moment the window is asserted to a third party,
    # so it is the honest moment to make the window true.
    await evidence.sweep_retention(session, tenant=_TENANT)

    observations = (
        (
            await session.execute(
                select(EcomScriptObservation).where(
                    EcomScriptObservation.tenant_id == _TENANT,
                    EcomScriptObservation.observed_on >= start,
                    EcomScriptObservation.observed_on <= end,
                )
            )
        )
        .scalars()
        .all()
    )
    exception_rows = (
        (
            await session.execute(
                select(EcomScriptException).where(EcomScriptException.tenant_id == _TENANT)
            )
        )
        .scalars()
        .all()
    )
    notes = await _notes_by_exception(session, [r.id for r in exception_rows])
    meta = await session.get(EcomScriptEvidenceMeta, _TENANT)

    body = evidence.build_export_body(
        site=_env_site_domain() or (request.url.hostname or "this site"),
        start=start,
        end=end,
        inventory=_script_inventory(request),
        observations=list(observations),
        exceptions=[(r, notes.get(r.id, [])) for r in exception_rows],
        overflow_count=meta.overflow_count if meta else 0,
        retention=evidence.retention_days(),
    )
    generated_at = datetime.now(UTC)
    operator = str(claims.get("sub") or "unknown")
    document, checksum = evidence.render_export(
        body=body, generated_at=generated_at, operator=operator
    )

    await session.commit()
    await record_event(
        session,
        action="payment.evidence_exported",
        actor=operator,
        actor_ip=client_ip(request) or None,
        request_id=request_id_of(request),
        detail={
            "digest": checksum,
            "period_start": start.isoformat(),
            "period_end": end.isoformat(),
        },
        commit=True,
    )

    return ExportOut(document=document, digest=checksum, generated_at=generated_at)
