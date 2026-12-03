"""The connector seam — every data source implements `Connector`.

Mirrors the `core/storage.py` design: callers (the cache, the registry, the data
endpoint) depend on the `Connector` Protocol, never a concrete class, so adding a
new source kind (Plan 2's Humanitix, future Mailchimp/Kit) is a new class + a
registry line, with nothing downstream to change.

A connector's job is narrow and pure-ish: go fetch the source, normalize it to a
list of `FeedItem` (the shape the HTML-editor loop templates against), and raise
on failure. It does NOT cache (that's `cache.py`), does NOT decide honest-status
(that's the endpoint, from whether the fetch raised), and does NOT truncate to the
binding's `count` (the endpoint does, so the cache holds the full recent set).
"""

from __future__ import annotations

from enum import StrEnum
from typing import Protocol, runtime_checkable

from schemas.feeds import FeedItem

# A connector should never return an unbounded list — a hostile or broken feed
# could advertise thousands of items. We cap what we keep so one feed can't blow
# memory or the cache; the binding's `count` (≤9) selects from this set.
MAX_ITEMS_PER_FEED = 50


class SourceKind(StrEnum):
    """The kinds of data source a binding can name.

    `RSS` fetches from a URL (SSRF-guarded). `STATIC` (FEEDS-03) carries
    author-supplied records inline — no fetch, no cache, honest status is `ok`/`empty`
    only. `MODULE` (FEEDS-03d) reads items from an installed module's in-process feed
    provider — no outbound fetch either (no SSRF surface); honest status is `ok`/`empty`/
    `error` (a provider may raise). Kept a str-enum so it round-trips through the jsonb
    binding and OpenAPI cleanly.
    """

    RSS = "rss"
    STATIC = "static"
    MODULE = "module"


class FeedError(Exception):
    """A connector could not produce items (network error, bad status, parse
    failure, or a refused-by-SSRF-guard URL).

    The cache catches this to decide stale-vs-error; the endpoint maps it to an
    honest status. It is never swallowed into fake data (PQ-5)."""


@runtime_checkable
class Connector(Protocol):
    """The seam every source implements. Depend on this, not a concrete class."""

    async def fetch(self) -> list[FeedItem]:
        """Fetch + normalize the source. Raise `FeedError` on any failure."""
        ...
