"""Tag syndication providers (ADR-0034) — the outbound `/rss/tag/{slug}` feed seam.

A core-generic hook, sibling of `module_feeds`. An installed module registers an
in-process provider that, given a CORE tag slug + a limit, returns that module's items
placed in the tag (recent→least, open field-maps carrying the well-known feed keys:
title / link / description / image_url / published_at). The `/api/feeds/tag/{slug}`
route calls EVERY registered provider and merges newest-first — so a new module lights
up its tagged items in the same public feed with ZERO core changes (register one
function in the module backend; nothing here or in the route changes).

No fetch, no cache, no SSRF: a provider reads its own DB in-process. Registration is a
boot side-effect of importing the vendored module backend (the module owns its code),
the same idiom `module_feeds` uses. A non-declaring instance simply has fewer providers
registered → an honest-empty feed, never a crash.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

# Given (core tag slug, limit) → this module's records placed in that tag, recent→least.
# Records are open field-maps (untrusted-by-convention third-party content — escaped at
# render), carrying the well-known feed keys the RSS serializer understands.
TagSyndicationProvider = Callable[[str, int], Awaitable[list[dict[str, object]]]]

# Registered in-process providers, keyed by module_key (idempotent — re-registration by
# the same module replaces). A module with no tagged content still registers; it just
# returns [] for tags it has nothing in.
_PROVIDERS: dict[str, TagSyndicationProvider] = {}


def register_tag_syndication_provider(
    module_key: str, provider: TagSyndicationProvider
) -> None:
    """Register a module's tag-syndication provider (module-owned; idempotent)."""
    _PROVIDERS[module_key] = provider


# A module MAY also register a counter (BACKLOG-0247): every tag's item count for this
# module in ONE query, `{tag_slug: count}`. `GET /api/feeds/tags` needs only counts, and
# calling the record provider once per tag made that route's cost grow with the tag count
# (a query, and full rows, per tag per module). A counter must agree with its provider:
# `count[slug]` is `len(provider(slug, n))` for any `n` at or above it. A module that
# registers no counter still works; the route falls back to its provider, tag by tag.
TagCountProvider = Callable[[], Awaitable[dict[str, int]]]

_COUNTERS: dict[str, TagCountProvider] = {}


def register_tag_count_provider(module_key: str, counter: TagCountProvider) -> None:
    """Register a module's per-tag item counter (optional; idempotent by module_key)."""
    _COUNTERS[module_key] = counter


def tag_count_providers() -> dict[str, TagCountProvider]:
    """Every registered counter, by module_key."""
    return dict(_COUNTERS)


def tag_syndication_providers_by_key() -> dict[str, TagSyndicationProvider]:
    """Every registered provider, by module_key (so a counter can stand in for its provider)."""
    return dict(_PROVIDERS)


def tag_syndication_providers() -> list[TagSyndicationProvider]:
    """Every registered provider — the `/api/feeds/tag/{slug}` route aggregates across all."""
    return list(_PROVIDERS.values())


# --- Test seam (no production caller) ----------------------------------------
# Core tests register a stub via set_...; a fixture snapshots the live map and restores it
# on teardown so a providers instance's boot registration is never clobbered across tests.


def set_tag_syndication_providers_for_test(
    providers: dict[str, TagSyndicationProvider],
) -> None:
    """TEST ONLY — replace the registered provider map. Pair with a snapshot/restore."""
    global _PROVIDERS
    _PROVIDERS = dict(providers)


def snapshot_tag_syndication_providers() -> dict[str, TagSyndicationProvider]:
    """TEST ONLY — a copy of the current provider map (to restore after a test override)."""
    return dict(_PROVIDERS)


def set_tag_count_providers_for_test(counters: dict[str, TagCountProvider]) -> None:
    """TEST ONLY — replace the registered counter map. Pair with a snapshot/restore."""
    global _COUNTERS
    _COUNTERS = dict(counters)


def snapshot_tag_count_providers() -> dict[str, TagCountProvider]:
    """TEST ONLY — a copy of the current counter map (to restore after a test override)."""
    return dict(_COUNTERS)
