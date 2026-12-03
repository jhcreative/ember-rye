"""Module feed source (FEEDS-03d, ADR-0033) — items from an installed module's provider.

Like the static connector, this reaches NO network: a `module` feed's items come from
an in-process provider the vendored module registered (`module_feeds`), so there is:

  - no outbound fetch          → no SSRF surface (SD-1, §9); `urlguard` stays RSS-only.
  - no shared TTL cache in v1  → the provider is called per request (contract §10 marks
                                 module caching optional/deferred). Honest status is
                                 `ok`/`empty`/`error` — a provider raise is `error`, never a 5xx.

The connector's job is to dispatch to the registered provider, bound the result the same
way every connector does (MAX_ITEMS_PER_FEED), and raise `FeedError` on any failure so the
endpoint maps it to an honest `error` envelope. Field kinds are inferred conservatively
(no raw-HTML path) exactly as for static records — module items are untrusted third-party
content, escaped at render.
"""

from __future__ import annotations

from core.integrations.base import MAX_ITEMS_PER_FEED, FeedError
from core.integrations.module_feeds import get_module_feed_provider


class ModuleFeedConnector:
    """Dispatch a `module` feed to its in-process provider. No fetch, no cache."""

    def __init__(self, module_key: str, feed_ref: str, scope: str | None = None) -> None:
        self._module_key = module_key
        self._feed_ref = feed_ref
        # Passed straight through to the provider, uninterpreted. Core constrains its SHAPE
        # at the schema edge and knows nothing about its meaning — the module owns the
        # vocabulary, so a new facet needs no core change.
        self._scope = scope

    async def fetch(self) -> list[dict[str, object]]:
        """Call the registered provider → normalized records (bounded). Raise on failure.

        A missing provider (the module declared the feed but registered no provider — e.g.
        a frontend-only or half-wired module) is a `FeedError`, so the data endpoint reports
        an honest `error` rather than pretending the feed is empty. A provider that itself
        raises is wrapped the same way — the failure is never swallowed into fake data (PQ-5).
        """
        provider = get_module_feed_provider(self._module_key, self._feed_ref)
        if provider is None:
            raise FeedError(
                f"no in-process provider registered for module feed "
                f"{self._module_key!r}:{self._feed_ref!r}"
            )
        try:
            items = await provider(MAX_ITEMS_PER_FEED, self._scope)
        except FeedError:
            raise
        except Exception as exc:  # any provider failure → honest FeedError, not 5xx
            raise FeedError(
                f"module feed provider {self._module_key!r}:{self._feed_ref!r} raised: {exc}"
            ) from exc
        return list(items)[:MAX_ITEMS_PER_FEED]
