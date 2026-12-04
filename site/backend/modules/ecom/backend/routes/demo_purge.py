"""The demo forgets what its visitors typed: `POST /demo/purge` (BACKLOG-0576, John 2026-12-02).

WHY IT EXISTS. A public demo shop (Ember & Rye) takes real people's addresses: the sandbox list
records each sign-up on the site, and every demo order keeps the buyer's email, name and ship-to.
None of it has a purpose once the season rolls forward, so each roll-forward
(`tools/showcase/roll_events.py --apply`) calls this and the demo keeps nothing older than the roll.

WHAT IT DELETES, everything created before this request:
  - every sandbox-list record: the mirror jobs and the consent rows whose provider is "sandbox";
  - every order (its lines go with it, ON DELETE CASCADE). A pending order IS a hold
    (reservation.py), so its hold goes too;
  - every recognition token, which keeps the address the device typed.
`audit_log` rows are append-only and keep no address; they stay.

WHAT IT DEFENDS AGAINST: deleting a real shop's orders. It refuses with 409 `NOT_A_DEMO_SHOP`
unless all three hold, each one a deploy or editor choice a client shop never makes:
  1. the deploy enables the sandbox list (`EMAIL_LIST_PROVIDER=sandbox`);
  2. the site selected the sandbox as its customer list;
  3. the card processor is the Authorize.net sandbox (`AUTHNET_ENV=sandbox`, stated, not assumed:
     `payment_env()` reports an unset mode as None, and None refuses).
An admin-tier session is required too (`require_account_manager`: agency or admin), the tier the
showcase seed logs in with; an editor can read orders but never delete them all.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.auth import require_account_manager
from core.errors import AppError
from core.request_context import client_ip, request_id_of
from modules.email.backend import specs as email_specs
from modules.email.backend.models import EmailConfig, EmailConsent, EmailMirrorJob

from .. import authnet
from ..models import EcomRecognition, EcomTransaction, EcomTransactionLine
from ._common import _SESSION_DEP, _TENANT

router = APIRouter()

_ACCOUNT_MANAGER_DEP = Depends(require_account_manager)
SANDBOX = "sandbox"


class DemoPurgeOut(BaseModel):
    """How many of each the purge deleted (0576 #2): the roll prints these.

    `sandbox_signups` counts the CONSENT rows deleted, which is what a sign-up is; `sandbox_jobs`
    counts their mirror jobs, the handoff to the list (BACKLOG-0587). One job per consent today,
    by construction; a retried job or a consent whose job never ran would part them, and the
    count must say what was deleted (PQ-5a).
    """

    model_config = ConfigDict(extra="forbid")

    sandbox_signups: int
    sandbox_jobs: int
    orders: int
    recognitions: int
    before: datetime


async def is_demo_shop(session: AsyncSession) -> bool:
    """All three demo conditions (module docstring); the route and the CLI (0590) ask this."""
    if not email_specs.sandbox_enabled() or authnet.payment_env() != SANDBOX:
        return False
    provider = (
        await session.execute(select(EmailConfig.provider).where(EmailConfig.tenant_id == _TENANT))
    ).scalar_one_or_none()
    return provider == SANDBOX


async def _count_delete(session: AsyncSession, model: Any, *where: Any) -> int:
    """Count, then delete, the same rows: the count is what was deleted, on every dialect."""
    counted = select(func.count()).select_from(model).where(*where)
    n = int((await session.execute(counted)).scalar_one())
    if n:
        await session.execute(delete(model).where(*where))
    return n


async def purge_demo_data(session: AsyncSession) -> DemoPurgeOut:
    """Delete every sandbox sign-up, order and recognition token older than now, and commit.

    The caller has already asked `is_demo_shop`. Shared by `POST /demo/purge` and the in-process
    reset (BACKLOG-0590), so the two can never delete different things.
    """
    before = datetime.now(UTC)
    # The job references its consent row, so jobs go first.
    jobs = await _count_delete(
        session,
        EmailMirrorJob,
        EmailMirrorJob.tenant_id == _TENANT,
        EmailMirrorJob.provider == SANDBOX,
        EmailMirrorJob.created_at < before,
    )
    signups = await _count_delete(
        session,
        EmailConsent,
        EmailConsent.tenant_id == _TENANT,
        EmailConsent.provider == SANDBOX,
        EmailConsent.created_at < before,
    )
    in_window = (EcomTransaction.tenant_id == _TENANT, EcomTransaction.created_at < before)
    # Lines first, by hand: Postgres would cascade them, SQLite (the unit suite) does not.
    await session.execute(
        delete(EcomTransactionLine).where(
            EcomTransactionLine.transaction_id.in_(select(EcomTransaction.id).where(*in_window))
        )
    )
    orders = await _count_delete(session, EcomTransaction, *in_window)
    recognitions = await _count_delete(
        session,
        EcomRecognition,
        EcomRecognition.tenant_id == _TENANT,
        EcomRecognition.created_at < before,
    )
    await session.commit()
    return DemoPurgeOut(
        sandbox_signups=signups,
        sandbox_jobs=jobs,
        orders=orders,
        recognitions=recognitions,
        before=before,
    )


def audit_detail(out: DemoPurgeOut) -> dict[str, int]:
    """The audit row's counts: numbers only, never an address (0590 #5)."""
    return {
        "sandbox_signups": out.sandbox_signups,
        "sandbox_jobs": out.sandbox_jobs,
        "orders": out.orders,
        "recognitions": out.recognitions,
    }


@router.post(
    "/demo/purge",
    response_model=DemoPurgeOut,
    responses={409: {"description": "Not a demo shop: nothing is deleted."}},
)
async def purge_demo(
    request: Request,
    claims: dict[str, Any] = _ACCOUNT_MANAGER_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> DemoPurgeOut:
    """Delete every sandbox sign-up, order and recognition token older than now (0576)."""
    if not await is_demo_shop(session):
        raise AppError(
            "NOT_A_DEMO_SHOP",
            status=status.HTTP_409_CONFLICT,
            message="Only a demo shop (sandbox list and sandbox payments) can be purged.",
        )
    out = await purge_demo_data(session)
    await record_event(
        session,
        action="ecom.demo_purge",
        actor=str(claims.get("sub")) if claims.get("sub") else None,
        actor_ip=client_ip(request) or None,
        tenant=_TENANT,
        request_id=request_id_of(request),
        detail=audit_detail(out),
    )
    return out
