"""The demo season's roll rule, one copy (BACKLOG-0590).

Read by the showcase seed and `roll_events.py` (tools/showcase, over HTTP, from a laptop) and by
the in-process reset `demo_reset.py` (inside the backend container, on the box). STDLIB ONLY and
free of package imports, so the tools load this file by path without the backend installed.

The rule: every night moves by the same whole number of years, the fewest that put the season's
LAST night on or after today; 0 while the season is current. Whole years (never weeks) so New
Year's Eve stays on the 31st and the holiday nights stay in December; weekdays drift, which is
why no event copy names a weekday. Calendar date, wall-clock time and offset stay as they were.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import date, datetime


def _day(value: str | datetime | date) -> date:
    if isinstance(value, str):
        return datetime.fromisoformat(value).date()
    if isinstance(value, datetime):
        return value.date()
    return value


def roll_years(season_starts: Iterable[str | datetime | date], today: date) -> int:
    """Whole years to add so the season's LAST night is today or later. 0 while it is current.

    Deterministic: a pure function of the season's dates (ISO strings, datetimes or dates, read
    in the club's own clock) and `today`.
    """
    last = max(_day(x) for x in season_starts)
    years = 0
    while last.replace(year=last.year + years) < today:
        years += 1
    return years


def shift(value: datetime, years: int) -> datetime:
    """An instant moved `years` calendar years, wall-clock time and offset unchanged."""
    return value if years == 0 else value.replace(year=value.year + years)


def shift_iso(value: str | None, years: int) -> str | None:
    """`shift` for an ISO string, None passing through (an event with no stated end)."""
    if value is None or years == 0:
        return value
    return shift(datetime.fromisoformat(value), years).isoformat()
