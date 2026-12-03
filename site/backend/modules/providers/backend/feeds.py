"""Providers module feed source (FEEDS-03d, ADR-0033 §5) — the "all providers" feed.

The Providers module DECLARES one feed in its module.json (`feeds: [{ref: "all"}]`);
the scaffold writes that into the build-time manifest (core.integrations.module_feeds),
so the editor's "From a module" picker offers it and the save-time UNKNOWN_MODULE_FEED
gate accepts it. Here we register the in-process PROVIDER for that ref: an
`async (limit) -> list[dict]` the ModuleFeedConnector calls per request (no fetch, no
cache, no SSRF — a direct DB read, ADR-0034 §3).

Registration is a boot side-effect: `router.py` imports this module, so importing the
vendored providers backend registers the provider. Records are open field-maps with the
well-known feed keys (title/link/description/image_url/published_at) the render + composer
already understand; untrusted-by-convention, so they are escaped at render like any feed.

Per-TAG syndication (a feed of providers placed in one core tag) is a separate outbound
concern (ADR-0034 /rss/tag/{slug}); this module-feed source is the on-page "all providers"
case an author can drop onto a page via the Feed block.
"""

from __future__ import annotations

import re

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.db import async_session_factory
from core.integrations.module_feeds import (
    register_module_feed_provider,
    register_module_feed_scopes,
)
from core.integrations.tag_syndication import (
    register_tag_count_provider,
    register_tag_syndication_provider,
)
from core.storage import get_storage
from models import Media, Tag
from schemas.feeds import ModuleFeedScope

from .models import Provider, Region, Service, provider_regions, provider_services, provider_tags

MODULE_KEY = "providers"
ALL_FEED_REF = "all"

# "Book with Donna", not "Book with Donna Onjala MT-BC" (John, 2026-08-15) — a call to action
# names the person, not the whole business card. THE SAME REGEX `ProviderSearch.tsx`'s own
# `firstNameOf` uses (`/^(Dr|Mr|Ms|Mrs)\.?\s+/i`), ported here because MOD-11 AC-04 moves the
# CTA label's construction into this module (single source of truth: every consumer of
# `cta_label` — the core feed card AND any author template — gets the identical string,
# instead of each render site recomputing its own). If the two ever drift, "Dr. Angela Fisher"
# would read "Angela" on the directory card and "Dr." on a feed card — the exact split this
# port exists to prevent.
_HONORIFIC_RE = re.compile(r"^(Dr|Mr|Ms|Mrs)\.?\s+", re.IGNORECASE)


def _first_name_of(name: str) -> str:
    stripped = _HONORIFIC_RE.sub("", name)
    parts = stripped.split()
    return parts[0] if parts else name


