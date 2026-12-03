"""SQLAlchemy ORM model for `audit_log` — the append-only security audit trail (SEC-03, T-R4/T-R1).

One of the security-critical backend files; per the pedagogical-comments standard the
why/threat is spelled out.

WHAT THIS IS: an immutable, append-only record of security-relevant events — who did
what, from where, when, correlated to the request that caused it. Threat-model v0.5
records T-R4 ("no order/payment audit trail") and T-R1 (no audit of privileged writes)
as gaps that gate the payments build; this table closes them. It is the substrate the
Authorize.net order/payment flow (E7) logs into without a later retrofit — the seam is
present now, populated for auth + privileged-write events, and E7 adds its
`order.*`/`payment.*` actions against the same table.

APPEND-ONLY BY DESIGN — the honest-systems property (PQ-5). There is deliberately no
`updated_at` and no ORM update/delete path: an audit row that can be edited or deleted
after the fact is not an audit trail, it is a suggestion. Rows are written once by
`core.audit.record_event` and never mutated. (Postgres-level hardening — a REVOKE of
UPDATE/DELETE on the table, or a trigger — is a deferred infrastructure-hardening
follow-up; the application contract is already write-once.)

WHY `actor` IS NULLABLE + EMAIL-SHAPED: an event can originate from an unauthenticated
caller (a failed login carries no established actor), so `actor` is nullable and reads
"anonymous/unknown" when absent. When present it is the session `sub` (the user's email),
matching the same email-shaped subject `Page.author`/`user_sessions.sub` already use
(ADR-0026) — one identity vocabulary across the app, not a second opaque id here.

WHY `tenant` EXISTS ON A SINGLE-TENANT INSTANCE: a generated instance is one client's box
(ADR-0002 — one process per client, not a shared multi-tenant process), so `tenant` is
NULL today. It is present so an audit row is self-describing if these are ever aggregated
across instances, and so a cross-tenant read filter (AC-SEC03.B3) has a column to bind to
without a migration. Data-minimized: only the columns an event needs are populated.

The canonical DDL lives in the Alembic migration (Postgres); this mirrors it for the
routers + the SQLite test path (Base.metadata.create_all), exactly as `media`/`pages` do.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, String, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class AuditLog(Base):
    """One immutable security-audit event.

      id            — surrogate PK (uuid).
      occurred_at   — when the event happened (server clock); the only timestamp — immutable.
      action        — the event kind, dotted + stable: e.g. `auth.login`, `auth.login_failed`,
                      `auth.logout`, `user.create`, `user.delete`. E7 adds `order.*`/`payment.*`.
      actor         — the acting user's email (session `sub`), or NULL for an unauthenticated event.
      actor_ip      — the honest client IP (core.request_context.client_ip), or NULL.
      target_type   — the kind of object acted on (e.g. `user`), NULL when not object-scoped.
      target_id     — the acted-on object's id/email, NULL when not object-scoped.
      tenant        — reserved for cross-instance aggregation; NULL on a single-tenant box.
      request_id    — the per-request correlation id (RequestGuardMiddleware), NULL if absent.
      detail        — small JSON blob of event-specific, data-minimized context (never secrets/PII
                      beyond what the event requires). JSONB on Postgres, portable JSON on SQLite.
    """

    __tablename__ = "audit_log"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
        index=True,
    )
    action: Mapped[str] = mapped_column(String, nullable=False, index=True)
    actor: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    actor_ip: Mapped[str | None] = mapped_column(String, nullable=True)
    target_type: Mapped[str | None] = mapped_column(String, nullable=True)
    target_id: Mapped[str | None] = mapped_column(String, nullable=True)
    tenant: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    request_id: Mapped[str | None] = mapped_column(String, nullable=True)
    detail: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=True
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<AuditLog action={self.action!r} actor={self.actor!r} at={self.occurred_at}>"
