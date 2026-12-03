"""Connector selection — binding → Connector. Mirrors `core/storage.get_storage()`.

Adding a source kind (Plan 2's Humanitix, future Mailchimp/Kit) is one branch
here plus the connector class. The cache key is also chosen here so each source
kind controls its own keying (RSS keys by URL; a keyed source will key by its
source_ref so the secret never appears in a cache key).
"""

from __future__ import annotations

from core.integrations.base import Connector
from core.integrations.rss import RssConnector
from schemas.feeds import FeedBinding


def get_connector(binding: FeedBinding) -> Connector:
    """Return the cache/fetch connector for a CACHED FETCH binding (rss only).

    `static` and `module` reach no network and use no shared TTL cache — a static
    feed's records ARE the stored data; a module feed calls an in-process provider —
    so both are resolved by the data endpoint's own direct path (StaticConnector /
    ModuleFeedConnector), never here. Reaching this with either is a routing bug, and
    the explicit raise makes it loud instead of silent.
    """
    if binding.kind == "rss":
        return RssConnector(binding.url)
    raise ValueError(
        f"feed kind {binding.kind!r} does not fetch through the cache "
        f"(static/module resolve via the endpoint's direct path)"
    )


def cache_key(binding: FeedBinding) -> str:
    """The cache key for a CACHED FETCH binding. For RSS the URL identifies the source."""
    if binding.kind == "rss":
        return f"rss:{binding.url}"
    raise ValueError(f"feed kind {binding.kind!r} is not cached (no cache key)")
