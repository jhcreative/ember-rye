"""BACKLOG-0533: a feed CSV import does bounded work, off the event loop.

The upload cap bounds the file, not the work: before 0533 a wide header multiplied into
rows times columns, every row was buffered whatever the record cap, and the parse ran on
the event loop. The invariants here:

  B-1  a header wider than FEED_IMPORT_MAX_COLUMNS is a named 422 (FEED_IMPORT_TOO_WIDE),
       refused before any row is read
  B-2  rows past MAX_STATIC_ITEMS are never read into memory; the cut is reported once
  B-3  the parse runs in the threadpool, never on the event loop
  B-4  discover_fields keeps first-seen order
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

import core.integrations.feed_import as fi
from core.integrations.feed_import import (
    FeedImportError,
    discover_fields,
    normalize_custom_csv,
    normalize_reviews_csv,
)
from schemas.feeds import SkippedRow


def _stub_settings(monkeypatch: pytest.MonkeyPatch, cap: int) -> None:
    stub = SimpleNamespace(
        MAX_STATIC_ITEMS=cap, FEED_IMPORT_MAX_BYTES=1_000_000, MAX_REVIEW_TEXT=5000
    )
    monkeypatch.setattr(fi, "get_settings", lambda: stub)


def _count_cells(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Watch sanitize_cell: every cell the parser processes passes through it once."""
    cells: list[str] = []
    real = fi.sanitize_cell

    def watched(value: str) -> str:
        cells.append(value)
        return real(value)

    monkeypatch.setattr(fi, "sanitize_cell", watched)
    return cells


def _wide_csv(columns: int, rows: int) -> bytes:
    header = ",".join(f"c{i}" for i in range(columns))
    return (header + "\n" + "x\n" * rows).encode()


def test_wide_header_is_refused_before_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    # B-1: one column past the cap is a fatal parse, and not one cell is processed.
    cells = _count_cells(monkeypatch)
    with pytest.raises(FeedImportError, match="columns"):
        normalize_custom_csv(_wide_csv(201, 3))
    assert cells == []


def test_header_at_the_cap_is_accepted() -> None:
    _meta, records, _skipped = normalize_custom_csv(_wide_csv(200, 1))
    assert len(records) == 1 and len(records[0]) == 200


@pytest.mark.parametrize("normalize", [normalize_custom_csv, normalize_reviews_csv])
def test_rows_past_the_cap_are_not_read(monkeypatch: pytest.MonkeyPatch, normalize) -> None:
    # B-2: with a cap of 3, a 50-row file processes at most 3 rows of cells, and the
    # cut is one honest skipped entry naming the cap, not one entry per unread row.
    _stub_settings(monkeypatch, 3)
    cells = _count_cells(monkeypatch)
    body = b"author_name,rating,text\n" + b"Ada,5,ok\n" * 50
    _meta, records, skipped = normalize(body)
    assert len(records) == 3
    assert len(cells) <= 3 * 3
    assert len(skipped) == 1 and "read limit of 3 rows" in skipped[0].reason
    assert skipped[0].row == 5


def test_short_rows_are_not_padded_to_the_header(monkeypatch: pytest.MonkeyPatch) -> None:
    # A row shorter than the header carries its own cells; missing ones read as "".
    _meta, records, _skipped = normalize_custom_csv(b"a,b,c\n1\n")
    assert records == [{"a": "1", "b": "", "c": ""}]


def test_discover_fields_first_seen_order() -> None:
    # B-4
    assert discover_fields([{"b": 1, "a": 2}, {"a": 3, "c": 4}]) == ["b", "a", "c"]


async def test_import_too_wide_is_named_422(admin_client) -> None:
    # B-1 at the edge
    async with admin_client as c:
        r = await c.post(
            "/api/feeds/import",
            files={"file": ("wide.csv", _wide_csv(201, 1), "text/csv")},
            data={"format": "csv", "feed_type": "custom"},
        )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "FEED_IMPORT_TOO_WIDE"


async def test_import_parse_runs_off_the_event_loop(admin_client, monkeypatch) -> None:
    # B-3: the normalizer is called where no event loop runs (a worker thread).
    seen: list[bool] = []
    real = fi.normalize_custom_csv

    def spy(raw: bytes) -> tuple[None, list[dict[str, object]], list[SkippedRow]]:
        try:
            asyncio.get_running_loop()
            seen.append(True)
        except RuntimeError:
            seen.append(False)
        return real(raw)

    monkeypatch.setattr(fi, "normalize_custom_csv", spy)
    # The router once imported the normalizer by name; watch that name too, wherever it is.
    monkeypatch.setattr("routers.integrations.normalize_custom_csv", spy, raising=False)
    async with admin_client as c:
        r = await c.post(
            "/api/feeds/import",
            files={"file": ("c.csv", b"a,b\n1,2\n", "text/csv")},
            data={"format": "csv", "feed_type": "custom"},
        )
    assert r.status_code == 200
    assert seen == [False]
