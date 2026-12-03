"""Full-text search — GET /api/search (UPM-05 / ADR-0010).

Postgres FTS over the precomputed `pages.search_vector` (maintained by the
migration's trigger). Public, no auth — search is a visitor feature.

Query parsing uses `websearch_to_tsquery` (quotes, `or`, `-` all work and are
SQL-injection-safe — the user string is a bound parameter, never interpolated).
Ranking is `ts_rank_cd`; snippets are `ts_headline` over the same tag-stripped
document the vector is built from. Results carry the page's hierarchical URL.

Postgres-only: the `@@`/tsvector operators do not run on the SQLite test path, so
the result-producing path is verified against a live Postgres. The input-validation
paths (missing/blank q, limit/offset bounds) are unit-tested on SQLite because they
short-circuit before any FTS query executes.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import Float, cast, func, literal, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnClause

from core.db import get_session
from models import Page
from schemas.search import SearchResult

router = APIRouter(prefix="/api/search", tags=["search"])

_SESSION_DEP = Depends(get_session, scope="function")

# `search_vector` is intentionally NOT on the ORM model (TSVECTOR would break the
# SQLite create_all test path). Reference it as a bare column — this query only
# ever runs on Postgres, where the migration created the column + GIN index.
# The text-search config must be emitted as a SQL literal (a `regconfig`), NOT a
# bound parameter: `websearch_to_tsquery($1::varchar, …)` fails to resolve the
# overload (no websearch_to_tsquery(varchar, varchar) exists) — Postgres needs the
# literal `'english'` it can coerce to regconfig. literal_column emits it inline.
_CONFIG: ColumnClause[Any] = literal_column("'english'")
# Qualified as `pages.search_vector` (BACKLOG-0538): the query joins `pages` to itself for the
# parent, and a bare name is ambiguous there.
_SEARCH_VECTOR: ColumnClause[Any] = literal_column("pages.search_vector")


@router.get(
    "",
    response_model=list[SearchResult],
    summary="Full-text search over pages (public).",
)
async def search(
    q: str = Query(
        ...,
        max_length=200,
        description="Search query (websearch syntax). Capped at 200 chars (Orly, UPM-05): "
        "an unbounded query on a public endpoint is needless parse cost.",
    ),
    limit: int = Query(20, ge=1, le=50, description="Max results (1–50)."),
    offset: int = Query(0, ge=0, description="Result offset for pagination."),
    session: AsyncSession = _SESSION_DEP,
) -> list[SearchResult]:
    """AC-UPM05.02/.03.

    Missing `q` → 422 (required param). Blank/whitespace `q` → 200 with `[]` (a
    blank search is not an error). `limit`/`offset` out of range → 422.
    """
    if not q.strip():
        return []

    tsquery = func.websearch_to_tsquery(_CONFIG, q)
    # The headline document mirrors the indexed vector's source: title + the
    # tag-stripped html, so snippets read as content, not markup.
    doc = func.concat_ws(
        literal(" "),
        Page.title,
        func.regexp_replace(Page.html, literal("<[^>]+>"), literal(" "), literal("g")),
    )
    rank = func.ts_rank_cd(_SEARCH_VECTOR, tsquery)
    # BACKLOG-0538 — the parent is joined in the query, as PUBLISHED. A published child under
    # a draft pillar is unreachable (its URL 404s, the page list omits it), and listing it
    # here would publish the draft pillar's slug. Filtering in SQL keeps limit/offset honest:
    # a page of results counts only rows a visitor can open.
    parent = aliased(Page)

    stmt = (
        select(
            Page.slug,
            Page.title,
            parent.slug.label("parent_slug"),
            func.ts_headline(_CONFIG, doc, tsquery).label("headline"),
            cast(rank, Float).label("rank"),
        )
        .outerjoin(parent, parent.id == Page.parent_id)
        .where(_SEARCH_VECTOR.op("@@")(tsquery))
        # Public search never surfaces drafts — a draft page is invisible to the
        # public read endpoints, and search is one of them (ADR-0010 status gate).
        .where(Page.status == "published")
        .where(or_(Page.parent_id.is_(None), parent.status == "published"))
        .order_by(rank.desc(), Page.updated_at.desc())
        .limit(limit)
        .offset(offset)
    )
    rows = (await session.execute(stmt)).all()

    return [
        SearchResult(
            slug=r.slug,
            title=r.title,
            parent_slug=r.parent_slug,
            url=f"/{r.parent_slug}/{r.slug}" if r.parent_slug is not None else f"/{r.slug}",
            headline=r.headline,
            rank=float(r.rank),
        )
        for r in rows
    ]
