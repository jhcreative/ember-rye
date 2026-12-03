"""Ecom module ORM — the payment-script evidence tables (ECOM-FRESH-M6a, PCI DSS v4 6.4.3 / 11.6.1).

They live here, not in `models.py`, because that file sits past its BACKLOG-0233 ceiling and 0528
grew it (v1.1.8 security lane, 2026-12-01). Moved verbatim, on a real seam: these four tables are
the evidence record, read and written only by `evidence.py` and `routes/payment_evidence.py`, and
none of them references an order, a sellable or a buyer. Those two (and the evidence tests) import
from here; `models.py` imports this module, so importing it still registers every ecom table on
`Base.metadata`, as Alembic and the SQLite test path expect.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base

# ── Payment-script evidence (ECOM-FRESH-M6a, PCI DSS v4 6.4.3 / 11.6.1) ──────────────
#
# Security-critical, so the why is spelled out per the pedagogical-comments standard.
#
# WHAT THESE THREE TABLES ARE FOR. AC-M5.07 built the DETECTION: the payment page reports
# which origins executed on it, and the server grades that against the installed provider's
# own declaration. It recorded nothing — one WARNING log line, only when something was
# unauthorised. Asked for a year of monitoring evidence we could produce log lines that
# exist only if something went wrong and only until rotation.
#
# THE PROBLEM THESE SOLVE IS THAT SILENCE PROVES NOTHING. A quiet month could mean no
# tampering, no traffic, or a reporter someone suppressed, and nothing distinguished them.
# Recording the AUTHORISED observations too is what turns an empty exception list from an
# ambiguity into a statement.
#
# THEY CONTAIN NO PERSONAL DATA AND NO PAYMENT DATA. An observation is an origin and a
# count. There is no buyer, no session, no IP and no transaction here — this is a record of
# what the PAGE loaded, not of who was looking at it.


class EcomScriptObservation(Base):
    """One origin, on one day, with a count (AC-M6a.01, AC-M6a.02).

    THE GRAIN IS THE DESIGN, and Orly set it (D1, 2026-08-03). A single row per origin
    carrying `last_seen_at` is smaller and cannot answer the question an assessor actually
    asks — "was the check running in March?" — because a busy May overwrites a silent March.
    A row per `(origin, day)` answers it, and is still bounded by DISTINCT origins × days
    rather than by traffic: a shop loading eight origins writes eight rows a day, roughly
    3,100 a year. That is nothing on a 4 GB VPS, and it is the difference between a table
    and evidence.

    `observations` COUNTS PAGE VIEWS; the row does not multiply with them. The reporting
    endpoint is on the buy flow, so an insert per payment step would be a self-inflicted
    load problem on exactly the page that must not get slower (AC-M6a.02).

    `authorized` IS THE SERVER'S VERDICT, not the client's claim. It is recomputed from the
    installed provider's `csp_origins()` at the moment of the report — a page tampered with
    badly enough to lie about its own allowlist would otherwise be trusted to grade itself
    (AC-M6a.03).

    RETENTION APPLIES HERE AND NOWHERE ELSE. Rows older than the configured window (13
    months by default) are deleted; exceptions and their notes are never purged, because an
    exception carrying a disposition IS the evidence (AC-M6a.07).
    """

    __tablename__ = "mod_ecom_script_observation"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    origin: Mapped[str] = mapped_column(String, nullable=False)
    # A DATE, not a timestamp: the rollup grain. Stored as a date so the unique constraint
    # over (tenant, origin, day) is the thing that makes AC-M6a.02's upsert possible at all.
    observed_on: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    authorized: Mapped[bool] = mapped_column(Boolean, nullable=False)
    observations: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )

    __table_args__ = (
        UniqueConstraint(
            "tenant_id", "origin", "observed_on", name="mod_ecom_script_observation_day_key"
        ),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomScriptObservation {self.origin!r} on {self.observed_on} x{self.observations}>"


class EcomScriptException(Base):
    """An unauthorised origin, and what was done about it (AC-M6a.05).

    ONE ROW PER DISTINCT ORIGIN, ever — not per observation. The row is created the first
    time an origin is seen that the server did not authorise, and from then on it accumulates
    a `last_seen_at` and a disposition history.

    THE STATE MACHINE IS ORLY'S (D2), and two of its rules are load-bearing rather than
    decorative:

      `resolved_authorised` may be set ONLY once the origin appears in the installed
      adapter's declaration. Without that guard the state becomes a way to wave an origin
      through without allowing it, and the allowlist quietly stops describing the page.

      `resolved_removed` REOPENS AUTOMATICALLY if the origin is observed again. A resolved
      exception that stays resolved while the script comes back is worse than no state at
      all, because it reads as handled.

    `accepted_risk` REQUIRES A REVIEW DATE. There is no permanent acceptance — an accepted
    risk with no date is how a finding becomes invisible.

    NOTHING HERE IS DELETABLE, and that is the control. An operator who can delete an
    inconvenient exception has a report that says what the operator wants it to say. The
    notes are a separate append-only table for the same reason.
    """

    __tablename__ = "mod_ecom_script_exception"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    origin: Mapped[str] = mapped_column(String, nullable=False)
    # open | investigating | resolved_authorised | resolved_removed | accepted_risk
    state: Mapped[str] = mapped_column(String, nullable=False, default="open")
    # Set only for `accepted_risk`. NULL everywhere else — an honest-empty field (PQ-5).
    review_date: Mapped[date | None] = mapped_column(Date, nullable=True)

    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    # How many times this origin has come back AFTER being marked `resolved_removed`. An
    # assessor reads a reopen count differently from a first sighting, and so should we.
    reopened_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    __table_args__ = (
        UniqueConstraint("tenant_id", "origin", name="mod_ecom_script_exception_origin_key"),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomScriptException {self.origin!r} {self.state}>"


class EcomScriptExceptionNote(Base):
    """An append-only note on an exception — who said what, when, and what they changed it to.

    APPEND-ONLY IS THE POINT, exactly as `audit_log` is (SEC-03). There is deliberately no
    `updated_at` and no edit path: a note that can be rewritten after the fact is not a
    disposition trail, it is a draft. The operator's identity is the session `sub`, the same
    email-shaped subject `audit_log.actor` uses (ADR-0026) — one identity vocabulary, not a
    second opaque id here.

    `state_from`/`state_to` are on the NOTE rather than derived from the exception, so the
    history reads as a sequence of decisions even after the current state has moved on twice.
    """

    __tablename__ = "mod_ecom_script_exception_note"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    exception_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("mod_ecom_script_exception.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    author: Mapped[str] = mapped_column(String, nullable=False)
    body: Mapped[str] = mapped_column(String, nullable=False)
    state_from: Mapped[str] = mapped_column(String, nullable=False)
    state_to: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomScriptExceptionNote {self.state_from}->{self.state_to}>"


class EcomScriptEvidenceMeta(Base):
    """One row per tenant, holding what the recording path must remember between requests.

    IT EXISTS FOR ORLY'S D5, the decision the story did not have. `POST /payments/script-report`
    is ANONYMOUS and, after M6a, it INSERTS. The request is capped at 64 origins and the
    origin shape is validated, but nothing bounds how many DISTINCT origins a hostile caller
    can invent across many requests — 64 novel origins each time, repeated, is unbounded row
    growth in a table on a small VPS, reached from the public internet with no credential.

    So distinct unauthorised origins are capped (500). Past the cap the insert stops and
    `overflow_count` increments instead.

    THE COUNTER IS SHOWN, NEVER SILENT (AC-M6a.10). A cap that quietly drops detail produces
    a report that lies by omission — it would read as "we saw 500 problems" when the truth is
    "we stopped counting". The surface and the export both display it, and a shop that reaches
    500 distinct unauthorised origins is either under attack or badly misconfigured, so the
    number is worth alerting on in its own right.

    Authorised observations are NOT capped: that set is fixed by the installed adapter's
    declaration, so no caller can grow it.
    """

    __tablename__ = "mod_ecom_script_evidence_meta"

    tenant_id: Mapped[str] = mapped_column(String, primary_key=True)
    overflow_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    overflow_first_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    overflow_last_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EcomScriptEvidenceMeta overflow={self.overflow_count}>"


# ── Sales tax (ecom06) ─────────────────────────────────────────────────────────────────
#
# TWO TABLES, not one: a singleton switch and a set of jurisdictions. Folding the switch into
# the rate rows would make "tax is off" mean "delete every rate", which loses the merchant's
# configuration to answer a question about a boolean.
#
# NEXUS IS DECLARED, NOT DETERMINED. Adding a state row IS the merchant saying "I file here."
# Nothing in this module decides where they have nexus, and no UI copy may imply it does —
# same posture as the SAQ level.
