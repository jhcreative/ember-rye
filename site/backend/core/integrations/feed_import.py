"""Feed import — parse + normalize author-supplied data into static records (FEEDS-03b).

Stateless, like `/inspect`: parse the upload → normalize to canonical records →
return them + an honest result. NOTHING is persisted here; the editor saves the
binding through the existing page-update path (one write path — PQ-4).

Two failure tiers (mirrors the Providers import ethic exactly):
  - FATAL parse (this module raises FeedImportError) → the router returns 422 with
    the reason, nothing usable. Truncated JSON, a `csv.Error`, no header, bad UTF-8.
  - Row-level SOFT failure → partial-accept: good rows are returned, bad rows are
    reported in `skipped` with an honest reason (DOD-5 — never swallowed).

Security (Orly, BP-6 / threat T-I6), each commented where it happens:
  1. Formula/CSV injection — a cell beginning `= + - @` (or tab/CR) is neutralized
     to inert text on ingest (`sanitize_cell`), preserved-but-not-executable.
  2. Oversized upload — the ROUTER reads bounded (`file.read(cap+1)` → 413); this
     module re-checks the byte cap before decode as defense in depth.
  3. JSON parse-bomb — `json.loads` over a bounded body; deep nesting raises and is
     caught as a fatal parse (422), never a 500. Accepted rows are capped at
     MAX_STATIC_ITEMS so a huge export can't blow the inline jsonb store.
Uses only the stdlib `csv`/`json` (no new dependency — supply-chain policy).
"""

from __future__ import annotations

import csv
import io
import json
from datetime import UTC, datetime
from typing import Literal

from core.config import get_settings
from schemas.feeds import ReviewItem, SkippedRow, StaticFeedMeta

# The reviews CSV template header (contract §7) — the header IS the field→schema.org
# mapping, so filling the template is how a non-technical author produces valid data.
# author_name/rating/text required; published_at/source_url/image_url optional (John, 2026-07-11).
REVIEWS_CSV_HEADERS: tuple[str, ...] = (
    "author_name",
    "rating",
    "text",
    "published_at",
    "source_url",
    "image_url",
)

# The Google Places export uses its own field names for the two optional URLs — map them
# to our canonical model so a raw Google JSON still imports: the reviewer's photo is our
# author image, the reviewer's profile link is our click-out source (John, 2026-07-11).
_GOOGLE_REVIEW_FIELD_MAP: dict[str, str] = {
    "author_photo_url": "image_url",
    "author_profile_url": "source_url",
}
# Keys carried through from a JSON review entry as-is (everything else — e.g. Google's
# `source`/`relative_time` — is dropped; extra="forbid" would otherwise reject them).
_REVIEW_PASSTHROUGH: tuple[str, ...] = (
    "id",
    "author_name",
    "rating",
    "text",
    "published_at",
    "source_url",
    "image_url",
)


def _map_review_entry(entry: dict[str, object]) -> dict[str, object]:
    """Normalize a JSON review entry's field names to our canonical ReviewItem shape."""
    out: dict[str, object] = {k: entry[k] for k in _REVIEW_PASSTHROUGH if entry.get(k) is not None}
    for google_key, our_key in _GOOGLE_REVIEW_FIELD_MAP.items():
        if entry.get(google_key) is not None and our_key not in out:
            out[our_key] = entry[google_key]
    return out


# Spreadsheet formula triggers (tab/CR included — some sheets strip a leading
# tab/CR then evaluate the following `=`). Mirrors the Providers CSV lesson.
_FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r")


class FeedImportError(Exception):
    """A fatal parse error (oversize, bad encoding, no header, unparseable JSON/CSV).

    The router maps this to a 422 under `code`; nothing is returned as records."""

    code = "FEED_IMPORT_INVALID"


def sanitize_cell(value: str) -> str:
    """Neutralize formula/CSV injection while preserving the value (defense #1).

    If the first non-whitespace char is a formula trigger, prefix the cell with a
    single quote so a spreadsheet renders it as literal text. We do NOT strip the
    trigger (that would silently mutate the author's data) — we make it inert.
    """
    stripped = value.lstrip()
    if stripped and stripped[0] in _FORMULA_TRIGGERS:
        return "'" + value
    return value


def _check_size(raw: bytes) -> None:
    cap = get_settings().FEED_IMPORT_MAX_BYTES
    if len(raw) > cap:
        raise FeedImportError(f"file exceeds max size ({len(raw)} > {cap} bytes)")


def _decode(raw: bytes) -> str:
    # Strict UTF-8 (utf-8-sig tolerates a BOM); an honest failure beats mojibake.
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise FeedImportError(f"file is not valid UTF-8: {exc}") from exc


