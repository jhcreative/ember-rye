"""Providers module API — /api/modules/providers/* (MOD-01, ADR-0029).

  GET    /regions                 — public list (seeded vocab: states + DC)
  PUT    /regions/served          — editor picks which of them THIS SITE serves
  GET    /services                — public list with provider_count
  POST   /services                — editor create
  PUT    /services/{slug}         — editor update (name; slug immutable)
  DELETE /services/{slug}         — editor delete (detaches; providers survive)
  GET    /                        — public filtered list (?service=&region=, AND)
  GET    /{slug}                  — public single provider
  POST   /                        — editor create (set-reconciled links)
  PUT    /{slug}                  — editor update (set-reconciled links)
  DELETE /{slug}                  — editor delete
  POST   /import                  — editor CSV bulk import (transactional, T-I6)

ORM-only, explicit joins (no relationship() — same async discipline as core).
List reads are N+1-free: regions/services/portraits for the returned provider set are
batch-loaded in one query each, then assembled in Python. Writes gate on
require_editor (ADR-0027); reads are public (a directory is public content).

Within-module imports are relative (`.models`); core imports are absolute
(`core.*`, `models` = core media) — so the module is portable to whatever
absolute package path the scaffold vendors it under.
"""

from __future__ import annotations

import re
import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, UploadFile, status
from sqlalchemy import delete, func, select, true, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import require_editor
from core.db import get_session
from core.errors import AppError
from core.storage import get_storage
from models import Media, Tag

from . import feeds as _feeds  # noqa: F401 — import registers the module feed provider (FEEDS-03d)
from .csv_import import (
    MAX_UPLOAD_BYTES,
    CsvImportError,
    ParsedProviderRow,
    parse_providers_csv,
)
from .models import (
    Provider,
    Region,
    Service,
    provider_regions,
    provider_services,
    provider_tags,
)
from .schemas import (
    FeaturedService,
    ImportResult,
    ImportRowResult,
    MediaRef,
    ProviderContact,
    ProviderErrorResponse,
    ProviderRead,
    ProviderWrite,
    RegionRead,
    ServedRegionsUpdate,
    ServiceCreate,
    ServiceLite,
    ServiceRead,
    ServiceUpdate,
    TagRef,
)

