"""BACKLOG-0454 — a post's Published date can be set in the Workbench (editor and above).

The explicit write and its editor tier are BLOG-06's (test_pages_status.py, re-run with this).
New here:

  - AC-4: a date after today is refused with 422 PUBLISHED_AT_IN_FUTURE, on update and create.
    "Today" is the calendar day where it is earliest on Earth (UTC+14), so the field's
    day-precision value (that day at 12:00 UTC, AC-3) is accepted for every editor's "today",
    and nothing dated tomorrow anywhere is. Scheduling is a different feature.
  - AC-5: a date set on a draft survives its first publish; a draft with no date gets the
    publish moment.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from routers._pages.update import _refuse_future_published_at
from tests.conftest import make_role_client

_BLOCKS: dict[str, Any] = {
    "title": "Episode 6",
    "html": "",
    "js": "",
    "scss": "",
    "content_mode": "blocks",
    "blocks": [
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "Episode 6"}]},
            "content": [{"type": "p", "inlines": [{"text": "The re-run."}]}],
            "image": None,
        }
    ],
}


def _noon(day: datetime) -> str:
    """The field's value for a calendar day (AC-3): that day at 12:00 UTC."""
    return f"{day.date().isoformat()}T12:00:00Z"


def _as_utc(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


@pytest.mark.asyncio
async def test_a_future_date_is_refused_on_update(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    editor = await make_role_client(db_session, "editor", "editor-0454@example.test")
    async with editor as e:
        assert (await e.post("/api/pages", json={"slug": "ep6", "title": "E6"})).status_code == 201
        in_two_days = datetime.now(UTC) + timedelta(days=2)
        resp = await e.put("/api/pages/ep6", json={**_BLOCKS, "published_at": _noon(in_two_days)})
        assert resp.status_code == 422, resp.text
        assert resp.json()["error"]["code"] == "PUBLISHED_AT_IN_FUTURE"
        assert resp.json()["error"]["message"] == "A post can't be dated after today."
        # A timestamp a minute past "today everywhere" is refused too, not only a noon value.
        just_past = (datetime.now(UTC) + timedelta(hours=14)).replace(
            hour=23, minute=59, second=0, microsecond=0
        ) + timedelta(minutes=2)
        late = await e.put(
            "/api/pages/ep6", json={**_BLOCKS, "published_at": just_past.isoformat()}
        )
        assert late.status_code == 422
        read = (await e.get("/api/pages/ep6?preview=1")).json()
        assert read["published_at"] is None


@pytest.mark.asyncio
async def test_today_and_the_past_are_accepted(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    editor = await make_role_client(db_session, "editor", "editor-0454b@example.test")
    async with editor as e:
        assert (await e.post("/api/pages", json={"slug": "ep7", "title": "E7"})).status_code == 201
        # Today at 12:00 UTC can be hours ahead of the clock (before noon UTC). It is still today.
        today = await e.put(
            "/api/pages/ep7", json={**_BLOCKS, "published_at": _noon(datetime.now(UTC))}
        )
        assert today.status_code == 200, today.text
        past = await e.put(
            "/api/pages/ep7", json={**_BLOCKS, "published_at": "2025-05-15T12:00:00Z"}
        )
        assert past.status_code == 200, past.text
        assert _as_utc(past.json()["published_at"]) == datetime(2025, 5, 15, 12, tzinfo=UTC)


@pytest.mark.asyncio
async def test_a_future_date_is_refused_on_create(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    editor = await make_role_client(db_session, "editor", "editor-0454c@example.test")
    async with editor as e:
        resp = await e.post(
            "/api/pages",
            json={
                "slug": "ep8",
                "title": "E8",
                "published_at": _noon(datetime.now(UTC) + timedelta(days=3)),
            },
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["error"]["code"] == "PUBLISHED_AT_IN_FUTURE"


@pytest.mark.asyncio
async def test_an_author_still_cannot_set_the_date(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """BLOG-06 AC-06.04 holds: the tier refusal comes first, even for a future date."""
    author = await make_role_client(db_session, "author", "author-0454@example.test")
    async with author as a:
        assert (await a.post("/api/pages", json={"slug": "ep9", "title": "E9"})).status_code == 201
        for value in ("2025-05-15T12:00:00Z", _noon(datetime.now(UTC) + timedelta(days=2))):
            resp = await a.put("/api/pages/ep9", json={**_BLOCKS, "published_at": value})
            assert resp.status_code == 403
            assert resp.json()["error"]["code"] == "CONTENT_PRIVILEGE"


@pytest.mark.asyncio
async def test_a_date_set_on_a_draft_survives_its_first_publish(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-5. The server stamps the publish moment only when the date is empty."""
    editor = await make_role_client(db_session, "editor", "editor-0454d@example.test")
    async with editor as e:
        assert (
            await e.post("/api/pages", json={"slug": "ep10", "title": "E10"})
        ).status_code == 201
        dated = await e.put(
            "/api/pages/ep10", json={**_BLOCKS, "published_at": "2025-05-15T12:00:00Z"}
        )
        assert dated.status_code == 200, dated.text
        assert dated.json()["status"] == "draft"
        published = await e.put("/api/pages/ep10", json={**_BLOCKS, "status": "published"})
        assert published.status_code == 200, published.text
        assert _as_utc(published.json()["published_at"]) == datetime(2025, 5, 15, 12, tzinfo=UTC)

        # A draft with no date gets the publish moment, as before.
        assert (
            await e.post("/api/pages", json={"slug": "ep11", "title": "E11"})
        ).status_code == 201
        before = datetime.now(UTC) - timedelta(seconds=5)
        fresh = await e.put("/api/pages/ep11", json={**_BLOCKS, "status": "published"})
        assert fresh.status_code == 200, fresh.text
        assert _as_utc(fresh.json()["published_at"]) >= before


# ── Cold review (2026-10-22): the INSTANT is capped, not only the day ──────────────────────
#
# The first cut compared the value's UTC date with the calendar date at UTC+14, so between 10:00
# and 23:59 UTC an API caller could set an instant up to ~38 hours ahead, which tops the index,
# the RSS feed and the sitemap. Now an instant may be at most 14 hours ahead, and the one
# exception is the Workbench's own value: a day at 12:00:00 UTC, accepted while that day is today
# somewhere from UTC−11 to UTC+11 (AC-3's range). Driven through the clock parameter, so each
# edge is exact rather than depending on when the suite runs.

_D = datetime(2026, 10, 22, tzinfo=UTC)


def _ok(value: datetime, now: datetime) -> bool:
    try:
        _refuse_future_published_at(value, now=now)
    except AppError as err:
        assert err.code == "PUBLISHED_AT_IN_FUTURE"
        return False
    return True


@pytest.mark.parametrize(
    ("label", "value", "now", "accepted"),
    [
        # The hole the review found: 37 hours ahead, same calendar day at UTC+14.
        ("37h ahead", _D + timedelta(days=1, hours=23), _D + timedelta(hours=10), False),
        ("14h ahead, to the second", _D + timedelta(hours=24), _D + timedelta(hours=10), True),
        (
            "14h and a minute ahead",
            _D + timedelta(hours=24, minutes=1),
            _D + timedelta(hours=10),
            False,
        ),
        # A Workbench day (noon UTC) for the editors AC-3 serves:
        # UTC+11 at local 00:00 on the 22nd is 13:00 UTC on the 21st; noon on the 22nd is 23h ahead.
        ("UTC+11 at local midnight", _D + timedelta(hours=12), _D - timedelta(hours=11), True),
        # UTC−11 at local 23:59 on the 22nd is 10:59 UTC on the 23rd; their today is in the past.
        ("UTC−11 at 23:59", _D + timedelta(hours=12), _D + timedelta(hours=34, minutes=59), True),
        # The day after that is not anyone's today in the range: refused.
        ("tomorrow at UTC+11", _D + timedelta(days=1, hours=12), _D - timedelta(hours=11), False),
        # The documented edge: at UTC+12 at local 00:30, noon UTC of their today is 23.5h ahead
        # and would read as the next day there anyway (the docstring's note).
        (
            "UTC+12 at local 00:30",
            _D + timedelta(hours=12),
            _D - timedelta(hours=11, minutes=30),
            False,
        ),
        # Only an exact noon gets the day rule; a 12:00:01 instant is held to the 14h cap.
        (
            "noon plus a second",
            _D + timedelta(hours=12, seconds=1),
            _D - timedelta(hours=11),
            False,
        ),
        ("the past", datetime(2025, 5, 15, 12, tzinfo=UTC), _D, True),
        # A value with no zone is UTC, as the column stores it.
        ("naive, 37h ahead", datetime(2026, 10, 23, 23), _D + timedelta(hours=10), False),
    ],
)
def test_the_future_cap_at_each_edge(
    label: str, value: datetime, now: datetime, accepted: bool
) -> None:
    assert _ok(value, now) is accepted, label


# Second cold review #6: the docstring's window, pinned. An editor's own today (2026-10-23, the
# Workbench's noon-UTC value) is refused only in its first hours at UTC+12/+13/+14.
@pytest.mark.parametrize(
    ("now", "refused"),
    [
        ("2026-10-22T12:30:00+00:00", True),  # UTC+12 00:30 · UTC+13 01:30 · UTC+14 02:30
        ("2026-10-22T13:00:00+00:00", False),  # UTC+12 01:00 · UTC+13 02:00 · UTC+14 03:00
        ("2026-10-22T11:00:00+00:00", True),  # UTC+13 00:00 · UTC+14 01:00
    ],
)
def test_own_today_far_east_is_refused_only_in_its_first_hours(now: str, refused: bool) -> None:
    day = datetime(2026, 10, 23, 12, tzinfo=UTC)
    clock = datetime.fromisoformat(now)
    if refused:
        with pytest.raises(AppError):
            _refuse_future_published_at(day, now=clock)
    else:
        _refuse_future_published_at(day, now=clock)
