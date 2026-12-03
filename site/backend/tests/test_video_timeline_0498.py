"""BACKLOG-0498 — a Video block's start, key moments, length and transcript, at the edge.

  - start              whole seconds, 0..12h; 0 and null are absent (T-1)
  - duration           whole seconds, 1..12h
  - moments            up to 8 (label, seconds), strictly ascending, each before the end
  - transcript_anchor  a Section anchor's shape (BACKLOG-0416), never a URL

A video stored before 1.1.8 has none of them and stores its old bytes. The gallery's films carry
none: `extra="forbid"` refuses each there. Pure Pydantic, plus one round trip through the page PUT.
"""

from __future__ import annotations

import re
import uuid
from pathlib import Path

import httpx
import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from schemas.blocks import PageBlock
from schemas.video_moments import MAX_MOMENT_LABEL_LEN, MAX_VIDEO_MOMENTS, MAX_VIDEO_SECONDS

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)
_ID = "dQw4w9WgXcQ"


def _video(**over: object) -> dict[str, object]:
    v: dict[str, object] = {"type": "video", "youtube_id": _ID}
    v.update(over)
    return v


def _dump(raw: dict[str, object]) -> dict[str, object]:
    return dict(_block.dump_python(_block.validate_python(raw), mode="json"))


def _refused(raw: dict[str, object]) -> str:
    with pytest.raises(ValidationError) as err:
        _block.validate_python(raw)
    return str(err.value)


def _moments(*pairs: tuple[str, int]) -> list[dict[str, object]]:
    return [{"label": label, "seconds": s} for label, s in pairs]


# ── absent by default: old bytes ──────────────────────────────────────────────


_TIMELINE = ("start", "duration", "moments", "transcript_anchor")


def test_a_video_without_a_timeline_stores_its_old_bytes() -> None:
    # 1.1.7's dump of a bare video: the id and the two nullable labels, nothing else.
    assert _dump(_video()) == {"type": "video", "youtube_id": _ID, "title": None, "caption": None}


@pytest.mark.parametrize(
    "over",
    [
        {"start": None},
        {"start": 0},
        {"duration": None},
        {"moments": None},
        {"moments": []},
        {"transcript_anchor": None},
    ],
)
def test_empty_values_are_absent(over: dict[str, object]) -> None:
    out = _dump(_video(**over))
    assert not any(k in out for k in _TIMELINE), out


def test_a_whole_timeline_round_trips() -> None:
    raw = _video(
        start=12,
        duration=272,
        moments=_moments(("Intro", 0), ("The chain begins", 77), ("Questions", 201)),
        transcript_anchor="transcript",
    )
    out = _dump(raw)
    assert out["start"] == 12
    assert out["duration"] == 272
    assert out["moments"] == _moments(("Intro", 0), ("The chain begins", 77), ("Questions", 201))
    assert out["transcript_anchor"] == "transcript"


def test_a_label_is_trimmed() -> None:
    assert _dump(_video(moments=_moments(("  Intro  ", 3))))["moments"] == _moments(("Intro", 3))


# ── seconds: whole, bounded, digits only ──────────────────────────────────────


@pytest.mark.parametrize("bad", [-1, MAX_VIDEO_SECONDS + 1, 1.5, "77", True, "1:17"])
def test_start_is_a_whole_number_of_seconds_in_range(bad: object) -> None:
    _refused(_video(start=bad))


@pytest.mark.parametrize("bad", [0, -5, MAX_VIDEO_SECONDS + 1, 2.0, "272", "PT4M32S", False])
def test_duration_is_a_positive_whole_number_of_seconds(bad: object) -> None:
    _refused(_video(duration=bad))


@pytest.mark.parametrize("bad", [-1, MAX_VIDEO_SECONDS + 1, 7.5, "77", None, True])
def test_a_moment_starts_at_a_whole_second_in_range(bad: object) -> None:
    _refused(_video(moments=[{"label": "A", "seconds": bad}]))


def test_the_bounds_themselves_are_taken() -> None:
    out = _dump(_video(start=MAX_VIDEO_SECONDS, moments=_moments(("Last", MAX_VIDEO_SECONDS))))
    assert out["start"] == MAX_VIDEO_SECONDS


# ── moments: labelled, capped, in order, before the end ───────────────────────


@pytest.mark.parametrize("bad", ["", "   ", "x" * (MAX_MOMENT_LABEL_LEN + 1), "a\x00b", None])
def test_a_moment_has_a_label_within_bounds(bad: object) -> None:
    _refused(_video(moments=[{"label": bad, "seconds": 3}]))


def test_a_moment_carries_only_its_label_and_seconds() -> None:
    _refused(_video(moments=[{"label": "A", "seconds": 3, "url": "https://evil.example"}]))


