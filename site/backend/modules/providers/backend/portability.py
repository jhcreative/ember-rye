"""Path P for the providers module (ADR-0053).

The module seam: core cannot know what a provider means, so a module that owns tables
owns its own portability. `core.portability.modules` discovers this file at
`modules.providers.backend.portability` and calls `export_module`.

This is the FIRST implementation of that seam, so it is also the reference for the one
ecom will need when ECOM-FRESH's schema lands. Two things it establishes:

1. **The join tables are exported.** `provider_regions`, `provider_services`, and
   `provider_tags` have no model class, which makes them exactly the thing that gets
   forgotten — and losing them means every provider, region, service and tag exports
   perfectly while the rebuilt site has no provider categorised, served, or tagged.
   Core hit this same trap with `page_tags` / `page_media`.

2. **It reuses core's canonical form** rather than inventing a module-local one. The
   round-trip proof (DEPLOY-10) compares whole exports; a module that normalised its
   UUIDs or timestamps differently would produce diffs that mean nothing.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.canonical import canon_row, decanon_row, sort_rows

from .models import (
    Provider,
    Region,
    Service,
    provider_regions,
    provider_services,
    provider_tags,
)

PROVIDER_COLUMNS = [
    "id",
    "slug",
    "name",
    "description",
    "contact_email",
    "contact_phone",
    "contact_website",
    # A media id, and therefore an identity that MUST survive the round trip — the
    # bytes travel in core's media export and are matched back by this id.
    "image_media_id",
    # HOTFIX (John, 2026-08-19): missing entirely until now — this list is exactly the
    # trap this file's own module docstring warns about ("losing them means every
    # provider... exports perfectly while the rebuilt site has no provider
    # categorised"). `import_module`'s `decanon_row(row, Provider)` reads off the
    # MODEL's real columns, not this list, so the import side was never broken; the
    # export side simply never handed it the data. A provider whose featured service
    # was fixed to actually SAVE (router.py, _resolve_featured_service) would still
    # have silently lost it on the very next export/rebuild cycle.
    "featured_service_id",
    "featured_service_url",
    "created_at",
    "updated_at",
]

# `served` rides along (migration 0032): it is the SITE's answer to "where do we
# work?", so a rebuild that dropped it would silently narrow the author form on the
# new instance while every provider link still round-tripped — a loss that looks
# like nothing until someone opens the picker.
REGION_COLUMNS = ["id", "code", "name", "served"]

SERVICE_COLUMNS = ["id", "slug", "name", "created_at", "updated_at"]


async def export_module(session: AsyncSession) -> dict[str, Any]:
    """Canonical, JSON-safe export of everything the providers module owns."""
    providers = (await session.execute(select(Provider))).scalars().all()
    regions = (await session.execute(select(Region))).scalars().all()
    services = (await session.execute(select(Service))).scalars().all()

    # The join tables, read directly — they have no model class, which is precisely why
    # they are easy to forget.
    region_links = [
        {"provider_id": str(r.provider_id).lower(), "region_id": str(r.region_id).lower()}
        for r in (await session.execute(select(provider_regions))).all()
    ]
    service_links = [
        {"provider_id": str(r.provider_id).lower(), "service_id": str(r.service_id).lower()}
        for r in (await session.execute(select(provider_services))).all()
    ]
    tag_links = [
        {"provider_id": str(r.provider_id).lower(), "tag_id": str(r.tag_id).lower()}
        for r in (await session.execute(select(provider_tags))).all()
    ]

    return {
        "providers": sort_rows([canon_row(p, PROVIDER_COLUMNS) for p in providers]),
        "regions": sort_rows([canon_row(r, REGION_COLUMNS) for r in regions]),
        "services": sort_rows([canon_row(s, SERVICE_COLUMNS) for s in services]),
        "provider_regions": sorted(
            region_links, key=lambda r: (r["provider_id"], r["region_id"])
        ),
        "provider_services": sorted(
            service_links, key=lambda r: (r["provider_id"], r["service_id"])
        ),
        "provider_tags": sorted(tag_links, key=lambda r: (r["provider_id"], r["tag_id"])),
    }


async def clear_module(session: AsyncSession) -> None:
    """Empty this module's tables so the import RECREATES rather than appends (PORT-06).

    This module is why the seam exists. `20260711_0029_providers_na_regions.py` seeds 62
    North American regions at migration time, so a freshly scaffolded target already holds
    them before any import runs. Without this, `import_module` re-inserted the exported
    copies and the round trip died on `UNIQUE(code)` — `Key (code)=(BC) already exists` —
    with no operator content involved at all.

    Clearing is also what makes the import simple. The alternative considered was
    reconciling regions and services by natural key and remapping their ids through the
    join tables; empty the tables first and there is nothing to reconcile and no id to
    remap, which removes exactly the step most likely to lose a link.

    Order is `import_module`'s FK order reversed: joins first, then what they reference.
    """
    for table in (provider_tags, provider_services, provider_regions):
        await session.execute(delete(table))
    for model in (Provider, Region, Service):
        await session.execute(delete(model))
    await session.flush()


async def import_module(session: AsyncSession, data: dict[str, Any]) -> None:
    """Write the providers half back (PORT-03).

    This half was missing until 2026-08-06: `export_module` shipped alone, so
    `core.portability.modules.module_importers()` found nothing for this module and a
    providers instance could export and never import — the same "an export nobody can
    read back" defect PORT-01 fixed for core, one layer down. Found while building the
    ecom and email exporters against this file as the reference.

    Order is the module's FK graph: the join tables reference providers, regions and
    services, so they land last. WITHIN this first loop, services and regions must land
    BEFORE providers (HOTFIX, John, 2026-08-19) — `featured_service_id` is a direct
    row-level FK from `Provider` to `Service`, added the same day this ordering bug was
    found: inserting providers first (the order this loop had used since 2026-08-06,
    back when a provider referenced no other row in this same loop) now violates that FK
    the instant a provider actually carries a featured service, which nothing caught
    until a real rebuild put real data with a real featured service through it.
    """
    for key, model in (
        ("regions", Region),
        ("services", Service),
        ("providers", Provider),
    ):
        for row in data.get(key) or []:
            session.add(model(**decanon_row(row, model)))
        await session.flush()

    for key, table in (
        ("provider_regions", provider_regions),
        ("provider_services", provider_services),
        ("provider_tags", provider_tags),
    ):
        rows = data.get(key) or []
        if rows:
            # Join tables have no model class, so the `_id` columns are converted by name.
            await session.execute(
                table.insert(),
                [
                    {k: (uuid.UUID(v) if k.endswith("_id") and isinstance(v, str) else v)
                     for k, v in r.items()}
                    for r in rows
                ],
            )
        await session.flush()
