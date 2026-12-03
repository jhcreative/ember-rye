"""Stateful session store — the rotation engine behind ADR-0018.

Security-critical (with core/auth.py). Pedagogical comments per the standard:
each function says what it does, why, and what it defends. Threat IDs reference
docs/security/threat-model.md.

WHY THIS MODULE EXISTS, SEPARATE FROM core/auth.py: auth.py holds the stateless
crypto primitives (sign/verify a JWT, hash/verify a password). This module holds
the *stateful* part — the per-user current-`jti` record that makes a renewed
cookie invalidate the old one. Keeping the DB-touching session logic out of the
crypto module keeps each one auditable on its own (Pete: fewer parts per file,
fewer failure modes).

THE GUARANTEE (T-S1, stolen JWT cookie): a token is accepted only if its `jti`
is the user's `current_jti` — or, briefly, the immediately-previous one within
a grace window. The moment the legitimate user renews, the prior cookie's `jti`
becomes neither, and it is rejected. A captured cookie must be re-stolen after
each renewal (John's "re-stolen" requirement).

RENAMED from `AdminSession` (ADR-0026): the shape and every guarantee below are
unchanged — only the name, since this store now holds one row per any user
(agency or client), not one bootstrap admin.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from models import UserSession


def _utcnow() -> datetime:
    return datetime.now(UTC)


async def start_session(session: AsyncSession, sub: str, jti: uuid.UUID) -> None:
    """Establish (or reset) the user's session to a fresh `jti`.

    Called on LOGIN. Login is itself a rotation: it sets `current_jti` to the new
    token's id and clears `previous_jti`/`rotated_at`, so any cookie from a prior
    session is immediately invalid. This is why logging in again (e.g. on another
    device) logs out the old cookie — intended single-session behavior, not a bug.

    Upsert by `sub`: one logical session per user.
    """
    existing = await session.get(UserSession, sub)
    if existing is None:
        session.add(UserSession(sub=sub, current_jti=jti, previous_jti=None, rotated_at=None))
    else:
        existing.current_jti = jti
        existing.previous_jti = None
        existing.rotated_at = None


async def rotate_session(session: AsyncSession, sub: str, new_jti: uuid.UUID) -> None:
    """Rotate the user's session to `new_jti`, demoting the current one to previous.

    Called on RENEW. The just-superseded `jti` is retained as `previous_jti` with
    `rotated_at = now` so a request already in flight with the old cookie is still
    honored for the brief grace window (`session_valid`) — without that, a
    multi-tab or mid-flight request would 401 the legitimate user spuriously
    (the rotation race, ADR-0018).

    No row → nothing to rotate. The caller (renew) only reaches here AFTER
    `require_user` validated the current session, so a missing row here is a
    logic error, not an auth path; we no-op rather than create one (a renew must
    never mint a session from nothing — that would be a bypass).
    """
    row = await session.get(UserSession, sub)
    if row is None:
        return
    row.previous_jti = row.current_jti
    row.current_jti = new_jti
    row.rotated_at = _utcnow()


async def session_valid(
    session: AsyncSession, sub: str, jti: str, grace_seconds: int
) -> bool:
    """True iff `jti` is this user's current token — or its predecessor in grace.

    This is the check `require_user` runs on EVERY authenticated request (T-S1).
    Order:
      1. No row for `sub` → invalid (logged out, or never logged in).
      2. `jti == current_jti` → valid (the normal path).
      3. `jti == previous_jti` AND within `grace_seconds` of `rotated_at` → valid
         (the in-flight grace, narrow and time-bounded).
      4. Otherwise → invalid (superseded / forged / stale).

    Comparison is stringified so a str claim and a UUID column never mismatch on
    type. The grace is the ONLY window in which a non-current token is accepted,
    and it is seconds wide — it does not meaningfully widen the T-S1 surface.
    """
    row = await session.get(UserSession, sub)
    if row is None:
        return False
    if str(row.current_jti) == jti:
        return True
    if (
        row.previous_jti is not None
        and row.rotated_at is not None
        and str(row.previous_jti) == jti
    ):
        rotated = row.rotated_at
        if rotated.tzinfo is None:  # SQLite returns naive datetimes
            rotated = rotated.replace(tzinfo=UTC)
        if _utcnow() - rotated <= timedelta(seconds=grace_seconds):
            return True
    return False


async def end_session(session: AsyncSession, sub: str) -> None:
    """Delete the user's session row — a real server-side logout.

    The stateless model could only clear the cookie and wait out the 15-min
    `exp`; with the store, logout invalidates the token immediately (every
    future request finds no row → 401). Idempotent: deleting a non-existent
    row is a no-op, so a not-logged-in logout is harmless (matches the route's
    idempotent contract).
    """
    await session.execute(delete(UserSession).where(UserSession.sub == sub))


async def session_exists(session: AsyncSession, sub: str) -> bool:
    """Whether any session row exists for `sub` (helper for tests/diagnostics)."""
    result = await session.execute(
        select(UserSession.sub).where(UserSession.sub == sub)
    )
    return result.first() is not None
