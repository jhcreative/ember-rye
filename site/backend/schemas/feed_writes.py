"""Feed bindings as WRITTEN, and the stored ones the host rule refuses (BACKLOG-0535).

Cesar's review (2026-12-02): the host rule runs where a binding is written (site settings,
page create and update), never where a stored one is read. One row stored before the rule
then reads back, named in `SiteSettingsRead.feed_problems`, instead of failing the read the
editor needs to remove it; the fetch guard (`assert_safe_public_url`) still refuses it.
"""

from __future__ import annotations

from typing import Annotated

from pydantic import AfterValidator, BaseModel

from core.integrations.urlguard import assert_ascii_host, host_problem
from schemas.feeds import FeedBinding, RssFeedBinding

__all__ = ["FeedBinding", "FeedProblem", "WrittenFeedBindings", "feed_problems"]


def _check_new_hosts(feeds: list[FeedBinding]) -> list[FeedBinding]:
    for feed in feeds:
        if isinstance(feed, RssFeedBinding):
            assert_ascii_host(feed.url)
    return feeds


WrittenFeedBindings = Annotated[list[FeedBinding], AfterValidator(_check_new_hosts)]


class FeedProblem(BaseModel):
    """A stored binding the fetch guard refuses before resolution: its name and why."""

    name: str
    reason: str


def feed_problems(stored: object) -> list[FeedProblem]:
    """The stored rss bindings whose host the 0535 rule refuses (read time, never raises)."""
    out: list[FeedProblem] = []
    for raw in stored if isinstance(stored, list) else []:
        url = raw.get("url") if isinstance(raw, dict) else None
        reason = host_problem(url) if isinstance(url, str) else None
        if reason is not None:
            out.append(FeedProblem(name=str(raw.get("name", "")), reason=reason))
    return out
