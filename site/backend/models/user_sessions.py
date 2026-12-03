"""SQLAlchemy ORM model for `user_sessions` — the stateful-rotation store (ADR-0018).

This is one of the security-critical backend files (with core/auth.py, core/keys.py,
core/policy.py). Per the pedagogical-comments standard, the why/threat is spelled out.

RENAMED from `admin_sessions`/`AdminSession` (ADR-0026): AUTH-min modeled exactly one
admin, so "admin session" was accurate. AUTH-full (pulled forward, ADR-0026) adds a
real `users` table with agency AND client roles — "admin" no longer describes every
row, so the name was corrected alongside the `users` table's arrival. The SHAPE is
unchanged: still one row per distinct `sub`, still the same rotation guarantee.

WHAT THIS IS: the server-side record that makes "the old cookie dies the moment you
renew" literally true (ADR-0018, John's "re-stolen" requirement). A stateless JWT
cannot be invalidated before its `exp`; this table is the minimal state that lets us
reject a *superseded* token immediately.

WHY KEYED BY `sub` (one row per user, not per-device): one logical session per user
is the smallest surface that delivers the guarantee — a second login simply rotates
that user's one row (and thereby logs out the prior cookie, which is the intended
security behavior). `sub` holds the user's EMAIL (unchanged from AUTH-min) — kept
email-shaped rather than switching to `user.id` because `Page.author`/`last_edited_
by` already stamp directly from the session's `sub` (see `routers/auth.py`'s login
route for the full why). Multi-device concurrent sessions (a `sid` claim + one row
per session) remain a future concern; this table is the seam that grows into it
without a rewrite.

WHAT IT DEFENDS (T-S1, stolen JWT cookie): `require_user` compares the presented
token's `jti` to `current_jti`. A cookie captured before the legitimate user's next
renewal is invalidated at that renewal — the attacker must re-steal. `previous_jti`
+ `rotated_at` carry a short grace so an in-flight request bearing the just-rotated
token isn't spuriously rejected (the multi-tab race, ADR-0018).

The canonical DDL lives in the Alembic migration (Postgres); this mirrors it for the
routers + the SQLite test path (Base.metadata.create_all), exactly as `media`/`pages` do.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class UserSession(Base):
    """The current (and immediately-previous) session token id for a user.

      sub          — the user's email (JWT `sub`); PK. One logical session per user.
      current_jti  — the only jti `require_user` accepts outright.
      previous_jti — the jti valid only within the rotation grace window (nullable).
      rotated_at   — when current was last rotated; bounds the grace (nullable).
      created_at   — first login that established this session row.
      updated_at   — last login/rotation touch.
    """

    __tablename__ = "user_sessions"

    sub: Mapped[str] = mapped_column(String, primary_key=True)
    current_jti: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    previous_jti: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    rotated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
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
        return f"<UserSession sub={self.sub!r} current_jti={self.current_jti}>"