def test_eight_moments_at_most_and_the_422_says_so() -> None:
    eight = _moments(*[(f"M{i}", i * 10) for i in range(MAX_VIDEO_MOMENTS)])
    assert _dump(_video(moments=eight))["moments"] == eight
    nine = _moments(*[(f"M{i}", i * 10) for i in range(MAX_VIDEO_MOMENTS + 1)])
    assert f"{MAX_VIDEO_MOMENTS} key moments at most" in _refused(_video(moments=nine))


def test_moments_run_in_time_order_with_no_two_at_one_second() -> None:
    assert "time order" in _refused(_video(moments=_moments(("B", 20), ("A", 10))))
    assert "time order" in _refused(_video(moments=_moments(("A", 10), ("B", 10))))


def test_the_timeline_falls_inside_the_duration() -> None:
    assert "before its end" in _refused(_video(duration=60, start=60))
    assert "before the video's end" in _refused(
        _video(duration=60, moments=_moments(("A", 10), ("B", 60)))
    )
    # Without a duration the edge can't know the end; any second in range is taken.
    assert _dump(_video(start=500, moments=_moments(("A", 900))))["start"] == 500


# ── transcript_anchor: a Section anchor's shape ───────────────────────────────


@pytest.mark.parametrize(
    "bad",
    ["Transcript", "https://x.example/#t", "#transcript", "tlr-skip", "a b", "1abc", "x" * 61, ""],
)
def test_the_transcript_is_named_by_a_section_anchor(bad: str) -> None:
    _refused(_video(transcript_anchor=bad))


# ── the gallery's films carry no timeline ─────────────────────────────────────


@pytest.mark.parametrize(
    "field,value",
    [("start", 5), ("duration", 60), ("moments", _moments(("A", 1))), ("transcript_anchor", "t")],
)
def test_a_gallery_film_carries_no_timeline(field: str, value: object) -> None:
    _refused({"type": "video_gallery", "items": [{"youtube_id": _ID, field: value}]})


# ── the page edge ─────────────────────────────────────────────────────────────


async def _blocks_page(db_session: AsyncSession) -> None:
    db_session.add(
        Page(
            id=uuid.uuid4(),
            slug="watch",
            title="Watch",
            html="",
            js="",
            scss="",
            sort_order=1,
            is_home=False,
            status="draft",
            content_mode="blocks",
            blocks=[],
        )
    )
    await db_session.commit()


def _put(blocks: list[dict[str, object]]) -> dict[str, object]:
    return {
        "title": "Watch",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": blocks,
    }


@pytest.mark.asyncio
async def test_the_page_put_round_trips_a_timeline_and_refuses_a_bad_one(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _blocks_page(db_session)
    good = _video(
        start=5, duration=120, moments=_moments(("A", 10), ("B", 70)), transcript_anchor="t"
    )
    async with admin_client as client:
        put = await client.put("/api/pages/watch", json=_put([good]))
        assert put.status_code == 200, put.text
        stored = (await client.get("/api/pages/watch?preview=1")).json()["blocks"][0]
        bad = await client.put(
            "/api/pages/watch", json=_put([_video(moments=_moments(("B", 70), ("A", 10)))])
        )
    assert {k: stored[k] for k in ("start", "duration", "moments", "transcript_anchor")} == {
        "start": 5,
        "duration": 120,
        "moments": _moments(("A", 10), ("B", 70)),
        "transcript_anchor": "t",
    }
    assert bad.status_code == 422
    assert "time order" in bad.text


# ── the editor mirrors the bounds (test_video_gallery's V-1 pattern) ──────────

_BACKEND = Path(__file__).resolve().parents[1]
_VIDEO_TS = [
    _BACKEND.parent / d / "app" / "lib" / "section" / "video.ts"
    for d in ("frontend-react", "frontend")
]


def test_the_editor_mirrors_the_timeline_bounds() -> None:
    path = next((p for p in _VIDEO_TS if p.is_file()), None)
    assert path is not None, f"video.ts not found at {[str(p) for p in _VIDEO_TS]}"
    source = path.read_text()
    for name, edge in {
        "MAX_VIDEO_SECONDS": MAX_VIDEO_SECONDS,
        "MAX_VIDEO_MOMENTS": MAX_VIDEO_MOMENTS,
        "MAX_MOMENT_LABEL_LEN": MAX_MOMENT_LABEL_LEN,
    }.items():
        found = re.search(rf"export const {name} = (\d+);", source)
        assert found, f"no `export const {name} = <n>;` in {path}"
        assert int(found.group(1)) == edge, (
            f"{name}: the editor says {found.group(1)}, the edge {edge}"
        )
