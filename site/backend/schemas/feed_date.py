"""The readable feed date (BACKLOG-0315).

`pub_date_text` is not a FeedItem field: the page derives it from `pub_date` at render
(app/lib/feed-template.ts formatFeedDate). This is the same form, for the composer's example.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

_MONTHS = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)


def feed_date_text(value: datetime | None) -> str:
    """The house date form a feed item shows people: "July 23, 2026", in UTC."""
    if value is None:
        return ""
    utc = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return f"{_MONTHS[utc.month - 1]} {utc.day}, {utc.year}"


def item_field(item: Any, name: str) -> Any:
    """A FeedItem field by name, including the derived `pub_date_text`."""
    if name == "pub_date_text":
        return feed_date_text(item.pub_date)
    return getattr(item, name, None)
