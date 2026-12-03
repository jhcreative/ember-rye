"""Feed data endpoints — /api/feeds* (Plan 1).

  GET  /api/feeds/data     — public; resolve a page's named binding, return its
                             items (honest-status envelope). Same-origin endpoint
                             the SSR loop and the (Plan 2) custom-JS widget call.
  POST /api/feeds/refresh  — admin; invalidate the cache for a binding and refetch.

ECOM-REV-01 — on-site reviews (the service is `core/reviews.py`):
  POST /api/feeds/reviews                       — public; one pending submission (202).
  GET  /api/feeds/reviews/submissions           — editor; the list + per-feed pending counts.
  POST /api/feeds/reviews/submissions/{id}      — editor; approve → the record joins the
                                                   feed; reject → kept with the reason.

SSRF posture (load-bearing): neither endpoint accepts a URL. The caller names a
page (`page_slug` [+ `parent_slug`]) and a binding `name`; the server reads the
URL from the page's stored `feeds` binding. A caller can therefore only fetch
feeds an editor already configured — never an arbitrary address. The resolve-time
SSRF guard in the connector is the second layer.

Honest status (PQ-5): the envelope's `status` reflects reality —
ok / empty / stale / error — and on failure `items` is empty or last-good, never
fabricated. A 200 is always returned for a resolved binding (the feed *binding*
exists); the *feed* health lives in `status`, so the page can render an honest
state without treating a flaky upstream as an HTTP error.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Form,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import RedirectResponse
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core import reviews
from core.audit import record_event
from core.auth import require_editor
from core.config import get_settings
from core.db import get_session
from core.errors import AppError
from core.integrations.base import MAX_ITEMS_PER_FEED, FeedError
from core.integrations.cache import FetchOutcome, fetch_cached, invalidate
from core.integrations.feed_import import (
    FeedImportError,
    discover_fields,
    normalize_upload,
    reviews_csv_template,
)
from core.integrations.module import ModuleFeedConnector
from core.integrations.module_feeds import module_feed_scopes, module_feed_sources
from core.integrations.registry import cache_key, get_connector
from core.integrations.static import (
    RESERVED_RECORD_KEYS,
    StaticConnector,
    fields_from_records,
)
from core.integrations.tag_syndication import (
    tag_count_providers,
    tag_syndication_providers,
    tag_syndication_providers_by_key,
)
from core.rate_limit import (
    checkout_limiter,
    feeds_tags_limiter,
    make_external_rate_limit_dependency,
    make_rate_limit_dependency,
)
from core.request_context import client_ip
from models import Page, SiteSettings, Tag
from schemas.feed_date import item_field
from schemas.feeds import (
    FEED_ITEM_FIELDS,
    MAX_FEED_COUNT,
    RSS_FEED_FIELDS,
    FeedBinding,
    FeedData,
    FeedImportResult,
    FeedInspectField,
    FeedInspectRequest,
    FeedInspectResult,
    FeedItem,
    FeedStatus,
    ModuleFeedBinding,
    ModuleFeedInspectRequest,
    ModuleFeedScope,
    ModuleFeedSource,
    ReviewDatasetOut,
    ReviewDecisionIn,
    ReviewDecisionOut,
    ReviewSubmissionIn,
    ReviewSubmissionList,
    ReviewSubmissionOut,
    ReviewSubmissionRead,
    RssFeedBinding,
    StaticFeedBinding,
    TagFeedSummary,
    validate_feed_binding,
)
from schemas.pages import PageErrorResponse

router = APIRouter(prefix="/api/feeds", tags=["feeds"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)

_404_DOC = {
    "model": PageErrorResponse,
    "description": "No such page, or no binding by that name on the page.",
}


## `_resolve_page` (page-slug → Page, top-level or child) was removed here BIND-01
## (2026-08-17) — feeds no longer resolve from a page at all (see `_binding_or_404`
## below), so its only two call sites in this file are gone. `routers/pages.py` has
## its own copy for its own purposes; this was never shared with it.


async def _site_settings_row(session: AsyncSession) -> SiteSettings:
    """The singleton site-settings row (id=1) — seeded by migration, always present
    post-migrate (models/site_settings.py). A plain select, no get-or-create: unlike
    routers/site_settings.py's own `_settings()` (which tolerates a missing row for
    defence-in-depth on its own write path), every instance old enough to run BIND-01's
    migration already has the row, so a missing one here is a real defect worth a 500,
    not a silent auto-create that could mask a bad migration."""
    row = (
        await session.execute(select(SiteSettings).where(SiteSettings.id == 1))
    ).scalar_one_or_none()
    if row is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return row


def _binding_or_404(site: SiteSettings, name: str) -> FeedBinding:
    """Find the named binding in the site's feed registry, or 404 UNKNOWN_FEED.

    BIND-01 (2026-08-17): feeds moved from page-scoped (`page.feeds`) to site-scoped
    (`site_settings.feeds`) — one registry, referenced by name from any page's content,
    the same "configure once, place anywhere" model galleries now share (John's call:
    no page-specific version, only placement). The binding is still the only source of
    a feed's URL — the SSRF boundary is unchanged, just relocated. `validate_feed_binding`
    routes the stored jsonb to its concrete kind (a legacy binding with no `kind`
    validates as rss — no migration, ADR-0033 §2).
    """
    for raw in site.feeds or []:
        if isinstance(raw, dict) and raw.get("name") == name:
            return validate_feed_binding(raw)
    raise AppError("UNKNOWN_FEED", status=status.HTTP_404_NOT_FOUND)


def _to_feed_data(
    name: str, binding: RssFeedBinding, outcome: FetchOutcome, count: int | None = None
) -> FeedData:
    """Map a cache FetchOutcome (rss fetch path) to the honest-status FeedData envelope.

    Items are dumped to open field-maps (FeedData.items is `list[dict]` now, §6) — the
    dumped FeedItem carries the same well-known keys, so authored RSS loops are unchanged.
    `fields` is the stable RSS field set; RSS declares no aggregate.

    `count`, when given, overrides `binding.count` — a page BLOCK's own "Show N" can ask
    for more (or fewer) than the binding's default without editing the binding itself
    (BACKLOG-0090: the block-level override was silently capped at the binding default
    because this truncation happened before the block ever got a say).
    """
    window = count if count is not None else binding.count
    items = [item.model_dump(mode="json") for item in outcome.items[:window]]
    st: FeedStatus
    if outcome.failed and outcome.stale:
        st = "stale"
    elif outcome.failed:
        st = "error"
    elif not items:
        st = "empty"
    else:
        st = "ok"
    return FeedData(
        name=name,
        status=st,
        items=items,
        fetched_at=outcome.fetched_at,
        fields=list(RSS_FEED_FIELDS),
        aggregate=None,
    )


def _static_feed_data(name: str, binding: StaticFeedBinding, count: int | None = None) -> FeedData:
    """Build the FeedData envelope for a static feed — stored records, no fetch.

    Honest status is `ok` (records present) or `empty` only — a static feed fetches
    nothing, so `stale`/`error` are unreachable by construction (HS-3, HS-4). Fields
    are discovered from the records; the aggregate is the declared summary if the
    feed carries one (never recomputed — PQ-5).

    `count`, when given, overrides `binding.count` (see `_to_feed_data`'s docstring —
    same BACKLOG-0090 fix, same reason).
    """
    connector = StaticConnector(binding)
    items = connector.records()[: count if count is not None else binding.count]
    return FeedData(
        name=name,
        status="ok" if items else "empty",
        items=items,
        fetched_at=binding.meta.fetched_at if binding.meta else None,
        fields=connector.fields(),
        aggregate=connector.aggregate(),
    )


async def _module_feed_data(
    name: str, binding: ModuleFeedBinding, count: int | None = None
) -> FeedData:
    """Build the FeedData envelope for a module feed — an in-process provider call.

    No fetch, no cache (§10): the provider is called per request. Honest status is
    `ok` (items) / `empty` (0 items) / `error` (provider missing or raised) — a
    provider failure returns an honest error envelope, never a 5xx (HS-5/HS-6). Fields
    are inferred from the returned records (untrusted → no raw-HTML path, escaped at
    render), the same conservative inference the static feed uses.

    `count`, when given, overrides `binding.count` (see `_to_feed_data`'s docstring —
    same BACKLOG-0090 fix, same reason).
    """
    connector = ModuleFeedConnector(binding.module_key, binding.feed_ref, binding.scope)
    try:
        records = (await connector.fetch())[: count if count is not None else binding.count]
    except FeedError:
        return FeedData(name=name, status="error", items=[], fields=[], aggregate=None)
    return FeedData(
        name=name,
        status="ok" if records else "empty",
        items=records,
        fetched_at=None,
        fields=fields_from_records(records),
        aggregate=None,
    )


@router.get(
    "/data",
    response_model=FeedData,
    responses={404: _404_DOC},
    summary="Resolve a site feed binding by name and return its items (honest status).",
)
async def get_feed_data(
    name: str = Query(..., description="Binding name (matches {{#feed.NAME}})."),
    page_slug: str | None = Query(
        default=None,
        description=(
            "Accepted for URL/caller compatibility (BIND-01, 2026-08-17) but no longer used "
            "for resolution — feeds are a site-level registry now, not page-scoped, so which "
            "page is asking no longer changes the answer. Kept optional rather than removed: "
            "existing admin-authored custom-JS widgets (see module docstring) may still send "
            "it, and a query param an endpoint silently ignores is safer than one that 422s."
        ),
    ),
    parent_slug: str | None = Query(
        default=None, description="Unused as of BIND-01; see page_slug."
    ),
    count: int | None = Query(
        default=None,
        ge=1,
        le=100,
        description=(
            "Overrides the binding's own default count — a page BLOCK's 'Show N' asking "
            "for more or fewer items than the binding declares (BACKLOG-0090)."
        ),
    ),
    session: AsyncSession = _SESSION_DEP,
) -> FeedData:
    """Public — return the items for one configured feed binding (honest status).

    Static feeds resolve directly from their stored records (no fetch, no cache);
    fetch-based kinds (rss) go through the single-flight TTL cache.
    """
    site = await _site_settings_row(session)
    binding = _binding_or_404(site, name)
    # BACKLOG-0243 — end the read before a module provider opens its own session or an rss
    # fetch goes out. Holding this connection while the provider asked for a second is the
    # hold-and-wait 0236 found on the tag feed: ~15 concurrent requests deadlock the pool and
    # every page 504s until the 30 s pool timeout breaks it. The binding is already a parsed
    # value, so nothing below needs this session.
    await session.commit()
    if isinstance(binding, StaticFeedBinding):
        return _static_feed_data(name, binding, count)
    if isinstance(binding, ModuleFeedBinding):
        return await _module_feed_data(name, binding, count)
    outcome = await fetch_cached(
        cache_key(binding),
        get_connector(binding),
        ttl=get_settings().FEED_CACHE_TTL_SECONDS,
    )
    return _to_feed_data(name, binding, outcome, count)


@router.post(
    "/refresh",
    response_model=FeedData,
    responses={401: {"model": PageErrorResponse}, 404: _404_DOC},
    summary="Admin: invalidate a binding's cache and refetch now.",
)
async def refresh_feed(
    name: str = Query(...),
    page_slug: str | None = Query(default=None, description="Unused as of BIND-01; see GET /data."),
    parent_slug: str | None = Query(
        default=None, description="Unused as of BIND-01; see GET /data."
    ),
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> FeedData:
    """Admin — drop the cached entry so the next fetch is fresh, then fetch.

    Lets the editor's 'Refresh' button warm the cache after a content change
    without waiting for the TTL to lapse.
    """
    site = await _site_settings_row(session)
    binding = _binding_or_404(site, name)
    await session.commit()  # BACKLOG-0243 — as get_feed_data: release before a provider or fetch
    if isinstance(binding, StaticFeedBinding):
        # Static refresh is a no-op — there is no cache to invalidate and nothing
        # to refetch; "refresh" for stored data is re-upload/edit. Return current.
        return _static_feed_data(name, binding)
    if isinstance(binding, ModuleFeedBinding):
        # Module refresh re-calls the provider (no shared cache to invalidate in v1).
        return await _module_feed_data(name, binding)
    invalidate(cache_key(binding))
    outcome = await fetch_cached(
        cache_key(binding),
        get_connector(binding),
        ttl=get_settings().FEED_CACHE_TTL_SECONDS,
    )
    return _to_feed_data(name, binding, outcome)


def _build_inspect_fields(items: list[FeedItem]) -> list[FeedInspectField]:
    """For each templatable item field, report whether the fetched feed populates it and a
    short real example — so the composer surfaces THIS feed's actual fields (FEEDS-02b)."""
    out: list[FeedInspectField] = []
    for name, label, kind in FEED_ITEM_FIELDS:
        populated = False
        example = ""
        for item in items:
            value = item_field(item, name)
            if value is None:
                continue
            text = (value.isoformat() if isinstance(value, datetime) else str(value)).strip()
            if text:
                populated = True
                example = text[:160]
                break
        out.append(
            FeedInspectField(
                name=name, label=label, kind=kind, populated=populated, example=example
            )
        )
    return out