router = APIRouter(prefix="/api/modules/providers", tags=["providers"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)

_401_DOC = {"model": ProviderErrorResponse, "description": "Editor authentication required."}
_404_DOC = {"model": ProviderErrorResponse, "description": "Not found."}
_422_DOC = {"model": ProviderErrorResponse, "description": "Validation failure."}


def _raise_422() -> None:
    raise AppError("VALIDATION_ERROR", status=status.HTTP_422_UNPROCESSABLE_CONTENT)


# ---- slug helpers --------------------------------------------------------------

_SLUG_STRIP = re.compile(r"[^a-z0-9]+")


def _slugify(name: str) -> str:
    """Derive a slug from a name: lowercase, non-alphanumerics → hyphens, trim."""
    base = _SLUG_STRIP.sub("-", name.lower()).strip("-")
    return base or "provider"


async def _unique_provider_slug(session: AsyncSession, desired: str) -> str:
    """Return `desired` or, on collision, `desired-2`, `-3`, … (never mutate silently
    without a suffix the caller can see reflected in the response)."""
    existing = set(
        (
            await session.execute(
                select(Provider.slug).where(Provider.slug.like(f"{desired}%"))
            )
        )
        .scalars()
        .all()
    )
    if desired not in existing:
        return desired
    n = 2
    while f"{desired}-{n}" in existing:
        n += 1
    return f"{desired}-{n}"


# ---- lookups -------------------------------------------------------------------


async def _service_or_404(session: AsyncSession, slug: str) -> Service:
    svc = (
        await session.execute(select(Service).where(Service.slug == slug))
    ).scalar_one_or_none()
    if svc is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return svc


async def _provider_or_404(session: AsyncSession, slug: str) -> Provider:
    p = (
        await session.execute(select(Provider).where(Provider.slug == slug))
    ).scalar_one_or_none()
    if p is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return p


# ---- set-reconciliation (region/service links) ---------------------------------


async def _lookup_region_ids(
    session: AsyncSession, codes: list[str]
) -> tuple[list[uuid.UUID], list[str]]:
    """Map region codes → (resolved ids, unknown codes). Non-raising — the CRUD
    path turns any unknown into a 422, the import path turns it into a skip-reason."""
    if not codes:
        return [], []
    # Region codes are seeded uppercase ('CA'); normalise the input so a CSV with
    # 'ca' resolves instead of being reported "unknown region" (author-friendly).
    wanted = list(dict.fromkeys(c.strip().upper() for c in codes if c.strip()))
    rows = {
        code: rid
        for rid, code in (
            await session.execute(
                select(Region.id, Region.code).where(Region.code.in_(wanted))
            )
        ).all()
    }
    ids = [rows[c] for c in wanted if c in rows]
    unknown = [c for c in wanted if c not in rows]
    return ids, unknown


async def _lookup_service_ids(
    session: AsyncSession, slugs: list[str]
) -> tuple[list[uuid.UUID], list[str]]:
    if not slugs:
        return [], []
    wanted = list(dict.fromkeys(slugs))
    rows = {
        slug: sid
        for sid, slug in (
            await session.execute(
                select(Service.id, Service.slug).where(Service.slug.in_(wanted))
            )
        ).all()
    }
    ids = [rows[s] for s in wanted if s in rows]
    unknown = [s for s in wanted if s not in rows]
    return ids, unknown


async def _resolve_region_ids(session: AsyncSession, codes: list[str]) -> list[uuid.UUID]:
    """CRUD path: map codes → ids, any unknown fails the whole write (422)."""
    ids, unknown = await _lookup_region_ids(session, codes)
    if unknown:
        _raise_422()
    return ids


async def _resolve_service_ids(session: AsyncSession, slugs: list[str]) -> list[uuid.UUID]:
    """CRUD path: map slugs → ids, any unknown fails the whole write (422)."""
    ids, unknown = await _lookup_service_ids(session, slugs)
    if unknown:
        _raise_422()
    return ids


async def _resolve_tag_ids(
    session: AsyncSession, tag_ids: list[uuid.UUID]
) -> list[uuid.UUID]:
    """CRUD path: validate placement tag ids against the CORE `tags` table (MOD-03).
    Any id that names no existing tag fails the whole write (422) — the same atomic,
    no-partial-links rule as region/service. De-duped, order-preserved."""
    if not tag_ids:
        return []
    wanted = list(dict.fromkeys(tag_ids))
    known = set(
        (
            await session.execute(select(Tag.id).where(Tag.id.in_(wanted)))
        )
        .scalars()
        .all()
    )
    if any(tid not in known for tid in wanted):
        _raise_422()
    return wanted


async def _resolve_featured_service(
    session: AsyncSession, featured: FeaturedService | None
) -> tuple[uuid.UUID | None, str | None]:
    """CRUD path: map `featured_service.service_slug` -> id for storage (FEEDS-04).

    HOTFIX (John, 2026-08-19): this resolver — and the two call sites below that wire its
    result onto `Provider.featured_service_id`/`featured_service_url` — did not exist.
    `ProviderWrite.featured_service` was validated by the schema and accepted 200 by both
    `create_provider` and `update_provider`, but neither handler ever read it off `body` onto
    the row, so it silently never persisted while every other field on the same request
    (name, contact, region_codes, service_slugs) saved correctly. `_assemble_reads` had the
    matching gap on the read side — see the featured-service fetch added there.

    The schema's own `model_validator` already confirmed `featured.service_slug` is one of
    `body.service_slugs` before this runs, and the caller already resolved that whole list to
    ids via `_resolve_service_ids` (422 on any unknown) — so a lookup miss here would mean
    the two resolutions disagreed about what "known" means, not a genuinely unknown slug.
    Queried directly rather than pulled out of that already-resolved list by matching index,
    so this stays correct even if that list's ordering assumption ever stops holding.
    """
    if featured is None:
        return None, None
    sid = (
        await session.execute(select(Service.id).where(Service.slug == featured.service_slug))
    ).scalar_one_or_none()
    if sid is None:
        _raise_422()
    return sid, featured.url


async def _set_provider_links(
    session: AsyncSession,
    provider_id: uuid.UUID,
    region_ids: list[uuid.UUID],
    service_ids: list[uuid.UUID],
    tag_ids: list[uuid.UUID],
) -> None:
    """Reconcile all three join tables to the desired sets (clear + re-insert). Simpler
    than a diff and correct — the sets are small (a provider's states, services, and
    placement tags). `tag_ids` is the placement set (MOD-03); the CSV-import path passes
    [] (no tag column in the D1 import)."""
    await session.execute(
        delete(provider_regions).where(provider_regions.c.provider_id == provider_id)
    )
    await session.execute(
        delete(provider_services).where(provider_services.c.provider_id == provider_id)
    )
    await session.execute(
        delete(provider_tags).where(provider_tags.c.provider_id == provider_id)
    )
    for rid in region_ids:
        await session.execute(
            provider_regions.insert().values(provider_id=provider_id, region_id=rid)
        )
    for sid in service_ids:
        await session.execute(
            provider_services.insert().values(provider_id=provider_id, service_id=sid)
        )
    for tid in tag_ids:
        await session.execute(
            provider_tags.insert().values(provider_id=provider_id, tag_id=tid)
        )


# ---- read assembly (N+1-free) --------------------------------------------------


async def _assemble_reads(
    session: AsyncSession, providers: list[Provider]
) -> list[ProviderRead]:
    """Build ProviderRead for a set of providers with ONE query per related set —
    no per-provider round-trip (PQ-3). Used by both the list and single-GET paths."""
    if not providers:
        return []
    ids = [p.id for p in providers]

    # Regions per provider — one grouped fetch.
    region_rows = (
        await session.execute(
            select(provider_regions.c.provider_id, Region.code, Region.name)
            .join(Region, Region.id == provider_regions.c.region_id)
            .where(provider_regions.c.provider_id.in_(ids))
        )
    ).all()
    regions_by: dict[uuid.UUID, list[RegionRead]] = {}
    for pid, code, name in region_rows:
        regions_by.setdefault(pid, []).append(RegionRead(code=code, name=name))

    # Services per provider — one grouped fetch.
    service_rows = (
        await session.execute(
            select(provider_services.c.provider_id, Service.slug, Service.name)
            .join(Service, Service.id == provider_services.c.service_id)
            .where(provider_services.c.provider_id.in_(ids))
        )
    ).all()
    services_by: dict[uuid.UUID, list[ServiceLite]] = {}
    for pid, slug, name in service_rows:
        services_by.setdefault(pid, []).append(ServiceLite(slug=slug, name=name))

    # Placements (core Page Tags) per provider — one grouped fetch (MOD-03). Joins the
    # module-owned provider_tags to the CORE tags table; N+1-free like regions/services.
    placement_rows = (
        await session.execute(
            select(
                provider_tags.c.provider_id, Tag.id, Tag.slug, Tag.name
            )
            .join(Tag, Tag.id == provider_tags.c.tag_id)
            .where(provider_tags.c.provider_id.in_(ids))
        )
    ).all()
    placements_by: dict[uuid.UUID, list[TagRef]] = {}
    for pid, tid, slug, name in placement_rows:
        placements_by.setdefault(pid, []).append(TagRef(id=tid, slug=slug, name=name))

    # Featured service (FEEDS-04) — one grouped fetch over the referenced service ids,
    # same N+1-free shape as regions/services/placements above. HOTFIX (John, 2026-08-19):
    # this fetch, and the featured_service= below, were the read-side half of the same gap
    # `_resolve_featured_service` fixes on write — ProviderRead defaulted the field to None
    # unconditionally, so even a correctly-saved featured service could never be read back.
    featured_ids = [p.featured_service_id for p in providers if p.featured_service_id is not None]
    featured_slug_by_id: dict[uuid.UUID, str] = {}
    if featured_ids:
        featured_slug_by_id = dict(
            (
                await session.execute(
                    select(Service.id, Service.slug).where(Service.id.in_(featured_ids))
                )
            ).all()
        )

    # Portraits — one fetch over the referenced media ids.
    image_ids = [p.image_media_id for p in providers if p.image_media_id is not None]
    media_by: dict[uuid.UUID, MediaRef] = {}
    if image_ids:
        storage = get_storage()
        media_rows = (
            await session.execute(select(Media).where(Media.id.in_(image_ids)))
        ).scalars().all()
        for m in media_rows:
            # URL is derived from storage (local-served in dev, signed Storage Box
            # URL in prod) — same source the core media router uses (ADR-0009). The alt is
            # the library's (`media.alt`, BACKLOG-0251), or None; the directory cards still
            # render alt="" (decorative, ProviderSearch.tsx), the House Band page uses it.
            media_by[m.id] = MediaRef(
                id=m.id,
                url=storage.url_for(m.storage_key),
                alt=m.alt,
            )

    out: list[ProviderRead] = []
    for p in providers:
        out.append(
            ProviderRead(
                id=p.id,
                slug=p.slug,
                name=p.name,
                description=p.description,
                contact=ProviderContact(
                    email=p.contact_email,
                    phone=p.contact_phone,
                    website=p.contact_website,
                ),
                image=media_by.get(p.image_media_id) if p.image_media_id else None,
                regions=sorted(regions_by.get(p.id, []), key=lambda r: r.name),
                services=sorted(services_by.get(p.id, []), key=lambda s: s.name),
                featured_service=(
                    FeaturedService(
                        service_slug=featured_slug_by_id[p.featured_service_id],
                        url=p.featured_service_url,
                    )
                    if p.featured_service_id is not None
                    and p.featured_service_url is not None
                    and p.featured_service_id in featured_slug_by_id
                    else None
                ),
                placements=sorted(placements_by.get(p.id, []), key=lambda t: t.name),
                created_at=p.created_at,
                updated_at=p.updated_at,
            )
        )
    return out


# ============================ REGIONS ==========================================


@router.get("/regions", response_model=list[RegionRead], summary="List served regions.")
async def list_regions(session: AsyncSession = _SESSION_DEP) -> list[RegionRead]:
    """Public list with provider_count — one grouped aggregate, no N+1 (mirrors services).

    Returns EVERY seeded region, counted. Filtering to the populated ones is the caller's
    job, and deliberately so: the public directory shows only regions somebody serves,
    while the author form has to offer all of them — otherwise the first provider in a
    new state could never be assigned it, and the vocabulary could never grow.
    """
    stmt = (
        select(Region, func.count(provider_regions.c.provider_id))
        .outerjoin(provider_regions, provider_regions.c.region_id == Region.id)
        .group_by(Region.id)
        .order_by(Region.name)
    )
    rows = (await session.execute(stmt)).all()
    return [
        RegionRead(code=r.code, name=r.name, served=r.served, provider_count=count)
        for r, count in rows
    ]


@router.put(
    "/regions/served",
    response_model=list[RegionRead],
    responses={401: _401_DOC, 422: _422_DOC},
    summary="Set which regions this site serves. Picks from the canonical vocabulary.",
)
async def set_served_regions(
    body: ServedRegionsUpdate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> list[RegionRead]:
    """Claim and release canonical regions — never create or destroy one.

    A PICKER, NOT A CREATOR (John's call, 2026-08-12; BACKLOG-0077 recorded both routes).
    `+Location` looks like `+Service` and is not the same verb: a Service is a taxonomy the
    author writes, a Region is seeded canonical vocabulary whose `code` is the natural key
    the CSV import and the portability seam both address regions by. Letting an author mint
    one would widen the `UNIQUE(code)` surface that has already cost this module a round
    trip (BACKLOG-0035, `Key (code)=(BC) already exists`).

    SET-RECONCILED, matching `ProviderWrite.region_codes`: the body is the whole desired
    set and anything absent is released. Two smaller endpoints (POST one, DELETE one) would
    make "the site serves exactly these" three round trips and a window in which it serves
    neither the old set nor the new.

    AN UNKNOWN CODE FAILS THE WHOLE WRITE (422), it is not skipped. A partial success here
    would leave the site serving a set the author never asked for, and — because the only
    way to send an unknown code is to send one that is not in the canonical vocabulary —
    silently dropping it would be the endpoint quietly declining to say the vocabulary
    cannot grow this way.
    """
    ids, unknown = await _lookup_region_ids(session, body.region_codes)
    if unknown:
        raise AppError(
            "VALIDATION_ERROR",
            status=status.HTTP_422_UNPROCESSABLE_CONTENT,
            message=f"unknown region(s): {', '.join(unknown)}",
        )
    # Two statements, not a row-by-row loop: release everything outside the set, claim
    # everything inside it. Idempotent, and it cannot leave a half-applied set behind.
    await session.execute(
        update(Region).where(Region.id.notin_(ids) if ids else true()).values(served=False)
    )
    if ids:
        await session.execute(update(Region).where(Region.id.in_(ids)).values(served=True))
    await session.commit()
    return await list_regions(session)


# ============================ SERVICES =========================================


@router.get("/services", response_model=list[ServiceRead], summary="List services.")
async def list_services(session: AsyncSession = _SESSION_DEP) -> list[ServiceRead]:
    """Public list with provider_count — one grouped aggregate, no N+1."""
    stmt = (
        select(Service, func.count(provider_services.c.provider_id))
        .outerjoin(provider_services, provider_services.c.service_id == Service.id)
        .group_by(Service.id)
        .order_by(Service.name)
    )
    rows = (await session.execute(stmt)).all()
    return [
        ServiceRead.of(s, count)
        for s, count in rows
    ]


@router.post(
    "/services",
    response_model=ServiceRead,
    status_code=status.HTTP_201_CREATED,
    responses={401: _401_DOC, 422: _422_DOC},
    summary="Create a service.",
)
async def create_service(
    body: ServiceCreate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ServiceRead:
    exists = (
        await session.execute(select(Service.id).where(Service.slug == body.slug))
    ).scalar_one_or_none()
    if exists is not None:
        _raise_422()
    svc = Service(slug=body.slug, name=body.name)
    session.add(svc)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        _raise_422()
    await session.refresh(svc)
    return ServiceRead.of(svc, 0)


@router.put(
    "/services/{slug}",
    response_model=ServiceRead,
    responses={401: _401_DOC, 404: _404_DOC},
    summary="Update a service name (slug immutable).",
)
async def update_service(
    slug: str,
    body: ServiceUpdate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ServiceRead:
    svc = await _service_or_404(session, slug)
    svc.name = body.name
    await session.flush()
    await session.refresh(svc)
    count = (
        await session.execute(
            select(func.count())
            .select_from(provider_services)
            .where(provider_services.c.service_id == svc.id)
        )
    ).scalar_one()
    return ServiceRead.of(svc, count)


@router.delete(
    "/services/{slug}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={401: _401_DOC, 404: _404_DOC},
    summary="Delete a service. Detaches from providers; providers survive.",
)
async def delete_service(
    slug: str,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> None:
    svc = await _service_or_404(session, slug)
    # Explicit join clear (the CASCADE is the prod backstop; SQLite doesn't
    # enforce FKs by default — same discipline as tags).
    await session.execute(
        delete(provider_services).where(provider_services.c.service_id == svc.id)
    )
    await session.delete(svc)


# ============================ PROVIDERS ========================================

#: Ceiling on values per filter axis (Orly, DOD-3 2026-08-10). Comfortably above any real
#: vocabulary — the region set is 62 and services are author-created in the dozens — so a
#: request that exceeds it is not a user filtering, it is a client to say no to.
MAX_FILTER_VALUES = 64


@router.get(
    "",
    response_model=list[ProviderRead],
    responses={422: _422_DOC},
    summary="List providers filtered by service and/or region (OR within, AND across).",
)
async def list_providers(
    service: Annotated[list[str] | None, Query(max_length=MAX_FILTER_VALUES)] = None,
    region: Annotated[list[str] | None, Query(max_length=MAX_FILTER_VALUES)] = None,
    session: AsyncSession = _SESSION_DEP,
) -> list[ProviderRead]:
    """Filtered list (AC-MOD01.15).

    Each axis accepts a REPEATED parameter and ORs within itself; the two axes AND with
    each other. `?service=kitchen&service=band&region=NY&region=MA` reads as
    "(kitchen OR band) AND (New York OR Massachusetts)".

    OR-within is the only reading that makes sense of a multi-select on one axis: nobody
    is a chef AND a bass player, so ANDing two services would always return nothing and
    the control would look broken. Across axes AND is equally forced — a location and a
    discipline are independent narrowings.

    A single value still parses as a one-item list, so `?service=kitchen` behaves exactly
    as it did before this became multi-valued — no client had to change.

    BOUNDED (Orly, DOD-3 review 2026-08-10). A repeated query parameter is untrusted input
    with no natural ceiling: without a cap a client could send thousands of `?service=`
    values and turn each axis into a thousand-element `IN` clause. `MAX_FILTER_VALUES` caps
    both axes at the API edge, so an oversized request is a 422 before it reaches the
    database rather than a query the database has to think about. This module already caps
    its other untrusted input the same way (MAX_ROWS / MAX_UPLOAD_BYTES in csv_import).

    Unknown filter value → 422 (a client error, not an empty 200): silently dropping a
    slug nobody recognises would report "no matches" for a question we never asked.
    """
    stmt = select(Provider)

    if service:
        svc_ids = (
            await session.execute(select(Service.id).where(Service.slug.in_(service)))
        ).scalars().all()
        # Every slug must resolve. Comparing against the DEDUPED input so a client that
        # repeats a value is not treated as passing an unknown one.
        if len(svc_ids) != len(set(service)):
            _raise_422()
        stmt = stmt.where(
            Provider.id.in_(
                select(provider_services.c.provider_id).where(
                    provider_services.c.service_id.in_(svc_ids)
                )
            )
        )

    if region:
        reg_ids = (
            await session.execute(select(Region.id).where(Region.code.in_(region)))
        ).scalars().all()
        if len(reg_ids) != len(set(region)):
            _raise_422()
        stmt = stmt.where(
            Provider.id.in_(
                select(provider_regions.c.provider_id).where(
                    provider_regions.c.region_id.in_(reg_ids)
                )
            )
        )

    providers = (
        await session.execute(stmt.order_by(Provider.name))
    ).scalars().all()
    return await _assemble_reads(session, list(providers))


@router.get(
    "/{slug}",
    response_model=ProviderRead,
    responses={404: _404_DOC},
    summary="Get a single provider.",
)
async def get_provider(
    slug: str, session: AsyncSession = _SESSION_DEP
) -> ProviderRead:
    p = await _provider_or_404(session, slug)
    reads = await _assemble_reads(session, [p])
    return reads[0]


async def _validate_image(session: AsyncSession, image_media_id: uuid.UUID | None) -> None:
    """An image_media_id, if given, must reference an existing media row (else 422)."""
    if image_media_id is None:
        return
    exists = (
        await session.execute(select(Media.id).where(Media.id == image_media_id))
    ).scalar_one_or_none()
    if exists is None:
        _raise_422()


@router.post(
    "",
    response_model=ProviderRead,
    status_code=status.HTTP_201_CREATED,
    responses={401: _401_DOC, 422: _422_DOC},
    summary="Create a provider.",
)
async def create_provider(
    body: ProviderWrite,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ProviderRead:
    # Resolve links FIRST — an unknown region/service/tag must fail the whole write
    # before any row is inserted (atomic, no partial link state).
    region_ids = await _resolve_region_ids(session, body.region_codes)
    service_ids = await _resolve_service_ids(session, body.service_slugs)
    tag_ids = await _resolve_tag_ids(session, body.tag_ids)
    await _validate_image(session, body.image_media_id)
    featured_service_id, featured_service_url = await _resolve_featured_service(
        session, body.featured_service
    )

    desired = body.slug or _slugify(body.name)
    slug = await _unique_provider_slug(session, desired)

    provider = Provider(
        slug=slug,
        name=body.name,
        description=body.description,
        contact_email=body.contact.email,
        contact_phone=body.contact.phone,
        contact_website=body.contact.website,
        image_media_id=body.image_media_id,
        featured_service_id=featured_service_id,
        featured_service_url=featured_service_url,
    )
    session.add(provider)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        _raise_422()
    await _set_provider_links(session, provider.id, region_ids, service_ids, tag_ids)
    await session.flush()
    reads = await _assemble_reads(session, [provider])
    return reads[0]


@router.put(
    "/{slug}",
    response_model=ProviderRead,
    responses={401: _401_DOC, 404: _404_DOC, 422: _422_DOC},
    summary="Update a provider (slug immutable; links set-reconciled).",
)
async def update_provider(
    slug: str,
    body: ProviderWrite,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ProviderRead:
    provider = await _provider_or_404(session, slug)
    region_ids = await _resolve_region_ids(session, body.region_codes)
    service_ids = await _resolve_service_ids(session, body.service_slugs)
    tag_ids = await _resolve_tag_ids(session, body.tag_ids)
    await _validate_image(session, body.image_media_id)
    featured_service_id, featured_service_url = await _resolve_featured_service(
        session, body.featured_service
    )

    provider.name = body.name
    provider.description = body.description
    provider.contact_email = body.contact.email
    provider.contact_phone = body.contact.phone
    provider.contact_website = body.contact.website
    provider.image_media_id = body.image_media_id
    provider.featured_service_id = featured_service_id
    provider.featured_service_url = featured_service_url
    await session.flush()
    await _set_provider_links(session, provider.id, region_ids, service_ids, tag_ids)
    await session.flush()
    # An UPDATE that touched a row field re-computes `updated_at` server-side
    # (onupdate=now()), which EXPIRES the attribute. Reading it in _assemble_reads would
    # then trigger a lazy reload OUTSIDE the async greenlet → sqlalchemy MissingGreenlet
    # (a 500). Refresh reloads the row's columns in-context so the read is greenlet-safe.
    # (Create doesn't need this — INSERT populates server-defaults via RETURNING.)
    await session.refresh(provider)
    reads = await _assemble_reads(session, [provider])
    return reads[0]


@router.delete(
    "/{slug}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={401: _401_DOC, 404: _404_DOC},
    summary="Delete a provider (join rows cascade).",
)
async def delete_provider(
    slug: str,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> None:
    provider = await _provider_or_404(session, slug)
    # Explicit clear (CASCADE is the prod backstop; SQLite FKs off by default).
    await session.execute(
        delete(provider_regions).where(provider_regions.c.provider_id == provider.id)
    )
    await session.execute(
        delete(provider_services).where(provider_services.c.provider_id == provider.id)
    )
    await session.execute(
        delete(provider_tags).where(provider_tags.c.provider_id == provider.id)
    )
    await session.delete(provider)


# ============================ CSV IMPORT =======================================


@router.post(
    "/import",
    response_model=ImportResult,
    responses={401: _401_DOC, 422: _422_DOC},
    summary="Bulk-import providers from a CSV (partial-accept).",
)
async def import_providers(
    file: UploadFile,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ImportResult:
    """Partial-accept bulk import (AC-MOD01.14, T-I6; contract §7 Q1 = partial).

    Two failure tiers, deliberately different (PQ-5 honesty):

      - **Fatal parse issues** (oversize / too many rows / bad encoding / no
        header) → 422, NOTHING committed. The file is unusable as a whole; the
        parser raises before any row is processed.
      - **Row-level soft failures** (blank name, duplicate name, unknown region
        or service) → that ROW is SKIPPED with a human reason; the good rows are
        still imported. Returns 200 with an ImportResult accounting for EVERY
        source row (created + skipped == total) — no silent drop.

    The parser has already neutralised formula injection and enforced the size/row
    caps. Slug collisions are resolved by suffix for genuinely new providers; a row
    whose NAME already exists (in the file or the DB) is skipped as a duplicate —
    import never silently mutates or overwrites an existing provider (contract §7 Q2).
    """
    # Bounded read (T-I6, Orly): cap the body BEFORE materialising it, so an
    # oversized upload can never exhaust memory — read one byte past the cap, then
    # the parser's own size check rejects it (same pattern as the core media router).
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    try:
        rows: list[ParsedProviderRow] = parse_providers_csv(raw)
    except CsvImportError as exc:
        # Fatal parse issue — nothing opened, whole file rejected.
        raise AppError(
            "VALIDATION_ERROR", status=status.HTTP_422_UNPROCESSABLE_CONTENT, message=str(exc)
        ) from exc

    # Pre-load existing provider names once (one query, not per-row) for the
    # duplicate-against-DB check — keeps the import loop N+1-free on that axis.
    existing_names = {
        n.lower()
        for n in (await session.execute(select(Provider.name))).scalars().all()
    }

    results: list[ImportRowResult] = []
    created = 0
    seen_in_file: set[str] = set()

    for r in rows:
        # --- row-level validation → skip-with-reason, never abort the file ---
        if not r.name:
            results.append(ImportRowResult(row=r.row, status="skipped", reason="missing name"))
            continue
        key = r.name.lower()
        if key in seen_in_file:
            results.append(
                ImportRowResult(row=r.row, status="skipped", reason="duplicate name in file")
            )
            continue
        if key in existing_names:
            results.append(
                ImportRowResult(row=r.row, status="skipped", reason="provider already exists")
            )
            continue
        region_ids, unknown_regions = await _lookup_region_ids(session, r.region_codes)
        if unknown_regions:
            results.append(
                ImportRowResult(
                    row=r.row, status="skipped",
                    reason=f"unknown region(s): {', '.join(unknown_regions)}",
                )
            )
            continue
        service_ids, unknown_services = await _lookup_service_ids(session, r.service_slugs)
        if unknown_services:
            results.append(
                ImportRowResult(
                    row=r.row, status="skipped",
                    reason=f"unknown service(s): {', '.join(unknown_services)}",
                )
            )
            continue

        # --- row is good → create ---
        seen_in_file.add(key)
        slug = await _unique_provider_slug(session, _slugify(r.name))
        provider = Provider(
            slug=slug,
            name=r.name,
            description=r.description,
            contact_email=r.email,
            contact_phone=r.phone,
            contact_website=r.website,
        )
        session.add(provider)
        await session.flush()
        # CSV import has no tag column in D1 — placements are set via the editor/API,
        # not bulk import, so pass an empty placement set (MOD-03).
        await _set_provider_links(session, provider.id, region_ids, service_ids, [])
        results.append(ImportRowResult(row=r.row, status="created", slug=slug))
        created += 1

    await session.flush()
    return ImportResult(
        total_rows=len(rows),
        created=created,
        skipped=len(results) - created,
        results=results,
    )
