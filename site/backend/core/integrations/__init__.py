"""Server-side third-party data integration layer.

This package fetches, caches, sanitizes, and normalizes external data so a page
can display it. The governing rule (Plan — page feed bindings): all fetching is
server-side, the visible output is server-rendered for answer-engine citability,
and no client-owned API key ever reaches the browser.

Module map:
  - urlguard.py — SSRF guard for author-supplied feed URLs (Plan 1).
  - base.py     — the Connector Protocol + the normalized FeedItem shape.
  - rss.py      — RSS/Atom connector (Plan 1; no secret).
  - cache.py    — TTL cache with single-flight + stale-while-error.
  - registry.py — selects a connector for a binding.
  - (Plan 2)    — humanitix.py and the keyed-source/secret machinery.
"""
