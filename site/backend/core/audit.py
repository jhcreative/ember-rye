"""Audit-trail write path (SEC-03 Part B, T-R4 / T-R1).

Security-critical, and its failure mode is subtle enough to spell out per the
pedagogical-comments standard.

WHAT THIS IS: the ONE place a security-relevant event becomes an `audit_log` row.
Routers call `record_event(...)` after the primary action is durable; the event is
written once and never mutated (append-only — see `models/audit_log.py`).

FAIL-SOFT, ON PURPOSE (AC-SEC03.B4). An audit write must not break the user's action.
If recording the fact that a user logged in were allowed to 500 the login, the audit
trail would become a new availability liability — the opposite of a security control.
So `record_event` NEVER raises: on any failure it logs loudly (so a broken audit path
is discovered in the logs, not silently) and returns `False`. A caller for whom the
audit IS the control (a future flow where "we must have recorded this or refuse to
proceed") checks the return value and decides; the default callers here treat audit as
best-effort accompaniment to an action that has already happened.

WHY IT WRITES THROUGH THE CALLER'S SESSION (not a fresh one). The row rides the request
session so a single logical request is one unit the test path (and a human reading the
DB) can observe coherently. `commit=True` (the default) persists the row immediately —
important for the *failed-login* case, where the surrounding handler is about to raise
`INVALID_CREDENTIALS`: the audit must survive that raise, so it is committed before the
raise, and the only prior DB work on that path is a read (nothing unintended is
committed alongside it). On a commit failure we roll the session back to a clean state
and swallow — the primary action on the wired sites is already durable (login rotates
the session and commits before we record; user create/delete commits before we record),
so the rollback discards only the failed audit add.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from models import AuditLog

_log = logging.getLogger("tailor.audit")

# Shared between the one writer (routers/auth.py's request_password_reset, on an
# EmailSendError) and the one reader (routers/users.py's list_users, to flag an
# `inactive` account as stuck on a failed send) — a constant here means a typo
# can't silently desync the write from the read (BACKLOG-0094 item 3).
PASSWORD_RESET_EMAIL_FAILED_ACTION = "auth.password_reset_email_failed"


async def record_event(
    session: AsyncSession,
    *,
    action: str,
    actor: str | None = None,
    actor_ip: str | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    tenant: str | None = None,
    request_id: str | None = None,
    detail: dict[str, Any] | None = None,
    commit: bool = True,
) -> bool:
    """Append one immutable audit row. Never raises; returns True on success.

    Args mirror the `audit_log` columns. `action` is a dotted, stable event key
    (`auth.login`, `auth.login_failed`, `auth.logout`, `user.create`, `user.delete`;
    E7 adds `order.*`/`payment.*`). `detail` must be data-minimized — event context
    only, never secrets or PII beyond what the event requires (AC-SEC03.B3).

    Returns False (after logging) if the write fails, so a security-log outage cannot
    take down the user-facing action (AC-SEC03.B4).
    """
    try:
        session.add(
            AuditLog(
                action=action,
                actor=actor,
                actor_ip=actor_ip,
                target_type=target_type,
                target_id=target_id,
                tenant=tenant,
                request_id=request_id,
                detail=detail,
            )
        )
        if commit:
            await session.commit()
        else:
            await session.flush()
        return True
    except Exception:
        # Loud in the logs (a broken audit path is a real problem to fix), silent to
        # the caller's control flow (the user's action already succeeded).
        _log.exception("audit write failed: action=%s actor=%s", action, actor)
        try:
            await session.rollback()
        except Exception:  # noqa: S110  # pragma: no cover
            # Best-effort rollback of an already-broken session. The failure that
            # mattered was logged loudly above; swallowing here stops a broken audit
            # path from masking the caller's real error. S110 (try-except-pass) is
            # suppressed deliberately — this is the one place a bare pass is correct.
            pass
        return False
