"""Shop analytics, first draft (BACKLOG-0283c). Read-only; three sources, never blended.

John, 2026-09-30: "1. ecom page visits, shop landing and pdps separately 2. time on page in some
simple way 3. Add item to Cart > Proceed to Checkout > Complete checkout in some useful way."

- VISITS: the server log, through core's `path_series` (people's page views of `/<pillar>` and
  every published product's `/<pillar>/<slug>`). Nulls where the log has no finalized record.
- TIME ON PAGE: the browser's `page_leave` events (visible seconds, ADR-0107). The median is
  over the leaves that arrived; the count of them rides beside it, so a median of three reads as
  one.
- FUNNEL: added to cart and went to checkout are BROWSER events (`ecom.cart_add`,
  `ecom.checkout_start`); submitted and paid are ORDERS (`mod_ecom_transaction`). Each step
  carries its source. The only percentage is paid ÷ submitted, both orders.
- NOT PAID: a submitted order that isn't paid is "declined" (a `payment.declined` audit row
  names it), "left" (its 30-minute hold lapsed with no decline), or "open" (the hold still runs).
  Nothing ever writes `expired`, so the hold's lapse is what "left" means (ADR-0057).

Every window is the ledger's: Today by hour, 7 or 30 days by day, UTC.
"""

from __future__ import annotations

import statistics
from collections import Counter, defaultdict
from datetime import datetime

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.traffic.paths import path_series
from core.traffic.views import as_utc
from models import Page
from models.analytics_event import AnalyticsEvent
from models.audit_log import AuditLog
from schemas.traffic import Period

from .analytics_schemas import (
    FunnelStep,
    NotPaid,
    ProductRow,
    ShopAnalytics,
    VisitPoint,
    VisitSeries,
)
from .models import EcomTransaction, EcomTransactionLine, SellableExt
from .orders import ORDER_STATES

_TENANT = "default"
_EVENTS = ("page_leave", "ecom.cart_add", "ecom.checkout_start")


def _median(values: list[int]) -> int | None:
    return round(statistics.median(values)) if values else None


def _series(
    path: str, times: list[datetime], values: list[int | None], total: int, prev: int
) -> VisitSeries:
    return VisitSeries(
        path=path,
        total=total,
        previous_total=prev,
        points=[VisitPoint(t=t, count=v) for t, v in zip(times, values, strict=True)],
    )