@router.get(
    "/module-scopes",
    response_model=list[ModuleFeedScope],
    responses={401: {"model": PageErrorResponse}},
    summary="Admin: the narrowings a module feed offers right now.",
)
async def module_feed_scope_options(
    module_key: str,
    feed_ref: str,
    _claims: dict[str, Any] = _EDITOR_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> list[ModuleFeedScope]:
    """The second selector's options — "All providers" plus each narrowing the module offers.

    A GET, not a POST, because it is a read with no body and its result is the same for
    every caller: the module's own view of what exists.

    `[]` is honest and common: a feed with no scopes and a module that registered none look
    the same to an author, and in both cases the right UI is a selector offering only "All".
    """
    # BACKLOG-0245 (e): the editor check read through this request's session (the same cached
    # session), and the module's provider opens its own. End the read first, or one editor
    # request holds two pooled connections at once (the 0236/0243 hold-and-wait).
    await session.commit()
    return await module_feed_scopes(module_key, feed_ref)


@router.post(
    "/inspect-module",
    response_model=FeedInspectResult,
    responses={401: {"model": PageErrorResponse}, 422: {"model": PageErrorResponse}},
    summary="Admin: sample a MODULE feed and report its templatable item fields.",
)
async def inspect_module_feed(
    body: ModuleFeedInspectRequest,
    _claims: dict[str, Any] = _EDITOR_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> FeedInspectResult:
    """Admin — call a module's in-process feed provider and return the fields its records
    populate + one real sample, so the composer templates against the ACTUAL feed.

    ## Why this endpoint exists

    `/inspect` is RSS-only by construction — it inspects a URL. A module feed has none, so
    the composer skipped discovery entirely for it and the author got two empty template
    editors with no chips and no preview: the tokens existed (`{{image_url}}`, `{{regions}}`)
    and nothing told anyone their names. That is what John hit — "modules dont expose the
    HTML/CSS templating in feeds like RSS does". The editors were never the gap; discovery was.

    No network, so none of `/inspect`'s guard applies and none of it is claimed: this calls a
    provider the module registered in-process (ADR-0034 §3). It stays admin-only anyway,
    because it reads real content.

    Honest status (PQ-5), matching `/inspect`: a missing provider or one that raises is
    `error` with no sample — never a fabricated item, never a 5xx for a module's problem.
    """
    await session.commit()  # BACKLOG-0245 (e): end the editor check's read, as above
    connector = ModuleFeedConnector(body.module_key, body.feed_ref, body.scope)
    try:
        records = await connector.fetch()
    except FeedError:
        return FeedInspectResult(status="error", fields=[], sample=None, item_count=0)

    if not records:
        return FeedInspectResult(status="empty", fields=[], sample=None, item_count=0)

    # `fields_from_records` unions keys across ALL records, not just the first — the same
    # reason the render side stopped keying on one record: an optional key (a provider
    # without a portrait) would otherwise be invisible to the author precisely when they
    # most need `{{^image_url}}`.
    discovered = fields_from_records(records)
    # Renderer-owned keys are dropped from the sample as well as from `fields` (ADR-0084).
    # `sample_record` is the author's example row; a key the field list says does not exist has
    # no business appearing in it, and a list value would print here as Python's repr.
    sample = {
        k: str(v) for k, v in records[0].items() if v is not None and k not in RESERVED_RECORD_KEYS
    }
    fields = [
        FeedInspectField(
            name=f.name,
            # An open record's key IS its author-facing name; there is no label vocabulary to
            # map it through, and inventing one would drift from the token they must type.
            label=f.name,
            kind=f.kind,
            populated=any(str(r.get(f.name, "")).strip() for r in records),
            example=str(sample.get(f.name, ""))[:120],
        )
        for f in discovered
    ]
    return FeedInspectResult(
        status="ok",
        fields=fields,
        sample=None,
        sample_record=sample,
        item_count=len(records),
    )


@router.post(
    "/inspect",
    response_model=FeedInspectResult,
    responses={401: {"model": PageErrorResponse}, 422: {"model": PageErrorResponse}},
    summary="Admin: fetch a feed URL and report its templatable item fields + a sample.",
)
async def inspect_feed(
    body: FeedInspectRequest,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> FeedInspectResult:
    """Admin — live-fetch a feed URL and return which item fields it populates + one real
    sample item, so the per-feed composer templates against the ACTUAL feed (FEEDS-02b).

    Read-only: nothing is stored. Unlike /data and /refresh (which read the URL from a
    stored binding), inspect takes the URL from the caller — but it is admin-only AND runs
    the SAME production fetch path, so the resolve-time SSRF guard (assert_safe_public_url,
    re-checked on every redirect hop), the timeout, and the byte cap all apply. Honest
    status (PQ-5): a fetch/parse/guard failure returns status='error' with no sample —
    never a fabricated item, and never a 5xx for an upstream problem.
    """
    # Build a transient RSS binding so we reuse the exact registry connector (SSRF guard +
    # timeout + byte cap + defusedxml parse). Inspect is RSS-only — it inspects a URL;
    # static/module feeds discover fields from their own records/provider. Nothing persisted.
    binding = RssFeedBinding(name="inspect", url=body.url, count=MAX_FEED_COUNT)
    try:
        items = await get_connector(binding).fetch()
    except FeedError:
        # Every fetch failure (incl. the urlguard UnsafeFeedURL, re-raised as FeedError)
        # lands here → honest error envelope so the composer can say "couldn't read it".
        return FeedInspectResult(status="error", fields=_build_inspect_fields([]), sample=None)
    return FeedInspectResult(
        status="ok" if items else "empty",
        fields=_build_inspect_fields(items),
        sample=items[0] if items else None,
        item_count=len(items),
        fetched_at=datetime.now(UTC),
    )


# ---- Import (FEEDS-03b): parse author-supplied data → normalized static records ----

_FORMAT_FORM = Form(..., description="Upload format: 'google_json' (reviews export) or 'csv'.")
_FEED_TYPE_FORM = Form(..., description="Static feed type: 'reviews' or 'custom'.")


@router.post(
    "/import",
    response_model=FeedImportResult,
    responses={
        401: {"model": PageErrorResponse},
        413: {"model": PageErrorResponse, "description": "Upload exceeds FEED_IMPORT_MAX_BYTES."},
        422: {
            "model": PageErrorResponse,
            "description": "Fatal parse — nothing returned as records.",
        },
    },
    summary="Admin: parse a reviews/custom upload into normalized static records (partial-accept).",
)
async def import_feed(
    file: UploadFile,
    format: Literal["google_json", "csv"] = _FORMAT_FORM,
    feed_type: Literal["reviews", "custom"] = _FEED_TYPE_FORM,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> FeedImportResult:
    """Admin — parse an upload → normalized records + an honest FeedImportResult.

    Stateless (like /inspect): nothing is persisted; the editor saves the binding
    through the page-update path. Bounded read (413) then a two-tier outcome — a
    fatal parse is 422 (nothing usable); row-level failures are partial-accept
    (good rows returned, bad rows in `skipped` with reasons — never swallowed, DOD-5).
    """
    cap = get_settings().FEED_IMPORT_MAX_BYTES
    # Bounded read — one byte over is enough to reject without buffering an
    # unbounded upload (the media.py / Providers-OOM pattern; Orly BP-6).
    raw = await file.read(cap + 1)
    if len(raw) > cap:
        raise AppError("FEED_IMPORT_TOO_LARGE", status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    try:
        # BACKLOG-0533: the parse is CPU-bound, so it runs in the threadpool, off the event loop.
        resolved_type, meta, records, skipped = await run_in_threadpool(
            normalize_upload, raw, format, feed_type
        )
    except FeedImportError as exc:
        # Fatal parse (FEED_IMPORT_INVALID, or FEED_IMPORT_TOO_WIDE): honest 422, never a 5xx.
        raise AppError(
            exc.code, status=status.HTTP_422_UNPROCESSABLE_ENTITY, message=str(exc)
        ) from exc

    return FeedImportResult(
        status="ok" if records else "empty",
        feed_type=resolved_type,
        meta=meta,
        records=records,
        accepted=len(records),
        skipped=skipped,
        fields=discover_fields(records),
    )


@router.get(
    "/templates/reviews.csv",
    responses={401: {"model": PageErrorResponse}},
    summary="Admin: download the reviews CSV template (header row = the field mapping).",
)
async def reviews_template(_claims: dict[str, Any] = _EDITOR_DEP) -> Response:
    """Admin — the reviews CSV template: one header row. Filling it is how a
    non-technical author produces schema.org-ready data (contract §7)."""
    return Response(
        content=reviews_csv_template(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="reviews.csv"'},
    )


@router.get(
    "/module-sources",
    response_model=list[ModuleFeedSource],
    responses={401: {"model": PageErrorResponse}},
    summary="Admin: list the feeds installed modules declare (honest-empty when none).",
)
async def get_module_sources(_claims: dict[str, Any] = _EDITOR_DEP) -> list[ModuleFeedSource]:
    """Admin — the feeds installed modules declare, for the editor's "From a module" picker.

    Returns the BUILD-TIME manifest (ADR-0029 deterministic install; no runtime probing).
    `[]` when no installed module declares feeds — the honest-empty case (SD-7): the editor
    hides/disables the option and says why, rather than offering an empty menu (PQ-5).
    """
    return module_feed_sources()


def _syndication_sort_key(record: dict[str, object]) -> datetime:
    """`published_at` (ISO string) → a sortable datetime; missing/unparseable sorts last."""
    floor = datetime(1970, 1, 1, tzinfo=UTC)
    pub = record.get("published_at")
    if not isinstance(pub, str):
        return floor
    try:
        return datetime.fromisoformat(pub)
    except ValueError:
        return floor


async def _tag_records(slug: str) -> list[dict[str, object]]:
    """Every provider's items in core tag `slug`, newest-first, capped at the feed's limit.
    One provider raising is contained: its items are dropped, the others still count."""
    records: list[dict[str, object]] = []
    for provider in tag_syndication_providers():
        try:
            records += await provider(slug, MAX_ITEMS_PER_FEED)
        except FeedError:
            continue
    records.sort(key=_syndication_sort_key, reverse=True)
    return records[:MAX_ITEMS_PER_FEED]


@router.get(
    "/tags",
    response_model=list[TagFeedSummary],
    summary="Public: every core tag with the number of items its outbound feed carries.",
    dependencies=[Depends(make_external_rate_limit_dependency(feeds_tags_limiter))],
    responses={429: {"description": "External per-IP limit (10 per minute) reached."}},
)
async def tag_feed_summary(session: AsyncSession = _SESSION_DEP) -> list[TagFeedSummary]:
    """Public: every core tag, ordered by name, with `item_count`, the number of items
    `GET /api/feeds/tag/{slug}` would return for it now (BACKLOG-0236).

    This exists so a caller that needs to know which tag feeds are non-empty (the AEO
    artifacts) makes ONE request, not one per tag. The per-tag fan-out it replaces exhausted the
    DB pool. The tags are read and the read transaction is ended before any provider runs, and
    the providers are called one tag at a time. A request therefore holds at most one pooled
    connection at any moment, whatever the number of tags.

    Not cached here, deliberately (BACKLOG-0243 AC-4): a server cache would show a tag edit
    stale for its window. The cost is kept flat instead (BACKLOG-0247). A module that registers
    a tag COUNTER answers for every tag in one grouped query; only a module without one is asked
    tag by tag. So with the shipped modules a call is one tag query plus one query per module,
    whatever the number of tags. Its only caller, the AEO artifacts, is internal and also caches
    for 5 minutes. An external caller is held to 10 calls a minute (`feeds_tags_limiter`).
    Before this, 200 tags and 30 concurrent external calls kept every cold artifact build at 503.
    """
    tags = (await session.execute(select(Tag.slug, Tag.name).order_by(Tag.name))).all()
    await session.commit()  # release the connection before the providers open their own
    counters = tag_count_providers()
    totals: dict[str, int] = {}
    for module_key, provider in tag_syndication_providers_by_key().items():
        counter = counters.get(module_key)
        if counter is not None:
            try:
                counted = await counter()
            except FeedError:
                continue  # same containment as `_tag_records`: that module contributes nothing
            for slug, n in counted.items():
                totals[slug] = totals.get(slug, 0) + n
            continue
        for slug, _name in tags:  # no counter: this module is asked tag by tag, as before
            try:
                n = len(await provider(slug, MAX_ITEMS_PER_FEED))
            except FeedError:
                continue  # as `_tag_records`: this module adds nothing to THIS tag
            totals[slug] = totals.get(slug, 0) + n
    return [
        TagFeedSummary(
            slug=slug, name=name, item_count=min(totals.get(slug, 0), MAX_ITEMS_PER_FEED)
        )
        for slug, name in tags
    ]


@router.get(
    "/tag/{slug}",
    response_model=FeedData,
    responses={404: _404_DOC},
    summary="Public: the outbound syndication feed for a core tag — every module's items in it.",
)
async def tag_feed(slug: str, session: AsyncSession = _SESSION_DEP) -> FeedData:
    """Public — the items every installed module has placed in core tag `slug`, aggregated
    newest-first (ADR-0034). Core-generic: it calls every registered tag-syndication
    provider (core/integrations/tag_syndication.py) and merges, so a new module contributes
    its tagged items with no change here. Trusted-by-render (escaped in the serializer); no
    fetch, no cache, no SSRF — each provider reads its own DB in-process.

    An UNKNOWN core tag → 404 (syndication is keyed on real Page Tags); an existing tag with
    nothing placed in it → a valid EMPTY feed, never a 200 masking a bad slug (honest, PQ-5).
    One module's provider raising is contained — its items are dropped, the others still
    render (a single module never sinks the whole public feed).
    """
    tag_id = (await session.execute(select(Tag.id).where(Tag.slug == slug))).scalar_one_or_none()
    if tag_id is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    # BACKLOG-0236 — end the read transaction BEFORE the providers run. Each provider opens its
    # own session; while this one still held its connection, every request needed TWO at once.
    # Enough concurrent requests then each held one and waited for a second: a hold-and-wait
    # deadlock on the pool that only the 30 s pool timeout broke, with every page 504ing
    # meanwhile. Committing returns the connection, so a request never holds more than one.
    await session.commit()

    records = await _tag_records(slug)
    return FeedData(
        name=slug,
        status="ok" if records else "empty",
        items=records,
        fetched_at=datetime.now(UTC),
        fields=fields_from_records(records),
        aggregate=None,
    )


# ── ECOM-REV-01 — on-site reviews ──────────────────────────────────────────────────────────

# Keyed on the visitor's /64 for IPv6 (Orly, 2026-09-17): per-address keying is walked
# around for free on a residential v6 allocation.
_REVIEW_WRITE_LIMIT_DEP = Depends(
    make_rate_limit_dependency(checkout_limiter, key_of=reviews.visitor_key)
)
_ACCEPTED_BODY_DOC = {
    "description": "Accepted and pending a human's decision (also the honeypot's answer).",
}
#: A review is a name, five stars and 600 characters — a few KB at most with the encoding
#: overhead. Anything bigger is refused before it is parsed (Caddy's 12 MB ceiling is for
#: media uploads, not this).
REVIEW_BODY_MAX_BYTES = 16 * 1024


async def _page_path(session: AsyncSession, page: Page) -> str:
    """The public path a no-JS submit returns to: `/`, `/slug`, or `/parent/slug`."""
    if page.is_home:
        return "/"
    if page.parent_id is None:
        return f"/{page.slug}"
    parent = (
        await session.execute(select(Page.slug).where(Page.id == page.parent_id))
    ).scalar_one()
    return f"/{parent}/{page.slug}"


async def _submission_body(request: Request) -> tuple[ReviewSubmissionIn, bool]:
    """The form's body as the schema, from JSON (the panel) or form-encoding (JS off).

    Returns the parsed body and whether it was a plain form post — the no-JS path gets a
    303 back to the page instead of JSON, because a browser that posted a form is waiting
    for a page. Validation failures on either path are the same 422 shape.
    """
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > REVIEW_BODY_MAX_BYTES:
        raise AppError("PAYLOAD_TOO_LARGE", status=413)
    content_type = request.headers.get("content-type", "")
    # urlencoded only — the form is a plain <form method="post"> (its default encoding);
    # multipart would have Starlette spool file parts we have no use for.
    is_form = content_type.startswith("application/x-www-form-urlencoded")
    try:
        raw: object = (
            {k: v for k, v in (await request.form()).items() if isinstance(v, str)}
            if is_form
            else await request.json()
        )
    except ValueError as exc:
        # Not JSON at all (a text/plain probe, truncated bytes): a client error, said so —
        # never a 500 for the attacker to count.
        raise AppError("VALIDATION_ERROR", status=422, message="body is not JSON") from exc
    try:
        return ReviewSubmissionIn.model_validate(raw), is_form
    except ValidationError as exc:
        raise RequestValidationError(exc.errors()) from exc


@router.post(
    "/reviews",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ReviewSubmissionOut,
    responses={
        202: _ACCEPTED_BODY_DOC,
        303: {"description": "A form-encoded (JS-off) submit: back to the page, #review-form."},
        413: {"model": PageErrorResponse, "description": "Body over 16 KB."},
        404: {
            "model": PageErrorResponse,
            "description": "No such published page, or no such feed.",
        },
        422: {
            "description": "Out of bounds, or the page does not place a reviews feed by that name."
        },
        429: {
            "model": PageErrorResponse,
            "description": "Per-IP limiter, or the 3-per-page-per-12h cap.",
        },
    },
    summary="Leave a review — public; pending until a human approves it in the workbench.",
    dependencies=[_REVIEW_WRITE_LIMIT_DEP],
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {"schema": ReviewSubmissionIn.model_json_schema()},
                "application/x-www-form-urlencoded": {
                    "schema": ReviewSubmissionIn.model_json_schema()
                },
            },
        }
    },
)
async def submit_review(
    request: Request,
    background: BackgroundTasks,
    session: AsyncSession = _SESSION_DEP,
) -> Response:
    """202, not 201: the review is recorded, but nothing public was created — it waits for
    Heather. Nothing about "pending" leaks to the public page; the JS panel and the no-JS
    page both say the same thing: thanks, it is waiting to be read.

    The body arrives as JSON from the panel or form-encoded from the plain `<form
    method="post">` the page carries with JS off (ALT-03's fallback); both validate as
    `ReviewSubmissionIn`. A form post is answered with a 303 to the page (`?review=sent
    #review-form`), a JSON post with the 202 body. The honeypot answer on either path is
    BYTE-IDENTICAL to success (Orly: a 204 was one bit a bot could read), stored nowhere.
    """
    body, is_form = await _submission_body(request)
    settings = get_settings()
    site = await _site_settings_row(session)
    stored = await reviews.submit(
        session, settings, body=body, site=site, client_ip=client_ip(request)
    )
    page = (await session.execute(select(Page).where(Page.id == body.page_id))).scalar_one()
    back = f"{await _page_path(session, page)}?review=sent#review-form"
    if stored is not None:
        row, first_in_queue = stored
        await session.commit()
        # Queued AFTER the commit so the owner is never told about a row that rolled back;
        # and only for the first of a queue — a queue with mail waiting gets no more mail.
        if first_in_queue:
            background.add_task(
                reviews.notify,
                settings,
                row=row,
                page_title=page.title or page.slug,
                site_name=site.site_title or "",
            )
    if is_form:
        return RedirectResponse(back, status_code=status.HTTP_303_SEE_OTHER)
    return Response(
        content=ReviewSubmissionOut().model_dump_json(),
        media_type="application/json",
        status_code=status.HTTP_202_ACCEPTED,
    )


@router.get(
    "/reviews/submissions",
    response_model=ReviewSubmissionList,
    summary="Editor — submissions newest-first (default: pending) + per-feed pending counts.",
)
async def list_review_submissions(
    feed_name: str | None = Query(default=None, max_length=40),
    page_id: uuid.UUID | None = Query(  # noqa: B008 — FastAPI's own idiom, as the siblings
        default=None,
        description="Only this page's submissions — the per-sellable Reviews tab (ECOM-REV-02).",
    ),
    submission_status: str | None = Query(
        default="pending",
        alias="status",
        pattern="^(pending|approved|rejected|all)$",
        description="Which rows; `all` for the decided ones too.",
    ),
    limit: int = Query(default=100, ge=1, le=500),
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ReviewSubmissionList:
    """One call for the Feeds tab: `pending_by_feed` paints **Pending (n)** on every reviews
    feed's row, `items` fills the row's panel. Bounded — a review queue is small by
    construction (the cap), and 500 unread reviews is a problem the list will make visible
    rather than one it should page through."""
    from models import FeedReviewSubmission

    stmt = (
        select(FeedReviewSubmission).order_by(FeedReviewSubmission.submitted_at.desc()).limit(limit)
    )
    if feed_name:
        stmt = stmt.where(FeedReviewSubmission.feed_name == feed_name)
    if page_id is not None:
        stmt = stmt.where(FeedReviewSubmission.page_id == page_id)
    if submission_status and submission_status != "all":
        stmt = stmt.where(FeedReviewSubmission.status == submission_status)
    rows = (await session.execute(stmt)).scalars().all()
    return ReviewSubmissionList(
        items=[ReviewSubmissionRead.model_validate(r) for r in rows],
        pending_by_feed=await reviews.pending_counts(session),
    )


@router.post(
    "/reviews/submissions/{submission_id}",
    response_model=ReviewDecisionOut,
    responses={
        404: {"model": PageErrorResponse, "description": "No such submission."},
        409: {
            "model": PageErrorResponse,
            "description": "Already decided — decisions are terminal.",
        },
        422: {"description": "A reject with no reason, or the feed can no longer take the record."},
    },
    summary="Editor — approve (the record joins the feed) or reject (kept, with the reason).",
)
async def decide_review_submission(
    submission_id: uuid.UUID,
    body: ReviewDecisionIn,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> ReviewDecisionOut:
    """Approve appends a `ReviewItem` at the head of the feed's records — `source: "on-site"`,
    `published_at` = now — through the binding's own validation, and folds the declared
    summary forward when the feed carries one, so the section, the band's count and the
    card's stars change together on the next render (AC-REV.05). The feed's `meta`
    survives because this path never touches the envelope except to extend its summary.
    """
    row = await reviews.submission_or_404(session, submission_id)
    site = await _site_settings_row(session)
    actor = claims.get("sub")
    await reviews.decide(
        session, row=row, site=site, decision=body.decision, note=body.note, actor=actor
    )
    await record_event(
        session,
        action=f"feed.review.{body.decision}",
        actor=actor,
        actor_ip=client_ip(request),
        target_type="feed_review_submission",
        target_id=str(row.id),
        detail={"feed_name": row.feed_name, "rating": row.rating},
        commit=False,
    )
    await session.commit()
    await session.refresh(row)
    await session.refresh(site)
    return ReviewDecisionOut(
        submission=ReviewSubmissionRead.model_validate(row),
        feed=reviews.reviews_binding(site, row.feed_name),
    )


@router.get(
    "/reviews/dataset",
    response_model=ReviewDatasetOut,
    responses={404: {"model": PageErrorResponse, "description": "No such page."}},
    summary="Editor — a page's review dataset: submissions in every state + imported records.",
)
async def review_dataset(
    page_id: uuid.UUID = Query(  # noqa: B008 — FastAPI's own idiom, as the siblings
        description="The page whose reviews these are — a sellable (ECOM-REV-02)."
    ),
    limit: int = Query(default=500, ge=1, le=500),
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ReviewDatasetOut:
    """ONE read for the Reviews tab (ECOM-REV-02): the page's `feed_review_submissions` rows
    (any state) and the imported records of every reviews feed the page places, newest first.
    An approved on-site review lives in both stores and is listed once, from the submissions
    side, with its decision. The Feeds tab keeps its own view — what a feed is CONFIGURED to
    carry; this is what the product's reviews are."""
    page = (await session.execute(select(Page).where(Page.id == page_id))).scalar_one_or_none()
    if page is None:
        raise AppError("NOT_FOUND", status=404)
    site = await _site_settings_row(session)
    items, stamped = await reviews.dataset_for_page(session, site=site, page=page, limit=limit)
    if stamped:
        # Ids given to records that had none — persisted, so the delete below can find them.
        await session.commit()
    return ReviewDatasetOut(items=items)


@router.delete(
    "/reviews/dataset/{record_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={404: {"model": PageErrorResponse, "description": "No such review on this page."}},
    summary="Editor — delete one review of a page by identity, imported or on-site.",
)
async def delete_review_from_dataset(
    record_id: str,
    request: Request,
    page_id: uuid.UUID = Query(  # noqa: B008 — FastAPI's own idiom, as the siblings
        description="The page the review belongs to — scopes which feeds are searched."
    ),
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> Response:
    """The Reviews tab's delete (ECOM-REV-02), resolved by identity: a submission with this id
    → the submissions path (an approved one takes its feed record with it and unfolds the
    summary); otherwise an imported record with this id in a reviews feed the page places →
    removed, the declared summary unfolded by its rating. Neither → 404. One endpoint, so the
    tab never has to know which store a row came from."""
    page = (await session.execute(select(Page).where(Page.id == page_id))).scalar_one_or_none()
    if page is None:
        raise AppError("NOT_FOUND", status=404)
    site = await _site_settings_row(session)
    actor = claims.get("sub")
    detail: dict[str, object]
    try:
        submission_id = uuid.UUID(record_id)
    except ValueError:
        submission_id = None
    from models import FeedReviewSubmission

    row = None
    if submission_id is not None:
        # SCOPED TO THE PAGE THE URL NAMES (BACKLOG-0181 #1). The route promises "one review of
        # a page"; a submission id from another page must be a 404 here, not a delete — the
        # `page_id` the tab sends is the scope, on both stores.
        row = (
            await session.execute(
                select(FeedReviewSubmission).where(
                    FeedReviewSubmission.id == submission_id,
                    FeedReviewSubmission.page_id == page_id,
                )
            )
        ).scalar_one_or_none()
    if row is not None:
        removed = await reviews.delete(session, row=row, site=site)
        detail = {
            "kind": "on-site",
            "feed_name": row.feed_name,
            "was": row.status,
            "record_removed": removed,
            # BACKLOG-0181 #2 — the feed itself was gone from the registry; the row still went.
            "feed_missing": removed is None,
        }
    else:
        removed_record = reviews.remove_record_by_id(site, page, record_id)
        if removed_record is None:
            raise AppError("NOT_FOUND", status=404)
        feed_name, on_site = removed_record
        detail = (
            # BACKLOG-0185 — an on-site record with no submission row: the record path, said so.
            {"kind": "on-site", "feed_name": feed_name, "submission_missing": True}
            if on_site
            else {"kind": "imported", "feed_name": feed_name}
        )
    await record_event(
        session,
        action="feed.review.delete",
        actor=actor,
        actor_ip=client_ip(request),
        target_type="feed_review",
        target_id=record_id,
        detail=detail,
        commit=False,
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/reviews/submissions/{submission_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={404: {"model": PageErrorResponse, "description": "No such submission."}},
    summary="Editor — delete a submission; an approved one leaves its feed too.",
)
async def delete_review_submission(
    submission_id: uuid.UUID,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> Response:
    """ECOM-REV-02 — the Reviews tab's delete, any state. Pending and rejected rows simply
    go. An approved row also takes the `ReviewItem` it became out of the feed (found by id —
    the record carries the submission's own) and unfolds the declared summary by the one
    rating approval folded in, so the page, the band and the card's stars all move back
    together. 204: nothing to return; the tab reloads its list. Idempotent on the feed side:
    a record an author already removed in the Feeds editor is simply not there."""
    row = await reviews.submission_or_404(session, submission_id)
    site = await _site_settings_row(session)
    actor = claims.get("sub")
    removed = await reviews.delete(session, row=row, site=site)
    await record_event(
        session,
        action="feed.review.delete",
        actor=actor,
        actor_ip=client_ip(request),
        target_type="feed_review_submission",
        target_id=str(submission_id),
        detail={
            "feed_name": row.feed_name,
            "was": row.status,
            "record_removed": removed,
            "feed_missing": removed is None,
        },
        commit=False,
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
