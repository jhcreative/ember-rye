"""FEEDS-03b — feed import: normalize + partial-accept, honest failure tiers.

Evidence for the 03b import acceptance criteria:

  IM-1  valid Google JSON → all rows accepted, envelope meta parsed
  IM-2  partial-accept: good rows survive, bad rows skipped-with-reason (never swallowed)
  IM-3  fatal parse (truncated JSON) → 422, nothing returned as records
  IM-4  reviews.csv template = header row; a filled template round-trips to records
  IM-5  CSV formula-injection neutralized (=,+,-,@ prefixed inert)
  IM-6  csv.Error (NUL byte) → 422 fatal
  IM-7  upload > FEED_IMPORT_MAX_BYTES → 413 (bounded read)
  IM-8  accepted rows bounded by MAX_STATIC_ITEMS (a huge export can't blow the store)

Two tiers: a fatal parse raises FeedImportError (→ 413/422, nothing usable); a
row-level failure is partial-accept (good rows in, bad rows skipped-with-reason).
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from core.integrations.feed_import import (
    FeedImportError,
    normalize_custom_csv,
    normalize_reviews_csv,
    normalize_reviews_json,
    reviews_csv_template,
    sanitize_cell,
)

_GOOGLE_JSON = json.dumps(
    {
        "source": "google_places_api",
        "business_name": "Bionic Bloom",
        "rating_summary": {"average": 4.8, "total_count": 27},
        "reviews": [
            {"author_name": "Ada", "rating": 5, "text": "Wonderful"},
            {"author_name": "Bo", "rating": 4, "text": "Great", "published_at": "2026-03-11"},
        ],
    }
).encode()


# ---- Service: Google JSON (IM-1, IM-2, IM-3, IM-8) ------------------------


def test_reviews_json_all_accepted() -> None:
    # IM-1 — every valid row accepted; envelope + declared aggregate parsed.
    meta, records, skipped = normalize_reviews_json(_GOOGLE_JSON)
    assert meta.source == "google_places_api"
    assert meta.rating_summary is not None and meta.rating_summary.total_count == 27
    assert len(records) == 2 and skipped == []
    assert records[0]["author_name"] == "Ada"


def test_reviews_json_partial_accept() -> None:
    # IM-2 — 2 good + 1 bad (rating out of range) → 2 accepted, 1 skipped-with-reason.
    payload = json.dumps(
        {
            "source": "old_site",
            "reviews": [
                {"author_name": "Ada", "rating": 5, "text": "ok"},
                {"author_name": "Bad", "rating": 9, "text": "nope"},  # rating not 1..5
                {"author_name": "Cy", "rating": 4, "text": "fine"},
            ],
        }
    ).encode()
    _meta, records, skipped = normalize_reviews_json(payload)
    assert len(records) == 2
    assert [s.row for s in skipped] == [2]
    assert "rating" in skipped[0].reason
    # The good rows survived intact — a bad row does not poison its neighbours.
    assert {r["author_name"] for r in records} == {"Ada", "Cy"}


def test_reviews_json_maps_google_field_names() -> None:
    # John 2026-07-11 — a raw Google export still imports: the reviewer's photo maps to our
    # image_url, the profile link to our click-out source_url; Google's own source/relative_time
    # are dropped (extra="forbid"). The two URLs are optional; author_name/rating/text required.
    payload = json.dumps(
        {
            "source": "google_places_api",
            "reviews": [
                {
                    "author_name": "A",
                    "rating": 5,
                    "text": "x",
                    "author_photo_url": "https://cdn.x/p.jpg",
                    "author_profile_url": "https://maps.example/u/1",
                    "relative_time": "a year ago",
                    "source": "google",
                },
            ],
        }
    ).encode()
    _meta, records, skipped = normalize_reviews_json(payload)
    assert skipped == []
    assert records[0]["image_url"] == "https://cdn.x/p.jpg"
    assert records[0]["source_url"] == "https://maps.example/u/1"
    # Google's own extra fields did not leak through.
    assert "relative_time" not in records[0] and "source" not in records[0]


def test_reviews_json_truncated_is_fatal() -> None:
    # IM-3 — a truncated body is a fatal parse: raise, nothing returned.
    with pytest.raises(FeedImportError):
        normalize_reviews_json(b'{"source":"x","reviews":[{"author_name"')


def test_reviews_json_missing_array_is_fatal() -> None:
    with pytest.raises(FeedImportError):
        normalize_reviews_json(b'{"source": "x"}')


def test_reviews_json_bounded_by_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    # IM-8 — accepted rows are bounded by MAX_STATIC_ITEMS; the overflow is skipped
    # (over-cap, honestly reported) so a huge export can't blow the inline store.
    import core.config
    import core.integrations.feed_import as fi

    stub = SimpleNamespace(
        MAX_STATIC_ITEMS=2, FEED_IMPORT_MAX_BYTES=1_000_000, MAX_REVIEW_TEXT=5000
    )
    monkeypatch.setattr(core.config, "get_settings", lambda: stub)
    monkeypatch.setattr(fi, "get_settings", lambda: stub)
    payload = json.dumps(
        {
            "source": "s",
            "reviews": [{"author_name": f"A{i}", "rating": 5, "text": "x"} for i in range(3)],
        }
    ).encode()
    _meta, records, skipped = normalize_reviews_json(payload)
    assert len(records) == 2
    assert len(skipped) == 1 and "cap" in skipped[0].reason


# ---- Service: CSV (IM-4, IM-5, IM-6) --------------------------------------


def test_sanitize_cell_neutralizes_formula() -> None:
    # IM-5 — a formula-triggering cell is prefixed inert; value preserved, not stripped.
    assert sanitize_cell("=SUM(A1)") == "'=SUM(A1)"
    assert sanitize_cell("+1") == "'+1"
    assert sanitize_cell("@cmd") == "'@cmd"
    assert sanitize_cell("normal") == "normal"


def test_reviews_csv_roundtrip_and_injection() -> None:
    # IM-4/IM-5 — a filled reviews template round-trips to a record; a formula in a
    # text cell is neutralized in the stored value.
    csv = b"author_name,rating,text,published_at\nAda,5,=HYPERLINK(x),2026-03-11\n"
    _meta, records, skipped = normalize_reviews_csv(csv)
    assert skipped == [] and len(records) == 1
    assert records[0]["author_name"] == "Ada" and records[0]["rating"] == 5
    assert records[0]["text"] == "'=HYPERLINK(x)"  # neutralized inert


def test_reviews_csv_bad_row_skipped() -> None:
    # IM-2 (CSV) — a row with a non-numeric rating is skipped-with-reason.
    csv = b"author_name,rating,text\nAda,5,ok\nBo,NaN,bad\n"
    _meta, records, skipped = normalize_reviews_csv(csv)
    assert len(records) == 1 and [s.row for s in skipped] == [3]


def test_csv_bad_encoding_is_fatal() -> None:
    # IM-6 — a malformed upload (invalid UTF-8) is a fatal parse → FeedImportError
    # (→ 422), the same all-or-nothing tier as a csv.Error, never a 500.
    with pytest.raises(FeedImportError):
        normalize_reviews_csv(b"author_name,rating,text\n\xff\xfe,5,bad\n")


def test_csv_no_header_is_fatal() -> None:
    with pytest.raises(FeedImportError):
        normalize_reviews_csv(b"")


def test_custom_csv_keeps_open_fields() -> None:
    _headers, records, skipped = normalize_custom_csv(b"a,b\n1,2\n3,4\n")
    assert skipped == [] and records == [{"a": "1", "b": "2"}, {"a": "3", "b": "4"}]


def test_reviews_template_header() -> None:
    # IM-4 — the template is exactly the field→schema.org mapping header row.
    assert reviews_csv_template() == "author_name,rating,text,published_at,source_url,image_url\n"


# ---- Endpoint: multipart, bounded read, honest status ---------------------


async def test_import_endpoint_partial_accept(admin_client) -> None:
    # IM-1/IM-2 at the edge — 200 with accepted + skipped honestly reported.
    payload = json.dumps(
        {
            "source": "google_places_api",
            "reviews": [
                {"author_name": "Ada", "rating": 5, "text": "ok"},
                {"author_name": "Bad", "rating": 0, "text": "x"},  # rating < 1
            ],
        }
    ).encode()
    async with admin_client as c:
        r = await c.post(
            "/api/feeds/import",
            files={"file": ("reviews.json", payload, "application/json")},
            data={"format": "google_json", "feed_type": "reviews"},
        )
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok" and body["feed_type"] == "reviews"
    assert body["accepted"] == 1 and len(body["skipped"]) == 1
    assert body["meta"]["source"] == "google_places_api"
    assert "author_name" in body["fields"]


async def test_import_endpoint_fatal_is_422(admin_client) -> None:
    # IM-3 — a truncated upload is a fatal parse → 422, nothing returned.
    async with admin_client as c:
        r = await c.post(
            "/api/feeds/import",
            files={"file": ("r.json", b'{"reviews": [', "application/json")},
            data={"format": "google_json", "feed_type": "reviews"},
        )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "FEED_IMPORT_INVALID"


async def test_import_endpoint_too_large_is_413(admin_client, monkeypatch) -> None:
    # IM-7 — an upload over the cap is refused 413 via the bounded read (never buffered).
    monkeypatch.setattr(
        "routers.integrations.get_settings", lambda: SimpleNamespace(FEED_IMPORT_MAX_BYTES=10)
    )
    async with admin_client as c:
        r = await c.post(
            "/api/feeds/import",
            files={"file": ("big.csv", b"author_name,rating,text\n" + b"x" * 100, "text/csv")},
            data={"format": "csv", "feed_type": "reviews"},
        )
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "FEED_IMPORT_TOO_LARGE"


async def test_import_requires_editor(anon_client) -> None:
    async with anon_client as c:
        r = await c.post(
            "/api/feeds/import",
            files={"file": ("r.json", _GOOGLE_JSON, "application/json")},
            data={"format": "google_json", "feed_type": "reviews"},
        )
    assert r.status_code == 401


async def test_reviews_template_endpoint(admin_client) -> None:
    # IM-4 — the template downloads as text/csv with the mapping header row.
    async with admin_client as c:
        r = await c.get("/api/feeds/templates/reviews.csv")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    assert r.text.strip() == "author_name,rating,text,published_at,source_url,image_url"


async def test_reviews_template_requires_editor(anon_client) -> None:
    async with anon_client as c:
        r = await c.get("/api/feeds/templates/reviews.csv")
    assert r.status_code == 401