async def _records_for(
    session: AsyncSession,
    providers: list[Provider],
    scoped_service: str | None = None,
) -> list[dict[str, object]]:
    """Map an already-ordered provider list to feed records with the well-known feed keys.
    One grouped image fetch (no N+1); shared by the "all" feed and the per-tag syndication.

    `scoped_service` is the service slug this feed is narrowed to, or None. It decides
    WHICH LINK each record gets — see the link decision in the loop below.
    """
    if not providers:
        return []
    # The featured service's SLUG, for the link decision. Only worth a query when the feed
    # is actually scoped to a service: unscoped, no featured link can ever be chosen, so
    # fetching them would be work whose result is discarded.
    featured_slug_by: dict[object, str] = {}
    if scoped_service:
        featured_ids = [
            p.featured_service_id for p in providers if p.featured_service_id is not None
        ]
        if featured_ids:
            featured_rows = await session.execute(
                select(Provider.id, Service.slug)
                .join(Service, Service.id == Provider.featured_service_id)
                .where(Provider.id.in_([p.id for p in providers]))
            )
            featured_slug_by = {pid: slug for pid, slug in featured_rows.all()}
    image_ids = [p.image_media_id for p in providers if p.image_media_id is not None]
    image_by: dict[object, str] = {}
    if image_ids:
        storage = get_storage()
        media_rows = (
            await session.execute(select(Media).where(Media.id.in_(image_ids)))
        ).scalars().all()
        for m in media_rows:
            image_by[m.id] = storage.url_for(m.storage_key)

    # Regions, in ONE grouped query for the whole page of providers — the same no-N+1 shape
    # as the image fetch above, and for the same reason: this runs per render of any page
    # carrying the feed block.
    #
    # Emitted BOTH ways (ADR-0084), and the joined string is the author's one. Feed records are
    # open field-maps whose values are stringified and escaped at render (`infer_field_kind`
    # never returns "html" for them), so a bare list under `regions` would reach a template as
    # `String(["MA","NY"])` — "MA,NY", the separator silently changed under every shipped
    # `{{regions}}`. The joined string is what an author's template can render; the list rides
    # alongside under a renderer-owned key that no template is offered.
    #
    # CODES, not names: on a card this is a tag, and "MA · NY" reads as one at a glance where
    # "Massachusetts, New York" becomes a second sentence competing with the name.
    regions_by: dict[object, list[str]] = {}
    provider_ids = [p.id for p in providers]
    if provider_ids:
        region_rows = await session.execute(
            select(provider_regions.c.provider_id, Region.code)
            .join(Region, Region.id == provider_regions.c.region_id)
            .where(provider_regions.c.provider_id.in_(provider_ids))
            .order_by(Region.code)
        )
        for pid, code in region_rows.all():
            regions_by.setdefault(pid, []).append(code)

    # Services, the module's other facet. Providers is filtered on exactly two axes — where
    # someone can be seen and what they do (ADR-0080, and the public card's two filter rows)
    # — so a feed item that carries one and not the other describes half a provider.
    #
    # NAMES here, where regions uses codes: a service has no short form ("Pastry", not "PST"),
    # and its name IS how the filter row and the admin already label it.
    services_by: dict[object, list[str]] = {}
    # slug alongside name ONLY to resolve `scoped_service` (a slug) back to the name a
    # service-scoped feed's records already carry in `services_values` — the facet row
    # cannot lead with the inclusion rule's own chip without knowing which value it is.
    service_name_by_slug: dict[str, str] = {}
    if provider_ids:
        service_rows = await session.execute(
            select(provider_services.c.provider_id, Service.slug, Service.name)
            .join(Service, Service.id == provider_services.c.service_id)
            .where(provider_services.c.provider_id.in_(provider_ids))
            .order_by(Service.name)
        )
        for pid, slug, name in service_rows.all():
            services_by.setdefault(pid, []).append(name)
            service_name_by_slug[slug] = name

    records: list[dict[str, object]] = []
    for p in providers:
        # ---- THE LINK DECISION (FEEDS-04, John 2026-08-12; revised 2026-08-20) ----------
        #
        #   feed scoped to a service AND this provider's featured service IS that service
        #   AND the featured url is present        -> the featured url  (that one appointment)
        #   otherwise, provider's featured service
        #   IS "Initial Consultation" (has a url)   -> the featured url  (that one instead)
        #   otherwise                               -> contact_website   (their profile page)
        #   none of the above                       -> no link, no CTA   (unchanged, PQ-5)
        #
        # THE MATCH ON THE SCOPED SERVICE IS STILL THE LOAD-BEARING CLAUSE for the FIRST
        # branch. Without it a feed scoped to Music Therapy would hand out a provider's
        # Initial Consultation link as if it were the Music Therapy one — a correct-looking
        # URL to the wrong appointment, which is precisely the failure the featured link
        # exists to prevent.
        #
        # THE SECOND BRANCH (John, 2026-08-20 — "I gave you a wrong decision yesterday"):
        # a scope MISMATCH used to fall straight to the profile page — correct in the sense
        # that it never mislabels an appointment, but a bare practice-wide link is a worse
        # landing than a real, bookable, still-honest one. If this provider's OWN featured
        # service happens to be Initial Consultation, that link is never wrong to offer
        # REGARDLESS of which service the feed is scoped to — "come talk to us first" is
        # never the wrong appointment the way a mismatched specialty booking would be. Only
        # fires when the first branch didn't: a scope that DOES match still wins, unchanged.
        #
        # UNSCOPED FEEDS ARE BYTE-IDENTICAL TO BEFORE: `scoped_service` is None, both
        # branches are skipped, and every record falls to contact_website.
        featured_url = None
        this_featured_slug = featured_slug_by.get(p.id)
        if scoped_service and p.featured_service_url:
            if this_featured_slug == scoped_service:
                featured_url = p.featured_service_url
            elif this_featured_slug == "initial-consult":
                featured_url = p.featured_service_url
        link = featured_url or p.contact_website or ""

        rec: dict[str, object] = {
            "title": p.name,
            # No per-provider public page yet — link to the provider's own site when it has
            # one, else leave it unlinked (honest, PQ-5).
            "link": link,
            "description": p.description or "",
            # MOD-11 AC-06 — not rendered by any template today, carried so the shared feed
            # card's info-click (a Providers-typed item only) can resolve `fetchProvider(slug)`
            # (the existing `GET /{slug}`) for the sidepanel's untruncated bio + facets, which
            # this record does not otherwise carry (AC-03 drops the facet row on this card).
            "slug": p.slug,
        }
        # The CTA's words, decided HERE because only the module knows the verb: a provider is
        # BOOKED, a post is read. The generic feed card renders `cta_label` when the record
        # carries one and falls back to a plain link when it does not, so the card stays a
        # card for every module instead of growing a per-module branch (the same reason
        # regions/services are data rather than a special case).
        #
        # MOD-11 AC-04 (2026-08-18) — "Book with {first name}", matching the copy convention
        # `ProviderSearch.tsx` already uses (`firstNameOf`) rather than the full name this used
        # to read ("Book Walter Bruneau"). Ported, not shared code, across the frontend/backend
        # boundary — see `_first_name_of`'s docstring for why the regex must stay identical.
        #
        # Only when there is somewhere to go — an unlinked provider gets no dead CTA (PQ-5).
        if link:
            rec["cta_label"] = f"Book with {_first_name_of(p.name)}"
        if p.image_media_id is not None and p.image_media_id in image_by:
            # BOTH keys, and the pairing is the contract (BACKLOG-0070 / ADR-0083).
            #
            # `image_url` stays because an author's template may already reference it and
            # because the render side falls back to it for EXTERNAL images (an inbound
            # reviews feed's third-party avatars have no renditions). `image_media_id` is
            # what says "this one is ours" — the renderer takes it and builds the 400/900
            # set through `croppedSrc`, instead of shipping the original.
            #
            # Measured before the seam existed: five portraits served 549,999 B where
            # 12,776 B was available. `storage.url_for()` has no width parameter and no room
            # for one, so a module handed only a URL cannot ask for a rendition — the
            # information needed to build one was discarded before the module saw it.
            rec["image_url"] = image_by[p.image_media_id]
            rec["image_media_id"] = str(p.image_media_id)
        # Only when the provider actually serves somewhere. An empty `regions` key would put
        # a blank tag line on the card and offer the author a `{{regions}}` chip that renders
        # nothing — the key's ABSENCE is what lets `{{^regions}}` do its job (the render-side
        # contract fixed the same day).
        #
        # BOTH forms, built one line apart from the SAME list (ADR-0084). `regions` is the
        # author's token and its value is unchanged; `regions_values` is renderer-owned —
        # hidden from the field list — and is what lets the default card print one chip per
        # value instead of one span holding "MA · NY". The joined string cannot be split back
        # apart safely (a service name may contain the separator), which is why this is a
        # second key rather than a smarter renderer.
        #
        # They must not drift, so they are derived here together and a test asserts the join.
        codes = regions_by.get(p.id)
        if codes:
            rec["regions"] = " · ".join(codes)
            rec["regions_values"] = list(codes)
        names = services_by.get(p.id)
        if names:
            rec["services"] = " · ".join(names)
            rec["services_values"] = list(names)
            # Renderer-owned, same family as `*_values` (ADR-0084): which of THIS provider's
            # own service names is the one a service-scoped feed is narrowed to — so a
            # panel's facet row can lead with the chip that explains why the card is here,
            # instead of whatever order the join happened to return.
            lead_name = service_name_by_slug.get(scoped_service) if scoped_service else None
            if lead_name and lead_name in names:
                rec["services_lead"] = lead_name
        if p.updated_at is not None:
            rec["published_at"] = p.updated_at.isoformat()
        records.append(rec)
    return records


