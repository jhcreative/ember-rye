"""SQLAlchemy ORM model for `password_resets` — self-serve reset tokens (ADR-0026).

Security-critical (with core/auth.py, core/password_reset.py). Shape mirrors
Curation's admin-triggered password-reset table (`curation-backend`'s
`password_reset/` module) — SHA-256-hashed token, TTL, single-use — but this table
backs a SELF-SERVE flow: Tailor has real client-role end users who are not in JHC's
Slack, so nobody hand-distributes a link (Curation's own choice, correct for a
6-person internal team, wrong here).

WHY THE TOKEN IS HASHED, NEVER STORED RAW: identical reasoning to a password hash —
if this table leaks, a raw token is an immediately-usable account-takeover credential
(no KDF slows an attacker down, unlike a password; the token IS the credential). We
store only `sha256(token)`; the raw token exists only in the URL emailed to the user
and briefly in process memory. `core.password_reset.consume_password_reset` hashes
the incoming token the same way and compares hashes — the raw value is never queried.

WHY TTL + `consumed_at` (not just TTL): a token good for one use closes the replay
window even inside its TTL — if the reset email is somehow re-delivered or the link
is clicked twice, the second attempt fails cleanly instead of silently re-authorizing
a password change. `expires_at` bounds exposure if the email is never consumed at all.

WHAT THIS DEFENDS: T-I5-family enumeration (the *request* endpoint's uniform response
is core/password_reset.py's job, not this table's) and stolen-link replay (this
table's job, via TTL + single-use). A `user_id` FK (not email) — same reasoning as
`User.id` being the JWT subject: an email change never orphans a live reset token
against the wrong identity.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class PasswordReset(Base):
    """A single issued (or consumed, or expired) password-reset token.

      id          — UUID PK.
      user_id     — FK to `users.id`. ON DELETE CASCADE (migration) — a deleted
                    user's outstanding reset tokens are meaningless.
      token_hash  — sha256(raw_token), hex-encoded. The raw token is never stored.
      expires_at  — issued_at + PASSWORD_RESET_TTL_SECONDS (default 1h).
      consumed_at — set the moment `accept` succeeds; NULL means still usable.
                    A second `accept` with the same token sees this set and is
                    rejected — the single-use guarantee.
      created_at  — issuance time.
    """

    __tablename__ = "password_resets"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        consumed = self.consumed_at is not None
        return f"<PasswordReset id={self.id} user_id={self.user_id} consumed={consumed}>"
