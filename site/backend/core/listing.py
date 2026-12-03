"""Reusable list pagination / sort / filter — the shared engine for list endpoints.

This generalizes the bounded-query idiom already proven in `routers/search.py`
(capped limit/offset, user text passed as a bound parameter and never
interpolated) into one dependency + helpers every list endpoint can share, so the
safety properties are written and reviewed ONCE.

Pieces:
  - `list_query`     — a FastAPI dependency parsing ?limit&offset&sort&q with the
                       same bounds search.py uses (Orly: bound the public parse cost).
  - `apply_search`   — adds the free-text filter (the count-affecting WHERE).
  - `total_count`    — COUNT(*) over the filtered statement, before the page window.
  - `apply_sort_page`— adds the whitelisted ORDER BY + LIMIT/OFFSET for one page.

Typical use in a router:

    base = apply_search(select(Tag), q, searchable=[Tag.name, Tag.slug])
    total = await total_count(session, base)
    rows = (await session.execute(
        apply_sort_page(base, q, sortable=SORTABLE, default_order=Tag.name)
    )).scalars().all()
    return ListEnvelope(items=[...], total=total, limit=q.limit, offset=q.offset)

──────────────────────────────────────────────────────────────────────────────
SECURITY — why sort goes through a whitelist, and why that lives here.

`sort` arrives from the client as "<key>:<dir>". We must NEVER hand that key to
`order_by` directly. SQLAlchemy's `order_by(text(user_input))` (or building a
column from a user string) is a classic injection / information-disclosure sink:

  - Injection: a crafted ORDER BY clause can carry a subquery or function call.
  - Disclosure: ordering by an arbitrary column lets an attacker probe which
    columns exist (200 vs 422) and infer values via the resulting row order, even
    on columns never returned in the payload.
  - DoS: ordering by a large unindexed/sensitive column turns a cheap list into
    an expensive scan.

The defense: each endpoint passes an explicit `sortable` map of
{public_key: Column}. A `sort` key absent from that map is rejected with 422
before any SQL is built — the client may only sort by columns the endpoint opted
in, named by a public alias that need not match the real column name. Direction is
reduced to a hard asc/desc; it is never interpolated. This is the same principle
as search.py binding `q` as a parameter: user input SELECTS from a fixed set, it
never BECOMES SQL.
──────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import Query, status
from sqlalchemy import (
    OrderByList,
    Select,
    SQLColumnExpression,
    UnaryExpression,
    asc,
    desc,
    func,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError

# A column the caller has explicitly opted in as sortable/searchable. Typed loosely
# (Any) because these are heterogeneous ORM columns; the safety comes from the
# whitelist membership check, not the type.
SortMap = dict[str, "SQLColumnExpression[Any]"]


@dataclass(frozen=True)
class ListQuery:
    """Parsed, bounds-checked list params. Built by the `list_query` dependency."""

    limit: int
    offset: int
    sort: str | None
    q: str | None


def list_query(
    limit: int = Query(50, ge=1, le=200, description="Page size (1–200)."),
    offset: int = Query(0, ge=0, description="Row offset for pagination."),
    sort: str | None = Query(
        None,
        max_length=64,
        description=(
            "Sort as '<key>:<dir>' (dir asc|desc). Key is validated against the "
            "endpoint's whitelist."
        ),
        examples=["name:asc"],
    ),
    q: str | None = Query(
        None,
        max_length=200,
        description=(
            "Free-text filter. Capped at 200 chars (Orly): an unbounded scan on a "
            "public endpoint is needless cost."
        ),
    ),
) -> ListQuery:
    """FastAPI dependency. FastAPI enforces the ge/le bounds → 422 on violation,
    exactly like search.py's limit/offset, before any handler code runs."""
    return ListQuery(limit=limit, offset=offset, sort=sort, q=q)


def apply_search(
    stmt: Select[Any],
    query: ListQuery,
    *,
    searchable: list[SQLColumnExpression[Any]] | None = None,
) -> Select[Any]:
    """Add the free-text filter to `stmt` (the part that changes the row count).

    The needle is wrapped as a BOUND PARAMETER `%q%` and matched case-insensitively
    across the `searchable` columns with an OR group — the user string is never
    interpolated into SQL (same safety as search.py). A blank/absent `q` is a
    no-op. Apply this BEFORE counting so `total` reflects the filtered set.
    """
    if query.q and query.q.strip() and searchable:
        needle = f"%{query.q.strip()}%"
        stmt = stmt.where(or_(*[col.ilike(needle) for col in searchable]))
    return stmt


def _resolved_order(
    sort: str | None, sortable: SortMap
) -> UnaryExpression[Any] | OrderByList | None:
    """Resolve the client's 'key:dir' to a whitelisted, directioned ORDER BY term.

    Returns None when no sort is requested. Raises 422 when the key is not in the
    endpoint's whitelist — we refuse to order by anything the endpoint did not
    explicitly allow, so a hand-crafted ?sort= can never reach `order_by` with an
    arbitrary column (see the SECURITY note at the top of this module). A malformed
    or missing direction defaults to ascending rather than erroring — it is not
    worth a 422.
    """
    if not sort:
        return None
    key, _, direction = sort.partition(":")
    col = sortable.get(key)
    if col is None:
        # Unknown sort key — reject before building SQL. Same VALIDATION_ERROR
        # envelope the rest of the API uses (core.errors / AppError).
        raise AppError("VALIDATION_ERROR", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
    return desc(col) if direction == "desc" else asc(col)


def apply_sort_page(
    stmt: Select[Any],
    query: ListQuery,
    *,
    sortable: SortMap,
    default_order: SQLColumnExpression[Any] | list[SQLColumnExpression[Any]] | None = None,
) -> Select[Any]:
    """Add the whitelisted ORDER BY + LIMIT/OFFSET to `stmt` for one page.

    When the client requests no sort, `default_order` keeps results deterministic —
    a list must not jitter between pages. ALWAYS pass a `default_order` for any
    paginated endpoint: without a stable order, offset pagination can repeat or skip
    rows across pages.
    """
    order = _resolved_order(query.sort, sortable)
    if order is not None:
        stmt = stmt.order_by(order)
    elif default_order is not None:
        terms = default_order if isinstance(default_order, list) else [default_order]
        stmt = stmt.order_by(*terms)
    return stmt.limit(query.limit).offset(query.offset)


async def total_count(session: AsyncSession, stmt: Select[Any]) -> int:
    """COUNT(*) over the FILTERED statement, before limit/offset.

    Strips any ORDER BY (irrelevant to a count, and some dialects reject ordering
    by a column outside the count projection) and wraps the SELECT as a subquery,
    so the count reflects exactly the rows the same filters return — including
    GROUP BY selects, where it counts the grouped rows. Pass the post-`apply_search`
    statement here, NOT the post-`apply_sort_page` one (the latter is already
    windowed).
    """
    count_stmt = select(func.count()).select_from(stmt.order_by(None).subquery())
    return int((await session.execute(count_stmt)).scalar_one())
