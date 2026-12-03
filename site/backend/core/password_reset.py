"""Self-serve password-reset token lifecycle (ADR-0026).

Security-critical (with core/auth.py, core/sessions.py). Pedagogical comments
per the standard: each function says what it does, why, and what it defends.

WHY THIS MODULE EXISTS, SEPARATE FROM core/auth.py: auth.py holds the
long-lived credential primitives (JWT sign/verify, password hash/verify). This
module holds a narrower, single-purpose, TIME-BOUNDED credential — a token
that exists to authorize exactly one password change and then dies, either by
being consumed or by expiring. Keeping it separate mirrors why core/sessions.py
is its own file: one security primitive per file, each auditable alone.

TOKEN SHAPE (mirrors Curation's admin-triggered reset design — the shape, not
the delivery model; see `models/password_resets.py` for why): a raw token from
`secrets.token_urlsafe` never touches storage — only `sha256(token)` does. The
raw value exists in exactly two places: the URL emailed to the user, and
briefly in process memory while this module handles it. If `password_resets`
ever leaks, an attacker has hashes, not usable tokens — same trust model as
storing bcrypt hashes instead of plaintext passwords, but SHA-256 (not bcrypt)
is correct here because the token itself already has 256 bits of entropy from
a CSPRNG — there is no low-entropy human input to slow an attacker down
against, so a fast hash is fine (and bcrypt's 72-byte truncation would be an
active hazard against a long random token).
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from models import PasswordReset, User

# 32 raw bytes -> ~43 URL-safe base64 characters. 256 bits of entropy is far
# beyond brute-force range even against an unrate-limited accept endpoint —
# the TTL and single-use guarantee below are defense-in-depth, not the only
# thing standing between an attacker and a guessed token.
_TOKEN_BYTES = 32


def _hash_token(raw_token: str) -> str:
    """sha256(raw_token), hex-encoded. See module docstring for why SHA-256, not bcrypt."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


async def create_password_reset(
    session: AsyncSession, user: User, ttl_seconds: int
) -> str:
    """Issue a fresh reset token for `user`. Returns the RAW token — the ONLY
    time it exists outside process memory is the email the caller sends with it.

    What this does: generates a CSPRNG token, stores only its hash + an
    expiry, and returns the raw value for the caller (routers/auth.py) to embed
    in the reset link it emails via core.email.

    Why no `consumed_at` set here: this function only issues; `PasswordReset`
    defaults `consumed_at` to NULL (unused). A user can request multiple resets
    (e.g., they lost the first email) — old, un-consumed tokens for the same
    user remain valid until their own expiry or first use. We do not invalidate
    prior tokens on a new request: doing so would let an attacker who triggers
    a reset request grief the legitimate user's already-in-flight token, and
    the security property we actually need (one-time use, bounded lifetime) is
    already enforced per-token, not per-user.
    """
    raw_token = secrets.token_urlsafe(_TOKEN_BYTES)
    expires_at = datetime.now(UTC) + timedelta(seconds=ttl_seconds)
    session.add(
        PasswordReset(
            user_id=user.id,
            token_hash=_hash_token(raw_token),
            expires_at=expires_at,
            consumed_at=None,
        )
    )
    return raw_token


async def check_password_reset(session: AsyncSession, raw_token: str) -> uuid.UUID | None:
    """Validate a reset token WITHOUT spending it. Returns the reset row's id, else `None`.

    What this does: hashes the incoming raw token and looks up the matching row by
    `token_hash` (the raw value is never queried; see the module docstring). Returns `None`,
    never raises, if no row matches, the row is already consumed, or the row has expired.

    Why the caller gets a bare `None` for every failure mode, never a reason: T-I5-family
    enumeration defense. "Invalid", "expired" and "already used" all collapse to the same
    `RESET_TOKEN_INVALID` at the router: telling an attacker WHICH is true leaks whether a token
    was ever valid.

    Why check and claim are two calls (BACKLOG-0572 O1): the route screens and hashes the new
    password between them, and a hash can wait seconds on the bounded bcrypt pool. Holding a
    pooled database connection through that wait starves every other request, so the route ends
    its read after this check and takes a connection again only to write. Single use is kept by
    `claim_password_reset`, which spends the row only if it is still unspent at write time.
    """
    reset = (
        await session.execute(
            select(PasswordReset).where(PasswordReset.token_hash == _hash_token(raw_token))
        )
    ).scalar_one_or_none()
    if reset is None or reset.consumed_at is not None or _expired(reset.expires_at):
        return None
    return reset.id


async def claim_password_reset(session: AsyncSession, reset_id: uuid.UUID) -> User | None:
    """Spend a checked reset row, atomically. Returns its `User`, or `None` if it is spent.

    One conditional UPDATE: `consumed_at` is set only where it is still NULL, so of two requests
    that both passed `check_password_reset` (two tabs, or a token spent while the hash waited)
    exactly one claims the row; the other gets `None` and the router's uniform refusal. Expiry is
    read again in the same transaction, so a link that lapsed while the hash waited is refused too.

    Nothing is committed here. The caller commits the claim with the new hash; any refusal before
    that commit rolls the claim back (`core.db.get_session`), so a rejected password never burns
    the link.
    """
    claimed = await session.execute(
        update(PasswordReset)
        .where(PasswordReset.id == reset_id, PasswordReset.consumed_at.is_(None))
        .values(consumed_at=datetime.now(UTC))
        .returning(PasswordReset.user_id, PasswordReset.expires_at)
    )
    row = claimed.one_or_none()
    if row is None or _expired(row.expires_at):
        return None
    return (
        await session.execute(select(User).where(User.id == row.user_id))
    ).scalar_one_or_none()


def _expired(expires_at: datetime) -> bool:
    if expires_at.tzinfo is None:  # SQLite returns naive datetimes
        expires_at = expires_at.replace(tzinfo=UTC)
    return datetime.now(UTC) > expires_at