def _accept_reviews(
    rows: list[tuple[int, dict[str, object]]], upload_time: datetime
) -> tuple[list[dict[str, object]], list[SkippedRow]]:
    """Validate candidate review dicts → (accepted records, skipped rows).

    Each row is `(source_row, raw_dict)`. `published_at` is REQUIRED but a row with none is
    defaulted to `upload_time` (the moment of this import) so nothing is skipped for a
    missing date (John, 2026-07-11). A row that still fails ReviewItem validation is
    skipped-with-reason; a row past MAX_STATIC_ITEMS is skipped as over-cap (03a's cap).
    """
    cap = get_settings().MAX_STATIC_ITEMS
    accepted: list[dict[str, object]] = []
    skipped: list[SkippedRow] = []
    for source_row, candidate in rows:
        if len(accepted) >= cap:
            skipped.append(SkippedRow(row=source_row, reason=f"feed record cap reached ({cap})"))
            continue
        if not candidate.get("published_at"):
            candidate = {**candidate, "published_at": upload_time}
        # `source` is the approval path's mark (BACKLOG-0185); a row in a file cannot claim
        # it — an imported record is imported, whatever its JSON says.
        candidate = {k: v for k, v in candidate.items() if k != "source"}
        try:
            item = ReviewItem.model_validate(candidate)
        except ValueError as exc:
            skipped.append(SkippedRow(row=source_row, reason=_first_reason(exc)))
            continue
        accepted.append(item.model_dump(mode="json", exclude_none=True))
    return accepted, skipped


def _first_reason(exc: ValueError) -> str:
    """A short, honest reason from a pydantic/validation error (first problem)."""
    from pydantic import ValidationError

    if isinstance(exc, ValidationError):
        err = exc.errors()[0]
        loc = ".".join(str(p) for p in err.get("loc", ())) or "row"
        return f"{loc}: {err.get('msg', 'invalid')}"
    return str(exc) or "invalid row"


