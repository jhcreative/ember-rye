"""What the checkout's email step reads: `GET /checkout/terms` (BACKLOG-0588).

Moved out of the in-page payment routes, where it was added in v1.1.10 (Tier 3, 2026-12-02):
the words a buyer agrees to belong to the shop's list, not to its card processor, so the route
lives with checkout. Path and response unchanged.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings

from ..orders import buyer_receipt_on
from ._common import _SESSION_DEP, active_consent

router = APIRouter()


@router.get("/checkout/terms")
async def read_checkout_terms(session: AsyncSession = _SESSION_DEP) -> dict[str, Any]:
    """What the checkout's email step shows: the receipt promise and the consent words.

    PUBLIC, and deliberately NOT behind the card processor's gate. A shop on the hosted flow (M4)
    takes cards while `/payments/config` answers 503 for want of the in-page key: read from there,
    its drawer refused every order. The same two values `/payments/config` carries.
    """
    return {
        "receipt_emailed": buyer_receipt_on(get_settings()),
        "consent": await active_consent(session),
    }