async def shop_analytics(session: AsyncSession, period: Period, now: datetime) -> ShopAnalytics:
    pillar = (
        await session.execute(
            select(Page.id, Page.slug)
            .where(Page.page_mode == "module", Page.module_key == "ecom", Page.parent_id.is_(None))
            .order_by(Page.created_at)
            .limit(1)
        )
    ).first()
    pillar_slug = pillar.slug if pillar else "shop"
    landing_path = f"/{pillar_slug}"
    sellables = (
        (
            await session.execute(
                select(Page.slug, Page.title)
                .join(SellableExt, SellableExt.page_id == Page.id)
                .where(Page.status == "published", Page.parent_id == pillar.id)
                .order_by(Page.sort_order, Page.title)
            )
        ).all()
        if pillar
        else []
    )
    product_paths = {s.slug: f"{landing_path}/{s.slug}" for s in sellables}

    # ── Visits: the server log ──────────────────────────────────────────────────────────────
    visits = await path_series(session, [landing_path, *product_paths.values()], period, now)
    times, covered = visits.times, visits.covered
    products_values: list[int | None] = [
        sum(visits.points[p][i] or 0 for p in product_paths.values()) if ok else None
        for i, ok in enumerate(covered)
    ]
    start, end = visits.start, visits.end

    # ── Browser events in the window ────────────────────────────────────────────────────────
    rows = (
        await session.execute(
            select(AnalyticsEvent.event_type, AnalyticsEvent.path, AnalyticsEvent.meta).where(
                AnalyticsEvent.ts >= start,
                AnalyticsEvent.ts < end,
                AnalyticsEvent.event_type.in_(_EVENTS),
                # Only the shop's own page_leave rows: the read grows with the shop's traffic,
                # not the whole site's (review C-2). Cart and checkout events are shop-only.
                or_(
                    AnalyticsEvent.event_type != "page_leave",
                    AnalyticsEvent.path.in_([landing_path, *product_paths.values()]),
                ),
            )
        )
    ).all()
    leave_seconds: dict[str, list[int]] = defaultdict(list)
    adds: Counter[str] = Counter()
    checkout_starts = 0
    for event_type, path, meta in rows:
        if (
            event_type == "page_leave"
            and isinstance(meta, dict)
            and isinstance(meta.get("seconds"), int)
        ):
            leave_seconds[path].append(meta["seconds"])
        elif event_type == "ecom.cart_add":
            slug = meta.get("slug") if isinstance(meta, dict) else None
            adds[slug if isinstance(slug, str) else ""] += 1
        elif event_type == "ecom.checkout_start":
            checkout_starts += 1
    product_leaves = [s for p in product_paths.values() for s in leave_seconds.get(p, [])]

    # ── Orders in the window ────────────────────────────────────────────────────────────────
    txns = (
        await session.execute(
            select(EcomTransaction.id, EcomTransaction.state, EcomTransaction.expires_at).where(
                EcomTransaction.tenant_id == _TENANT,
                EcomTransaction.created_at >= start,
                EcomTransaction.created_at < end,
            )
        )
    ).all()
    paid_ids = [t.id for t in txns if t.state in ORDER_STATES]
    unpaid = [t for t in txns if t.state not in ORDER_STATES]
    declined_ids: set[str] = set()
    if unpaid:
        declined_ids = {
            target
            for target in (
                await session.execute(
                    select(AuditLog.target_id).where(
                        AuditLog.action == "payment.declined",
                        AuditLog.target_type == "transaction",
                        AuditLog.target_id.in_([str(t.id) for t in unpaid]),
                    )
                )
            ).scalars()
            if target is not None
        }
    declined = sum(1 for t in unpaid if str(t.id) in declined_ids)
    open_holds = sum(
        1 for t in unpaid if str(t.id) not in declined_ids and as_utc(t.expires_at) > now
    )
    left = len(unpaid) - declined - open_holds

    units: dict[str, int] = {}
    if paid_ids:
        units = {
            slug: int(n)
            for slug, n in (
                await session.execute(
                    select(EcomTransactionLine.slug, func.sum(EcomTransactionLine.quantity))
                    .where(EcomTransactionLine.transaction_id.in_(paid_ids))
                    .group_by(EcomTransactionLine.slug)
                )
            ).all()
        }

    products = [
        ProductRow(
            slug=s.slug,
            title=s.title,
            path=product_paths[s.slug],
            visits=visits.totals.get(product_paths[s.slug], 0),
            points=[
                VisitPoint(t=t, count=v)
                for t, v in zip(times, visits.points[product_paths[s.slug]], strict=True)
            ],
            median_seconds=_median(leave_seconds.get(product_paths[s.slug], [])),
            leaves=len(leave_seconds.get(product_paths[s.slug], [])),
            adds=adds.get(s.slug, 0),
            units_sold=units.get(s.slug, 0),
        )
        for s in sellables
    ]
    products.sort(key=lambda r: (-r.visits, -r.units_sold, r.title))

    submitted = len(txns)
    return ShopAnalytics(
        period=period,
        bucket=visits.bucket,
        start=start,
        end=end,
        log_available=any(covered),
        landing=_series(
            landing_path,
            times,
            visits.points[landing_path],
            visits.totals[landing_path],
            visits.previous[landing_path],
        ),
        products_total=_series(
            f"{landing_path}/*",
            times,
            products_values,
            sum(v for v in products_values if v is not None),
            sum(visits.previous[p] for p in product_paths.values()),
        ),
        landing_median_seconds=_median(leave_seconds.get(landing_path, [])),
        landing_leaves=len(leave_seconds.get(landing_path, [])),
        products_median_seconds=_median(product_leaves),
        products_leaves=len(product_leaves),
        funnel=[
            FunnelStep(
                step="cart_add", label="Added to cart", source="browser", count=sum(adds.values())
            ),
            FunnelStep(
                step="checkout_start",
                label="Went to checkout",
                source="browser",
                count=checkout_starts,
            ),
            FunnelStep(step="submitted", label="Order submitted", source="orders", count=submitted),
            FunnelStep(step="paid", label="Paid", source="orders", count=len(paid_ids)),
        ],
        paid_of_submitted_pct=round(len(paid_ids) * 100.0 / submitted, 1) if submitted else None,
        not_paid=NotPaid(total=len(unpaid), declined=declined, left=left, open=open_holds),
        products=products,
    )
