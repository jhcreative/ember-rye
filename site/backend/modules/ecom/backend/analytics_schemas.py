"""Shop analytics — the read contract (BACKLOG-0283c, ADR-0107).

Its own file because `schemas.py` sits on BACKLOG-0233's length ratchet. Every model is closed
(`extra="forbid"`), like the rest of the module's schemas.

THE SOURCES ARE NAMED ON THE WIRE (ADR-0104, ADR-0107). Visits come from the server log;
time on page, added to cart and went to checkout from the browser; submitted and paid from the
orders. A figure never mixes two of them, and the funnel carries each step's `source` so the view
can say it. `paid_of_submitted_pct` is the one percentage: both of its numbers are orders.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class _Closed(BaseModel):
    model_config = ConfigDict(extra="forbid")


Source = Literal["server log", "browser", "orders"]


class VisitPoint(_Closed):
    t: datetime = Field(..., description="Bucket start (UTC).")
    count: int | None = Field(..., description="null: the server log has no finalized record here.")


class VisitSeries(_Closed):
    path: str = Field(..., description="'/shop' for the landing; '/shop/*' for all product pages.")
    total: int
    previous_total: int = Field(..., description="The same span of the previous period.")
    points: list[VisitPoint]


class FunnelStep(_Closed):
    step: Literal["cart_add", "checkout_start", "submitted", "paid"]
    label: str
    source: Source
    count: int


class NotPaid(_Closed):
    total: int = Field(..., description="Submitted orders in the period that aren't paid.")
    declined: int = Field(..., description="Of those, a card was declined at least once.")
    left: int = Field(..., description="The 30-minute hold lapsed with no decline recorded.")
    open: int = Field(..., description="The hold is still running.")


class ProductRow(_Closed):
    slug: str
    title: str
    path: str
    visits: int
    points: list[VisitPoint]
    median_seconds: int | None = Field(
        ...,
        description="Median visible seconds over the page_leave events that arrived; null if none.",
    )
    leaves: int
    adds: int
    units_sold: int


class ShopAnalytics(_Closed):
    period: Literal["today", "7d", "30d"]
    bucket: Literal["hour", "day"]
    start: datetime
    end: datetime
    log_available: bool = Field(
        ..., description="False when the server log has never been read: visits are then all null."
    )
    landing: VisitSeries
    products_total: VisitSeries
    landing_median_seconds: int | None
    landing_leaves: int
    products_median_seconds: int | None
    products_leaves: int
    funnel: list[FunnelStep]
    paid_of_submitted_pct: float | None = Field(
        ..., description="Paid ÷ submitted, both from orders; null when nothing was submitted."
    )
    not_paid: NotPaid
    products: list[ProductRow]
