"""SQLAlchemy ORM model for `analytics_events` — the cookieless visitor counter (GA-06).

CORE, NOT A MODULE (ADR-0088). `docs/prd/tailor-platform-spec.md` §5.7 specs this table
among core v1 tables; this is the minimum slice of that promise — `event_type='pageview'`
only. `click`/`session_start` event types and the `/workbench/analytics` dashboard are the
full Day-0 promise (BP-5), deferred to BACKLOG-0107. The table shape below already carries
their future columns (`meta`) so that build-out needs no migration of its own.

WHY THIS EXISTS AND WHY IT NEEDS NO CONSENT (GA-00 epic): under Basic Consent Mode
(ADR-0086), GA4 reports zero data for any visitor who declines or ignores the cookie
banner. Rather than loosen the GA consent posture to claw that back, this closes the gap
honestly — a first-party counter with NO client storage of any kind (no cookie, no
`localStorage`, no `sessionStorage`), which is what makes it exempt from ePrivacy Art.
5(3) consent requirements (that article governs storage on/access to the visitor's
device, not a server-side count).

NO tenant_id (ADR-0088 confirms: no model in this codebase carries one — one process/DB
per instance, same singleton shape as `site_settings`).

SESSION MINTING (Pete's GA-00 review): the server always mints `session_id` — either
generating a fresh UUID on the first pageview of a visit, or accepting the client's
echoed value from an earlier call in the same visit. The row's `session_id` is therefore
always populated by the time it's INSERTed, even though the inbound API request may omit
it. `session_id` continuity is a SOFT, best-effort signal (a client can simply never echo
the id back and get a fresh one every call) — its only real defense is the write
endpoint's dedicated rate limit (`core.rate_limit.analytics_limiter`), not server-side
validation that a given id was actually minted by us. This is an accepted, named
limitation (GA-06 AC), not an oversight.

`path` and `session_id` are length-bounded at the API edge (schemas/analytics.py) —
oversized values are rejected with a 413 before a row is ever built, so the column types
here carry no DB-level length constraint (same split as every other schema-validated
field in this codebase, e.g. `ga_measurement_id`'s shape check).

The canonical DDL lives in the Alembic migration (Postgres, `GENERATED ALWAYS AS
IDENTITY`); this mirrors it for the SQLite test path, exactly as `audit_log`/`media` do.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, DateTime, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from models import Base


class AnalyticsEvent(Base):
    """One recorded visitor event (pageview-only for GA-06).

      id          — surrogate PK, bigint identity (PRD §5.7's shape — a plain sequential
                    integer, not a UUID, because this table is a high-volume append log
                    where the PK is never a public-facing identifier).
      event_type  — the event kind. Only 'pageview' is ever written by this story;
                    'click'/'session_start' are the deferred BACKLOG-0107 scope.
      path        — the visited path, e.g. '/about'. Nullable per the PRD shape (a future
                    non-pageview event type may not carry one); always populated for a
                    pageview. Length-bounded at the API edge (413), not here.
      session_id  — server-minted (or client-echoed) ephemeral id, no cross-site tracking.
                    Nullable per the PRD shape; always populated by the router before
                    insert (see module docstring's SESSION MINTING note).
      ts          — when the event was recorded (server clock). NOT NULL, defaults to now().
      meta        — event-specific fields (JSONB on Postgres, portable JSON on SQLite).
                    UNUSED by this story (the pageview contract carries no meta field) —
                    reserved for BACKLOG-0107's click/session_start event types, which will
                    need their own size bound before they start writing to it.
    """

    __tablename__ = "analytics_events"

    id: Mapped[int] = mapped_column(
        BigInteger().with_variant(Integer(), "sqlite"), primary_key=True
    )
    event_type: Mapped[str] = mapped_column(String, nullable=False, index=True)
    path: Mapped[str | None] = mapped_column(String, nullable=True)
    session_id: Mapped[str | None] = mapped_column(String, nullable=True)
    ts: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
        index=True,
    )
    meta: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=True
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<AnalyticsEvent {self.event_type!r} path={self.path!r} at={self.ts}>"