def normalize_reviews_json(
    raw: bytes,
) -> tuple[StaticFeedMeta, list[dict[str, object]], list[SkippedRow]]:
    """Parse the Google-export reviews envelope → (meta, accepted records, skipped).

    Fatal (FeedImportError → 422): not JSON, not an object, or no `reviews` array.
    A missing envelope `source` defaults to 'import' so hand-assembled data still
    validates; the declared `rating_summary` (if any) rides along untouched (PQ-5).
    """
    _check_size(raw)
    text = _decode(raw)
    try:
        # json.loads over a bounded body; pathological nesting raises RecursionError,
        # caught here as a fatal parse (422) rather than escaping as a 500.
        data = json.loads(text)
    except (json.JSONDecodeError, RecursionError, ValueError) as exc:
        raise FeedImportError(f"file is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise FeedImportError("reviews JSON must be an object with a 'reviews' array")
    reviews = data.get("reviews")
    if not isinstance(reviews, list):
        raise FeedImportError("reviews JSON is missing the 'reviews' array")

    envelope = {k: v for k, v in data.items() if k != "reviews"}
    envelope.setdefault("source", "import")
    try:
        meta = StaticFeedMeta.model_validate(envelope)
    except ValueError as exc:
        raise FeedImportError(f"reviews envelope is invalid: {_first_reason(exc)}") from exc

    candidates: list[tuple[int, dict[str, object]]] = []
    skipped: list[SkippedRow] = []
    for index, entry in enumerate(reviews):
        source_row = index + 1
        if isinstance(entry, dict):
            # Map Google's field names (author_photo_url/author_profile_url) to ours.
            candidates.append((source_row, _map_review_entry(entry)))
        else:
            skipped.append(SkippedRow(row=source_row, reason="review entry is not an object"))
    accepted, more_skipped = _accept_reviews(candidates, datetime.now(UTC))
    return meta, accepted, skipped + more_skipped


# BACKLOG-0533: the byte cap bounds the file, not the work. A wide header multiplied into
# rows x columns of cells, every row was buffered whatever the record cap, all on the event
# loop. So a header past this many columns is refused before a row is read, and no more rows
# than the record cap are ever read. 200 is far past any real feed's columns.
FEED_IMPORT_MAX_COLUMNS = 200


class FeedImportTooWide(FeedImportError):
    """The CSV header has more than FEED_IMPORT_MAX_COLUMNS columns (the router: a named 422)."""

    code = "FEED_IMPORT_TOO_WIDE"


def _read_csv(raw: bytes) -> tuple[list[str], list[tuple[int, dict[str, str]]], SkippedRow | None]:
    """Decode + parse a CSV upload → (header field names, [(source_row, rowdict)], the cut).

    Fatal on oversize / bad UTF-8 / no header / a header past FEED_IMPORT_MAX_COLUMNS /
    malformed CSV (csv.Error mid-iterate, e.g. a NUL byte). Cells are formula-neutralized
    here so every downstream consumer receives inert text. A row carries only the cells it
    has (a short row is not padded to the header; cells past the header are dropped). At most
    MAX_STATIC_ITEMS rows are read (a read limit, counting every non-empty line read, not the
    records accepted): when more follow, reading stops and the cut is one SkippedRow naming
    the first unread row (0533).
    """
    _check_size(raw)
    text = _decode(raw)
    cap = get_settings().MAX_STATIC_ITEMS
    reader = csv.reader(io.StringIO(text))
    rows: list[tuple[int, dict[str, str]]] = []
    cut: SkippedRow | None = None
    try:
        fieldnames = next(reader, None)
        if fieldnames is None:
            raise FeedImportError("file has no header row")
        if len(fieldnames) > FEED_IMPORT_MAX_COLUMNS:
            raise FeedImportTooWide(
                f"file has {len(fieldnames)} columns; at most {FEED_IMPORT_MAX_COLUMNS} are read"
            )
        names = [h.strip() for h in fieldnames]
        headers = [h for h in names if h]
        for index, cells in enumerate(c for c in reader if c):
            # An empty line is nothing (csv.DictReader skipped it too); the row number counts
            # records, as it always has: the header is row 1.
            source_row = index + 2
            if len(rows) >= cap:
                cut = SkippedRow(
                    row=source_row, reason=f"read limit of {cap} rows reached; no later row read"
                )
                break
            clean: dict[str, str] = {}
            for name, value in zip(names, cells, strict=False):
                if name:
                    clean[name] = sanitize_cell(value).strip()
            rows.append((source_row, clean))
    except csv.Error as exc:
        raise FeedImportError(f"malformed CSV: {exc}") from exc
    return headers, rows, cut


def normalize_reviews_csv(raw: bytes) -> tuple[None, list[dict[str, object]], list[SkippedRow]]:
    """Parse a reviews CSV (the §7 template) → (None, accepted records, skipped).

    A flat CSV has no envelope, so meta is None. `rating` arrives as text and is
    coerced by ReviewItem; a row failing bounds (rating, missing author_name, empty
    text) is skipped-with-reason. Unknown columns are ignored (columns, not rows).
    """
    _headers, rows, cut = _read_csv(raw)
    candidates: list[tuple[int, dict[str, object]]] = []
    for source_row, rowdict in rows:
        candidate: dict[str, object] = {
            k: v for k, v in rowdict.items() if k in REVIEWS_CSV_HEADERS and v != ""
        }
        candidates.append((source_row, candidate))
    accepted, skipped = _accept_reviews(candidates, datetime.now(UTC))
    return None, accepted, skipped + ([cut] if cut else [])


def normalize_custom_csv(raw: bytes) -> tuple[None, list[dict[str, object]], list[SkippedRow]]:
    """Parse a custom CSV → open records (every column kept as a field, no schema).

    A custom static feed imposes no shape: each non-empty row becomes a record of
    its columns. The only bound is the record cap; there is nothing to 'skip' for
    shape, so `skipped` carries only the over-cap cut.
    """
    headers, rows, cut = _read_csv(raw)
    accepted: list[dict[str, object]] = []
    for _source_row, rowdict in rows:
        if not any(rowdict.values()):
            continue  # a wholly blank row is nothing, not an error
        accepted.append({h: rowdict.get(h, "") for h in headers})
    # _read_csv read no more rows than the record cap, so the cut is the only over-cap entry.
    return None, accepted, [cut] if cut else []


def normalize_upload(
    raw: bytes, format: Literal["google_json", "csv"], feed_type: Literal["reviews", "custom"]
) -> tuple[
    Literal["reviews", "custom"], StaticFeedMeta | None, list[dict[str, object]], list[SkippedRow]
]:
    """One upload → (resolved feed type, meta, accepted records, skipped). Synchronous and
    CPU-bound: the router runs it in the threadpool, never on the event loop (BACKLOG-0533).

    Only the google_json path yields an envelope (custom JSON is deferred, SD-3); both CSV
    normalizers return None for meta."""
    if format == "google_json":
        meta, records, skipped = normalize_reviews_json(raw)
        return "reviews", meta, records, skipped
    if feed_type == "reviews":
        return "reviews", *normalize_reviews_csv(raw)
    return "custom", *normalize_custom_csv(raw)


def discover_fields(records: list[dict[str, object]]) -> list[str]:
    """The templatable field names across accepted records, in first-seen order."""
    # A dict keeps insertion order with O(1) membership (a list made this rows x fields^2).
    seen: dict[str, None] = {}
    for record in records:
        seen.update(dict.fromkeys(record))
    return list(seen)


def reviews_csv_template() -> str:
    """The reviews CSV template — a single header row (the field→schema.org contract)."""
    return ",".join(REVIEWS_CSV_HEADERS) + "\n"
