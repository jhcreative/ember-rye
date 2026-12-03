"""Orders, as files (BACKLOG-0323): the books CSV (one row per line, M8) and the shipping CSV (one
row per parcel). Both take the list's filters through `order_filter_params` and select through
`order_filters.select_orders`, so a file always holds exactly the view it was downloaded from.

REGISTERED BEFORE `order_admin` (router.py). `/orders/shipping.csv` would otherwise be read as
`/orders/{order_id}` and answer a UUID 422.

EDITOR-TIER: the files carry every buyer's email and address. `no-store`, so a shared or proxied
browser never keeps a copy, and the filename comes from a fixed map plus the date, never from the
query, so `q` or `tz` cannot write a header.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession

from .. import order_filters, orders, shipping_csv
from ..order_schemas import OrderFilters, order_filter_params
from ._common import _EDITOR_DEP, _SESSION_DEP

router = APIRouter()

_FILTERS_DEP = Depends(order_filter_params)


def _csv(body: str, filename: str) -> Response:
    return Response(
        body.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "content-disposition": f'attachment; filename="{filename}"',
            "cache-control": "no-store",
        },
    )


@router.get("/orders.csv", response_class=Response)
async def export_orders_csv(
    filters: OrderFilters = _FILTERS_DEP,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> Response:
    """The view's settled orders, one row per line item, for the merchant's own books."""
    order_filters.check(filters)
    zone = await order_filters.shop_zone(session, filters.tz)
    rows, _total = await order_filters.select_orders(session, filters, zone, paged=False)
    lines = await order_filters.order_lines(session, rows)
    body = orders.render_csv([(r, lines.get(r.id, [])) for r in rows])
    return _csv(body, order_filters.csv_filename("orders-books", filters.state, zone))


@router.get("/orders/shipping.csv", response_class=Response)
async def export_shipping_csv(
    filters: OrderFilters = _FILTERS_DEP,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> Response:
    """The view's parcels, one row per order that ships, for a label tool's import."""
    order_filters.check(filters)
    zone = await order_filters.shop_zone(session, filters.tz)
    rows, _total = await order_filters.select_orders(session, filters, zone, paged=False)
    lines = await order_filters.order_lines(session, rows)
    body = shipping_csv.render_shipping_csv([(r, lines.get(r.id, [])) for r in rows], zone)
    return _csv(body, order_filters.csv_filename("orders", filters.state, zone))
