"""User account management endpoints — /api/users* (ADR-0027).

Surface:
  GET    /api/users        — list every account. Any authenticated role
                              (require_user) — the roster isn't a secret
                              between people who already share this site.
  POST   /api/users        — provision a new account. require_account_manager
                              (agency/admin). Creates it 'inactive', no
                              password — the owner activates it themselves via
                              the existing self-serve password-reset flow. No
                              invite email; the caller tells the new person
                              directly, out of band.
  DELETE /api/users/{id}   — remove an account. require_account_manager, plus
                              two per-object guards (never expressible as a
                              route-wide dependency, so they live here):
                                1. nobody may delete their own account.
                                2. an 'admin' caller may not delete another
                                   'admin' or the 'agency' account — admin's
                                   management scope is editor/author only.

The route bodies stay thin: schema-validated input → the role-hierarchy
checks below (which ARE the business logic here — there's no separate
service layer for something this small) → ORM write → response.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import PASSWORD_RESET_EMAIL_FAILED_ACTION, record_event
from core.auth import require_account_manager, require_user
from core.db import get_session
from core.errors import AppError
from core.request_context import client_ip, request_id_of
from core.sessions import end_session
from models import AuditLog, User
from schemas.users import UserCreate, UserRead

router = APIRouter(prefix="/api/users", tags=["users"])

# Bound at import so ruff's B008 does not fire on the route signatures.
_SESSION_DEP = Depends(get_session, scope="function")
_USER_DEP = Depends(require_user)
_ACCOUNT_MANAGER_DEP = Depends(require_account_manager)


@router.get(
    "",
    response_model=list[UserRead],
    summary=(
        "List the accounts on this instance, newest first "
        "(an editor: editors and authors; an author: only its own)."
    ),
)
async def list_users(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> list[UserRead]:
    """The Users screen's roster, newest account first (ADR-0105 canon rule 5;
    John, 2026-10-01: "always make default sort with most recent item first like
    we did in images"). Ordered by `created_at DESC`, ties by email so two accounts
    provisioned in one transaction never swap places between reads. This screen is
    the endpoint's only reader, so the order lives here, as the Images library's
    does, and a column sort in the table still overrides it.

    BACKLOG-0094 item 3: also flags `reset_email_failed` for any 'inactive'
    account with a logged `auth.password_reset_email_failed` audit event — an
    operator-visible signal distinguishing "never activated" from "activation
    email never arrived." One extra query against `audit_log`, not a join,
    since the roster is small and this keeps the User model untouched.
    """
    # BACKLOG-0288 (John, 2026-09-30): "authors can only see their own work - editors can see
    # everything". Reading the roster is an editor's privilege, like changing it is an account
    # manager's (ADR-0027). An author's list is its own row: the Users screen still loads (a 403
    # would be an error banner for every author) and the author can still read its own name. What
    # this closes: the weakest credential on an instance (a pipeline author's password on a box)
    # no longer hands whoever holds it every admin and agency email to phish next.
    #
    # BACKLOG-0296 R-2 (John, 2026-09-30): "remove admin user roles from editor view". An editor
    # reads editors and authors, the people it works alongside; the admin and agency accounts are
    # the ones that manage it, and their addresses are no more an editor's business than they are
    # an author's. Admin and agency still read the whole roster.
    # An ALLOW-list (DOD-3 L-2): only agency and admin read every account; an editor reads editors
    # and authors; any other role, including one added later, reads its own row and nothing more.
    stmt = select(User).order_by(User.created_at.desc(), User.email)
    if _claims["role"] == "editor":
        stmt = stmt.where(User.role.in_(("editor", "author")))
    elif _claims["role"] not in ("agency", "admin"):
        stmt = stmt.where(User.email == _claims["sub"])
    rows = (await session.execute(stmt)).scalars().all()
    failed_user_ids = set(
        (
            await session.execute(
                select(AuditLog.target_id).where(
                    AuditLog.action == PASSWORD_RESET_EMAIL_FAILED_ACTION,
                    AuditLog.target_type == "user",
                )
            )
        )
        .scalars()
        .all()
    )
    return [
        UserRead.model_validate(u, from_attributes=True).model_copy(
            update={
                "reset_email_failed": u.status == "inactive"
                and str(u.id) in failed_user_ids
            }
        )
        for u in rows
    ]


@router.post(
    "",
    response_model=UserRead,
    status_code=status.HTTP_201_CREATED,
    responses={
        403: {"description": "Caller may not create an 'admin' account (agency only)."},
        409: {"description": "EMAIL_TAKEN — an account with that email already exists."},
    },
    summary="Provision a new account (inactive, no password).",
)
async def create_user(
    body: UserCreate,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _ACCOUNT_MANAGER_DEP,
) -> UserRead:
    """`require_account_manager` proves the caller is agency or admin — it does
    NOT prove they may create THIS specific role. Only 'agency' may create an
    'admin' account; an 'admin' caller creating one gets 403 here, one level
    deeper than the route dependency (same per-object-check pattern as
    `core/page_ownership.py`'s `require_page_owner`).

    Duplicate email → 409 `EMAIL_TAKEN`, not a silent overwrite or a vague
    422 — the caller is an authenticated operator acting on purpose, so a
    specific, honest error is correct (unlike login/reset, this is not an
    enumeration concern).

    The upfront SELECT is a fast-path UX check, not the guarantee — two
    concurrent requests for the same email could both pass it before either
    inserts. `users.email` carries a DB-level UNIQUE constraint (migration
    `20260701_0021`), so the LOSING request's `flush()` below raises
    `IntegrityError` rather than allowing a duplicate row; we catch that and
    turn it into the same `EMAIL_TAKEN` the upfront check would have given a
    non-racing caller, instead of letting it surface as an unhandled 500
    (closed as L-1, `docs/security/reviews/ADR-0027-rbac-user-surface-review.md`).
    """
    if body.role == "admin" and claims.get("role") != "agency":
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)

    email_norm = body.email.strip().lower()
    existing = (
        await session.execute(select(User.id).where(User.email == email_norm))
    ).scalar_one_or_none()
    if existing is not None:
        raise AppError("EMAIL_TAKEN", status=status.HTTP_409_CONFLICT)

    user = User(
        first_name=body.first_name.strip(),
        last_name=body.last_name.strip(),
        email=email_norm,
        role=body.role,
        status="inactive",
        password_hash=None,
    )
    # A NEW ACCOUNT INHERITS NO SESSION (BACKLOG-0218, Orly O-4 review L-1). Sessions are
    # keyed by email (`user_sessions.sub`). An account removed OUTSIDE the API (SQL, a
    # restore) leaves its row behind; provisioning the same address again would then hand
    # the old cookie a live account — under the NEW account's role, since require_user reads
    # the role from `users`. Clearing any row for this address here means a fresh account
    # has no session until its owner logs in. A no-op on every normal path.
    await end_session(session, email_norm)
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise AppError("EMAIL_TAKEN", status=status.HTTP_409_CONFLICT) from exc
    await session.refresh(user)
    result = UserRead.model_validate(user, from_attributes=True)
    # Commit the account creation FIRST, so it is durable independent of the audit: a
    # failed audit write must not roll back a real account, and a 200 must mean the user
    # truly exists (PQ-5 honesty — Orly/Pete). The audit is then best-effort on its own
    # commit; `record_event` never raises and never touches the already-committed user.
    await session.commit()
    # SEC-03 — privileged write: an operator provisioned an account (T-R1).
    await record_event(
        session,
        action="user.create",
        actor=claims.get("sub"),
        actor_ip=client_ip(request),
        target_type="user",
        target_id=email_norm,
        request_id=request_id_of(request),
        detail={"role": body.role},
    )
    return result


@router.delete(
    "/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        403: {"description": "Self-delete, or an 'admin' targeting another 'admin'/'agency'."},
        404: {"description": "No account with that id."},
    },
    summary="Remove an account.",
)
async def delete_user(
    user_id: UUID,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _ACCOUNT_MANAGER_DEP,
) -> None:
    """Two guards, both checked before the delete, neither expressible as a
    route-wide dependency (they depend on the TARGET, not just the caller):

    1. Self-delete is rejected for every caller, agency included — this is
       the one hard rule John named with no exceptions: nobody can lock
       themselves out by deleting their own account. Compared by email
       (`claims["sub"]` — the JWT subject is email-shaped, see
       `core/auth.py`'s `authenticate_user`), not `user_id`, since the
       caller's id isn't itself a claim.
    2. An 'admin' caller may only remove 'editor'/'author' accounts — never
       another 'admin' or the 'agency' account. 'agency' has no such
       restriction (short of the self-delete guard above).
    """
    target = (
        await session.execute(select(User).where(User.id == user_id))
    ).scalar_one_or_none()
    if target is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)

    if target.email == claims.get("sub"):
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)

    if claims.get("role") == "admin" and target.role in ("admin", "agency"):
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)

    # Capture the identity BEFORE the delete — after it (and the audit commit) the
    # ORM object is gone.
    target_email = target.email
    target_role = target.role
    # END THE ACCOUNT'S SESSION IN THE SAME TRANSACTION (BACKLOG-0218, Orly O-4 / T-1).
    # Without this the removed person's cookie stayed valid until the 12-hour absolute
    # ceiling: `require_user` found their `user_sessions` row and let them in. Deleting the
    # row here makes their next request a 401 — the removal is immediate, as the operator
    # believes it is. (`require_user` also refuses a subject with no `users` row, a second
    # wall for an account removed some other way.) Same commit as the delete: an account
    # is never gone while its session survives, nor the reverse.
    await end_session(session, target_email)
    await session.delete(target)
    # Commit the deletion FIRST so it is durable independent of the audit (PQ-5 —
    # a failed audit must not resurrect a deleted account, and 204 must be true).
    await session.commit()
    # SEC-03 — privileged write: an operator removed an account (T-R1).
    await record_event(
        session,
        action="user.delete",
        actor=claims.get("sub"),
        actor_ip=client_ip(request),
        target_type="user",
        target_id=target_email,
        request_id=request_id_of(request),
        detail={"role": target_role},
    )
