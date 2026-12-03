"""In-process TTL cache for fetched feeds — single-flight + stale-while-error.

WHY a cache (compute restraint / rate limits): a feed must be fetched at most
once per TTL regardless of page traffic. Brochure pages can get bursts; without
this, every visitor would trigger an outbound fetch, hammering the source (and,
for Plan 2's Humanitix, blowing its 200 req/min budget).

WHY single-flight: when the cache is cold or expired and N requests arrive at
once, exactly ONE does the upstream fetch while the others await it — an
`asyncio.Lock` per cache key. Without it, a cold cache + a traffic burst would
fan out to N simultaneous upstream fetches (a thundering herd).

WHY stale-while-error (PQ-5, honest-but-resilient): if the upstream is down but
we have a previously-good result, we serve it marked `stale` rather than showing
nothing — but we NEVER fabricate. A cold failure (no prior good fetch) returns an
`error` outcome with no items, and the page renders an honest empty/error state.

This cache is process-local, which is correct here: Tailor runs one process per
tenant (ADR-0002), so the cache is already per-tenant with no cross-tenant
bleed. A process restart cold-starts it — the first request after a restart pays
the fetch (or shows an honest error if the upstream is also down). Acceptable at
brochure scale; documented in the plan's risks.
"""

from __future__ import annotations

import asyncio
import time
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime

from core.integrations.base import Connector, FeedError
from schemas.feeds import FeedItem


@dataclass(frozen=True, slots=True)
class FetchOutcome:
    """What the cache hands back. The endpoint maps this to a FeedStatus.

    `failed` + `stale` distinguish the three non-fresh shapes:
      fresh success  → failed=False, stale=False
      served stale   → failed=True,  stale=True   (upstream failed, old data served)
      cold failure   → failed=True,  stale=False  (upstream failed, no prior data)
    """

    items: list[FeedItem]
    fetched_at: datetime | None
    failed: bool
    stale: bool


@dataclass(slots=True)
class _Entry:
    items: list[FeedItem]
    fetched_at: datetime  # wall-clock, for display
    monotonic_at: float  # monotonic, for expiry (immune to wall-clock changes)


# Module-level store + per-key locks. Per-tenant process → per-tenant cache.
_store: dict[str, _Entry] = {}
_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)


def _fresh(entry: _Entry) -> FetchOutcome:
    return FetchOutcome(items=entry.items, fetched_at=entry.fetched_at, failed=False, stale=False)


def _is_expired(entry: _Entry, ttl: int) -> bool:
    return (time.monotonic() - entry.monotonic_at) >= ttl


async def fetch_cached(key: str, connector: Connector, ttl: int) -> FetchOutcome:
    """Return the feed for `key`, fetching via `connector` only when needed.

    `key` is the cache key (the feed URL for RSS; a source_ref for keyed sources).
    Fresh entry within TTL → returned without a fetch. Otherwise a single-flight
    refresh runs; on failure, last-good is served stale, or a cold error is returned.
    """
    entry = _store.get(key)
    if entry is not None and not _is_expired(entry, ttl):
        return _fresh(entry)

    # Refresh path — serialize concurrent refreshers of the same key.
    async with _locks[key]:
        # Re-check: another coroutine may have refreshed while we waited for the lock.
        entry = _store.get(key)
        if entry is not None and not _is_expired(entry, ttl):
            return _fresh(entry)
        try:
            items = await connector.fetch()
        except FeedError:
            if entry is not None:
                # Stale-while-error: upstream failed, serve last-good, marked.
                return FetchOutcome(
                    items=entry.items, fetched_at=entry.fetched_at, failed=True, stale=True
                )
            # Cold failure: nothing good to serve. Honest empty/error — never faked.
            return FetchOutcome(items=[], fetched_at=None, failed=True, stale=False)

        fresh_entry = _Entry(
            items=items,
            fetched_at=datetime.now(UTC),
            monotonic_at=time.monotonic(),
        )
        _store[key] = fresh_entry
        return _fresh(fresh_entry)


def invalidate(key: str) -> None:
    """Drop a key so the next read refetches (used by the admin refresh endpoint)."""
    _store.pop(key, None)


def clear() -> None:
    """Clear the whole cache + per-key locks. Test-support + a future ops refresh.

    Clearing `_locks` too keeps tests hygienic: each test runs in its own event
    loop, and dropping the lock map avoids reusing an `asyncio.Lock` across loops.
    Harmless in production — locks are recreated on demand by the defaultdict.
    """
    _store.clear()
    _locks.clear()