async def all_providers_records(session: AsyncSession, limit: int) -> list[dict[str, object]]:
    """Every provider as feed records, newest-first, capped at `limit`. Session-taking so it
    is unit-testable against a test DB; the registered provider (below) wraps it with a
    self-opened session (the connector's `(limit)` signature passes none)."""
    providers = (
        await session.execute(
            select(Provider).order_by(Provider.updated_at.desc()).limit(limit)
        )
    ).scalars().all()
    return await _records_for(session, list(providers))


async def providers_placed_in_tag_records(
    session: AsyncSession, tag_slug: str, limit: int
) -> list[dict[str, object]]:
    """Providers placed in core tag `tag_slug` (the MOD-03 placement join), newest-first,
    capped. The provider registered for tag syndication (ADR-0034); an unknown tag → []."""
    tag_id = (
        await session.execute(select(Tag.id).where(Tag.slug == tag_slug))
    ).scalar_one_or_none()
    if tag_id is None:
        return []
    providers = (
        await session.execute(
            select(Provider)
            .where(
                Provider.id.in_(
                    select(provider_tags.c.provider_id).where(
                        provider_tags.c.tag_id == tag_id
                    )
                )
            )
            .order_by(Provider.updated_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    return await _records_for(session, list(providers))


async def provider_counts_by_tag(session: AsyncSession) -> dict[str, int]:
    """Every tag's number of placed providers, in ONE grouped query (BACKLOG-0247).

    Agrees with `providers_placed_in_tag_records`: that list is every provider in the tag's
    placement join (one record per provider), so `counts[slug]` is its length for any cap at or
    above it. A tag with no placed provider is absent (reads 0).
    """
    rows = (
        await session.execute(
            select(Tag.slug, func.count(func.distinct(provider_tags.c.provider_id)))
            .join(provider_tags, provider_tags.c.tag_id == Tag.id)
            .group_by(Tag.slug)
        )
    ).all()
    return {slug: int(n) for slug, n in rows}


def _parse_scope(scope: str | None) -> tuple[str, str] | None:
    """`"region:FL"` → `("region", "FL")`. None/unknown facet → None, meaning "no narrowing".

    The module owns this vocabulary — core validated only the `facet:value` SHAPE. An
    UNKNOWN facet degrades to the full feed rather than raising: a scope can outlive the
    thing it named (a service is deleted, a stored binding still says `service:pastry`), and
    a page that has always shown a directory should not start throwing because one option
    went away. What it must never do is silently show a DIFFERENT narrowing.
    """
    if not scope:
        return None
    facet, _, value = scope.partition(":")
    if facet not in {"region", "service"} or not value:
        return None
    return facet, value


async def all_providers_records_scoped(
    session: AsyncSession, limit: int, scope: str | None
) -> list[dict[str, object]]:
    """The "all" feed, optionally narrowed to one region or one service.

    Filtered in the QUERY, not after the fact: taking `limit` rows and then dropping the
    ones that miss the facet would return fewer than `limit` items — a "5 providers in
    Florida" block that shows two because the newest five happened to be elsewhere.
    """
    parsed = _parse_scope(scope)
    stmt = select(Provider)
    if parsed is not None:
        facet, value = parsed
        if facet == "region":
            stmt = stmt.where(
                Provider.id.in_(
                    select(provider_regions.c.provider_id)
                    .join(Region, Region.id == provider_regions.c.region_id)
                    # Region codes are seeded uppercase; accept either casing from a stored
                    # binding rather than silently matching nothing (router.py does the same).
                    .where(func.upper(Region.code) == value.upper())
                )
            )
        else:
            stmt = stmt.where(
                Provider.id.in_(
                    select(provider_services.c.provider_id)
                    .join(Service, Service.id == provider_services.c.service_id)
                    .where(Service.slug == value)
                )
            )
    providers = (
        await session.execute(stmt.order_by(Provider.updated_at.desc()).limit(limit))
    ).scalars().all()
    scoped_service = parsed[1] if parsed and parsed[0] == "service" else None
    return await _records_for(session, list(providers), scoped_service)


async def _all_providers_provider(limit: int, scope: str | None = None) -> list[dict[str, object]]:
    """The registered module-feed provider ("all"): self-opens a read session and returns the
    all-providers records, narrowed when the binding names a scope."""
    async with async_session_factory() as session:
        return await all_providers_records_scoped(session, limit, scope)


async def _all_providers_scopes() -> list[ModuleFeedScope]:
    """The narrowings this feed offers: every region and every service actually IN USE.

    In use, not merely defined — a region no provider serves would be an option that always
    yields an empty block, which is an offer the directory cannot keep. Grouped so the
    selector can head them "Location" and "Service" rather than mixing state codes with
    service names in one flat list.
    """
    async with async_session_factory() as session:
        regions = (
            await session.execute(
                select(Region.code, Region.name)
                .join(provider_regions, provider_regions.c.region_id == Region.id)
                .group_by(Region.code, Region.name)
                .order_by(Region.name)
            )
        ).all()
        services = (
            await session.execute(
                select(Service.slug, Service.name)
                .join(provider_services, provider_services.c.service_id == Service.id)
                .group_by(Service.slug, Service.name)
                .order_by(Service.name)
            )
        ).all()
    return [
        ModuleFeedScope(value=f"region:{code}", label=name, group="Location")
        for code, name in regions
    ] + [
        ModuleFeedScope(value=f"service:{slug}", label=name, group="Service")
        for slug, name in services
    ]


async def _providers_tag_counter() -> dict[str, int]:
    """The registered tag counter: self-opens a read session, like the provider below."""
    async with async_session_factory() as session:
        return await provider_counts_by_tag(session)


async def _providers_in_tag_provider(tag_slug: str, limit: int) -> list[dict[str, object]]:
    """The registered tag-syndication provider: self-opens a read session and returns the
    providers placed in `tag_slug` (ADR-0034 /rss/tag/{slug})."""
    async with async_session_factory() as session:
        return await providers_placed_in_tag_records(session, tag_slug, limit)


# Boot-time registration (side-effects of importing the vendored providers backend):
#   - the "all providers" on-page module feed (FEEDS-03d);
#   - the per-tag outbound syndication provider (ADR-0034).
register_module_feed_provider(MODULE_KEY, ALL_FEED_REF, _all_providers_provider)
register_module_feed_scopes(MODULE_KEY, ALL_FEED_REF, _all_providers_scopes)
register_tag_syndication_provider(MODULE_KEY, _providers_in_tag_provider)
register_tag_count_provider(MODULE_KEY, _providers_tag_counter)
