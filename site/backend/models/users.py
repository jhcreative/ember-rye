"""SQLAlchemy ORM model for `users` — real accounts backing multi-user auth (ADR-0026/0027).

Security-critical (with core/auth.py, core/sessions.py, core/keys.py, core/policy.py).
Per the pedagogical-comments standard, the why/threat is spelled out.

WHAT THIS IS: the account table AUTH-min never had. AUTH-min compared every login
directly against `Settings.ADMIN_EMAIL`/`ADMIN_PASSWORD_HASH` — one hardcoded
identity, no table. AUTH-full (pulled forward per ADR-0026, ahead of its originally
scheduled phase) replaces that with real rows so more than one person can hold a
distinct, individually-revocable credential.

THE FOUR-TIER ROLE HIERARCHY (ADR-0027, same-day amendment to ADR-0026 — before
either shipped anywhere real): `agency` (JHC operator, the bootstrap identity) →
`admin` (client-side; manages `editor`/`author` accounts, cannot touch another
`admin` or the `agency` account, cannot delete itself) → `editor` (full CRUD on
all pages and shared assets — media, tags, site settings) → `author` (CRUD on
their OWN pages only, matched by `Page.author == this user's email`). This
replaces the earlier two-role `agency`/`client` split from ADR-0026's first cut —
nothing had run that migration against real infra yet, so this is one clean
redesign, not a lossy migration.

WHY `role` LIVES HERE AND NOT ON A SEPARATE TABLE: a user has exactly one role at
a time — a plain column with a DB CHECK constraint (added in the migration, same
pattern as `pages.status`/`pages.layout`) is the smallest surface that enforces
the invariant. A join table would be the right call if a user could ever hold
multiple simultaneous roles; nothing in the spec says that, so we don't build for
it (Fowler's Rule of Three — don't generalize ahead of a second real requirement).

WHY `status` ('inactive'/'active') AND A NULLABLE `password_hash`: an account
created by `admin`/`agency` via `POST /api/users` has no password yet — its owner
sets one the first time they use the EXISTING self-serve password-reset flow
(no separate invite email, per John's directive). `status='inactive'` plus
`password_hash IS NULL` is the honest representation of "provisioned, not yet
activated" (PQ-5) rather than a fake placeholder hash. `core.auth.authenticate_
user` must treat a NULL hash exactly like a non-existent user for the timing
defense (T-I5) — see that function's own comment.

WHAT THIS DOES NOT DO YET: no user-invite EMAIL exists (silent creation, by
design); `agency` accounts are never created through the API (bootstrap-only,
`core/bootstrap.py`).

The canonical DDL lives in the Alembic migration (Postgres); this mirrors it for the
routers + the SQLite test path (Base.metadata.create_all), exactly as `user_sessions`/
`pages` do.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base

# Mirrors the migration's CHECK constraint. A value outside this set is a
# programming error at the app layer (the DB CHECK is the backstop; this
# tuple is what Python-side validation/tests use). Ordered high-to-low
# privilege — not load-bearing, just readable.
VALID_ROLES = ("agency", "admin", "editor", "author")

# Mirrors the migration's status CHECK constraint.
VALID_STATUSES = ("inactive", "active")


class User(Base):
    """A Tailor account — agency, admin, editor, or author.

      id            — UUID PK. What `password_resets.user_id` FKs to — a stable
                      identity independent of email. NOT the JWT `sub` — see
                      `email` below for why the session subject stays email-shaped.
      email         — unique, lowercased on write (core.auth normalizes before any
                      query — see `authenticate_user`). The login identifier, the
                      password-reset delivery address, AND the JWT `sub` / `user_
                      sessions.sub` value — kept email-shaped (not `id`) because
                      `Page.author`/`last_edited_by` (routers/pages.py) already
                      stamp directly from the session's `sub` and are read back
                      as a human-readable email throughout the editor; switching
                      to a UUID there would be a real, out-of-scope product
                      regression. Trade-off, accepted: an email change invalidates
                      the account's existing sessions — acceptable, same as most
                      systems that use email as the login identifier. It's also
                      what `author`-tier page-ownership checks compare against
                      (`Page.author == claims["sub"]`).
      first_name /
      last_name     — nullable. The bootstrap agency account has neither (seeded
                      from `.env`, which carries no name) — NULL honestly means
                      "not set," never a placeholder string (PQ-5).
      password_hash — bcrypt hash via `core.auth.hash_password`. Never plaintext.
                      NULLABLE — an `inactive` account (admin/agency-provisioned,
                      not yet activated) has none until its owner completes a
                      password reset. `authenticate_user` must not crash on NULL.
      role          — 'agency' | 'admin' | 'editor' | 'author'. DB CHECK in the
                      migration pins the value set at the database layer (Orly's
                      standard: invariants in the database, not only the app).
      status        — 'inactive' | 'active'. New agency/admin-created accounts
                      start 'inactive'; flips to 'active' the moment a password-
                      reset accept succeeds for that account (routers/auth.py).
      created_at / updated_at — bookkeeping.
    """

    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    email: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    first_name: Mapped[str | None] = mapped_column(String, nullable=True)
    last_name: Mapped[str | None] = mapped_column(String, nullable=True)
    password_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    role: Mapped[str] = mapped_column(
        String, nullable=False, default="agency", server_default="agency"
    )
    status: Mapped[str] = mapped_column(
        String, nullable=False, default="active", server_default="active"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
        onupdate=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<User id={self.id} email={self.email!r} role={self.role!r} status={self.status!r}>"
