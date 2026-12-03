"""GET /api/modules/ecom/analytics — Shop analytics, first draft (BACKLOG-0283c).

Editor-only and never cached (`no-store`), like Audience's reads: an owner's shop numbers are
not public, and a cached figure would be a stale one presented as current. The computation is
`..analytics.shop_analytics`; this file is the door.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import require_editor
from schemas.traffic import Period

from ..analytics import shop_analytics
from ..analytics_schemas import ShopAnalytics
from ._common import _SESSION_DEP

router = APIRouter()
_EDITOR_DEP = Depends(require_editor)
_PERIOD = Query("7d", description="today (by hour) · 7d · 30d (by day), UTC.")


@router.get("/analytics", response_model=ShopAnalytics)
async def read_shop_analytics(
    response: Response,
    period: Period = _PERIOD,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ShopAnalytics:
    """Visits (server log), time on page and the first two funnel steps (browser), submitted
    and paid (orders), per product. Sources are named and never combined (ADR-0104, ADR-0107)."""
    response.headers["Cache-Control"] = "no-store"
    return await shop_analytics(session, period, datetime.now(UTC))
