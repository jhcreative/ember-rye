"""Ecom module — which orders a view holds (BACKLOG-0323).

ONE QUERY BUILDER for the Orders list and both CSVs, so a downloaded file can never hold a
different set of orders than the screen it was downloaded from. Every filter is the server's: the
list is a page of 50, and a filter applied in the browser would filter one page and report it as
the whole shop.

THE SHOP'S DAY. `placed_from` / `placed_to` are calendar days, and a day needs a zone. The site's
`site_timezone` wins when it is set (it is what the owner configured); otherwise the Workbench's
own `tz` when this server knows it; otherwise UTC. The same zone dates the CSV rows and names the
file.

SORT IS FIXED BY VIEW. To ship is a packing queue, oldest first. Every other view is newest first.
Ties break on id, so a page boundary never repeats or drops an order.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, time, timedelta
from functools import cache
from typing import Any
from zoneinfo import ZoneInfo, available_timezones

from fastapi import status
from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from core.errors import AppError
from models import SiteSettings

from . import orders
from .models import EcomConfig, EcomTransaction, EcomTransactionLine
from .order_schemas import OrderFilters

_TENANT = "default"

#: The view's name in a CSV filename. A fixed map, never user input (BACKLOG-0323 AC-14).
VIEW_NAMES: dict[str | None, str] = {
    "paid": "to-ship",
    "fulfilled": "shipped",
    "refunded": "refunded",
    None: "all",
}


@cache
def _zones() -> frozenset[str]:
    return frozenset(available_timezones())


def _invalid(message: str) -> AppError:
    return AppError(
        "ORDER_FILTER_INVALID", status=status.HTTP_422_UNPROCESSABLE_CONTENT, message=message
    )


#: The days a filter may name (S4 review #7, Orly I-2). Outside them, a day's start in the shop's
#: zone overflows `datetime` (0001-01-01 west of UTC, 9999-12-31 east of it): a 500, not an answer.
FIRST_DAY, LAST_DAY = date(2000, 1, 1), date(2100, 12, 31)
#: 10,000 pages of 200 is two million orders; past it, OFFSET overflows the database's bigint.
MAX_PAGE = 10_000


def check(f: OrderFilters) -> None:
    """Refuse a filter the server cannot honour, rather than quietly widening the view.

    An unknown `tz` is NOT refused (S4 review #4): it is only the browser's hint, so `shop_zone`
    ignores it for the site's zone, or for UTC, and the owner still gets the list.
    """
    for day in (f.placed_from, f.placed_to):
        if day is not None and not FIRST_DAY <= day <= LAST_DAY:
            raise _invalid("Pick a date between 2000 and 2100.")
    if f.page > MAX_PAGE:
        raise _invalid(f"There is no page past {MAX_PAGE:,}.")
    if f.placed_from and f.placed_to and f.placed_from > f.placed_to:
        raise _invalid("The From date is after the To date.")


async def shop_zone(session: AsyncSession, tz: str | None) -> ZoneInfo:
    site = (await session.execute(select(SiteSettings.site_timezone).limit(1))).scalar()
    for name in (site, tz):
        if name and name in _zones():
            return ZoneInfo(name)
    return ZoneInfo("UTC")


def _day_start(day: date, zone: ZoneInfo) -> datetime:
    # Converted to UTC before it is bound: SQLite drops an offset and compares wall times.
    return datetime.combine(day, time.min, zone).astimezone(UTC)


def _literal(q: str) -> str:
    # ILIKE treats `%` and `_` as wildcards; a buyer's "100%" must find "100%", not everything.
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _search(q: str) -> ColumnElement[bool]:
    contains = f"%{_literal(q)}%"
    clauses = [
        col.ilike(contains, escape="\\")
        for col in (
            EcomTransaction.buyer_email,
            EcomTransaction.ship_name,
            EcomTransaction.ship_city,
            EcomTransaction.ship_postal_code,
        )
    ]
    # The order number is the id's first 8 hex (`orders.order_number`), matched by prefix.
    if len(q) <= 8 and all(c in "0123456789abcdefABCDEF" for c in q):
        hex_id = func.replace(cast(EcomTransaction.id, String), "-", "")
        clauses.append(hex_id.ilike(f"{q}%"))
    return or_(*clauses)


def _where(f: OrderFilters, zone: ZoneInfo) -> list[ColumnElement[bool]]:
    states = (f.state,) if f.state else orders.ORDER_STATES
    where = [EcomTransaction.tenant_id == _TENANT, EcomTransaction.state.in_(states)]
    if f.q:
        where.append(_search(f.q))
    if f.has_note:
        where.append(EcomTransaction.buyer_note.is_not(None))
    if f.gift:
        where.append(EcomTransaction.is_gift.is_(True))
    if f.placed_from:
        where.append(EcomTransaction.created_at >= _day_start(f.placed_from, zone))
    if f.placed_to:
        where.append(
            EcomTransaction.created_at < _day_start(f.placed_to + timedelta(days=1), zone)
        )
    return where


def _order_by(state: str | None) -> tuple[Any, Any]:
    if state == "paid":
        return EcomTransaction.created_at.asc(), EcomTransaction.id.asc()
    return EcomTransaction.created_at.desc(), EcomTransaction.id.desc()


async def select_orders(
    session: AsyncSession, f: OrderFilters, zone: ZoneInfo, *, paged: bool
) -> tuple[list[EcomTransaction], int]:
    """The view's orders in the view's order, and how many the whole view holds."""
    base = select(EcomTransaction).where(*_where(f, zone))
    total = int(
        (await session.execute(select(func.count()).select_from(base.subquery()))).scalar_one()
    )
    stmt = base.order_by(*_order_by(f.state))
    if paged:
        stmt = stmt.offset((f.page - 1) * f.page_size).limit(f.page_size)
    return list((await session.execute(stmt)).scalars().all()), total


async def order_lines(
    session: AsyncSession, rows: list[EcomTransaction]
) -> dict[uuid.UUID, list[EcomTransactionLine]]:
    if not rows:
        return {}
    lines = (
        (
            await session.execute(
                select(EcomTransactionLine)
                .where(EcomTransactionLine.transaction_id.in_([r.id for r in rows]))
                .order_by(EcomTransactionLine.created_at)
            )
        )
        .scalars()
        .all()
    )
    by_txn: dict[uuid.UUID, list[EcomTransactionLine]] = {r.id: [] for r in rows}
    for line in lines:
        by_txn.setdefault(line.transaction_id, []).append(line)
    return by_txn


async def ships_to_country(session: AsyncSession) -> str | None:
    return (
        await session.execute(
            select(EcomConfig.ships_to_country).where(EcomConfig.tenant_id == _TENANT)
        )
    ).scalar()


def csv_filename(stem: str, state: str | None, zone: ZoneInfo) -> str:
    """`{stem}-{view}-{YYYY-MM-DD}.csv`, the date today in the shop's day. Nothing typed."""
    return f"{stem}-{VIEW_NAMES[state]}-{datetime.now(zone).date().isoformat()}.csv"
