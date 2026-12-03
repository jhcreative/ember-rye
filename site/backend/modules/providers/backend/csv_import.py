"""Hardened CSV parsing for provider bulk import (MOD-01, threat T-I6, Orly gate).

This is the module's primary new threat surface, so the whole file is written to
the security-comment standard (explain what / why / what-this-defends-against —
the multi-tenant/crypto/parser exception to the no-comments default).

Defends against, in order of nastiness:

  1. CSV / formula injection — a cell like `=cmd()`, `+…`, `-…`, `@…` (and the
     tab/CR-prefixed variants) is a live formula when the exported CSV is later
     opened in Excel/Sheets. We NEUTRALISE on ingest: any cell whose first
     non-whitespace char is a formula trigger is prefixed with a single quote so
     spreadsheets treat it as text. The value is preserved (lossless-but-inert) —
     data goes in as data and comes back as data, never as an executable formula.
  2. Oversized upload (memory-exhaustion DoS) — the ROUTER reads the body BOUNDED
     (`file.read(MAX_UPLOAD_BYTES + 1)`), so an unbounded body is never materialised;
     this parser then rejects anything over MAX_UPLOAD_BYTES before decode/parse.
     The two together (bounded read + size check) are the cap.
  3. Row-count blowup — MAX_ROWS caps the number of data rows regardless of byte
     size (a small file can still encode a huge row count).
  4. Bad encoding / malformed CSV — we decode strict UTF-8 and reject on failure
     (an honest error beats corrupted names; BOM tolerated via utf-8-sig), and a
     `csv.Error` during iteration (NUL byte, oversized field) is turned into a
     CsvImportError → 422, never a 500.

Uses the Python STDLIB `csv` module — not a third-party dependency, so no
supply-chain review is triggered (dependencies-and-supply-chain policy). Parsing
is separated from persistence: this parser returns sanitised, structurally-valid
rows; the ROUTER owns persistence and its two failure tiers — a fatal parse error
(anything this parser raises) is all-or-nothing (422, nothing committed), while
row-level soft failures (blank/duplicate name, unknown region/service) are
partial-accept (good rows committed, bad rows skipped-with-reason). See
`router.import_providers`.
"""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass, field

# Caps — conservative D1 defaults; tune with Orly before this ships (they are the
# BP-6 gate values). A 5 MB / 10k-row directory import is already large for the
# small-business target market.
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_ROWS = 10_000

# The spreadsheet formula triggers. Tab and carriage-return are included because
# some spreadsheets strip a leading tab/CR and then evaluate the following `=`.
_FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r")

# Canonical CSV columns (header match is case-insensitive, order-independent).
# region_codes / service_slugs are `;`-separated lists inside one cell.
_REQUIRED_COLUMNS = ("name",)
_KNOWN_COLUMNS = (
    "name",
    "description",
    "email",
    "phone",
    "website",
    "region_codes",
    "service_slugs",
)


class CsvImportError(Exception):
    """A fatal parse error (oversize, too many rows, bad encoding, no header).

    The router maps this to a 422/413 with the message as the reason; nothing is
    committed (the transaction is never opened, or is rolled back).
    """


@dataclass
class ParsedProviderRow:
    """One sanitised, structurally-valid source row. Semantic validation (unknown
    region/service, duplicate name) happens in the router against the DB."""

    row: int  # 1-based source row number (header = 1, first data row = 2)
    name: str
    description: str | None
    email: str | None
    phone: str | None
    website: str | None
    region_codes: list[str] = field(default_factory=list)
    service_slugs: list[str] = field(default_factory=list)


def sanitize_cell(value: str) -> str:
    """Neutralise formula/CSV injection while preserving the value (defense #1).

    If the first non-whitespace character is a formula trigger, prefix the whole
    cell with a single quote so a spreadsheet renders it as literal text. We do
    NOT strip the trigger (that would silently mutate the client's data); we make
    it inert. Empty/whitespace cells pass through unchanged.
    """
    stripped = value.lstrip()
    if stripped and stripped[0] in _FORMULA_TRIGGERS:
        return "'" + value
    return value


def _split_list(cell: str) -> list[str]:
    """Split a `;`-separated multi-value cell into trimmed, non-empty tokens."""
    return [tok.strip() for tok in cell.split(";") if tok.strip()]


def parse_providers_csv(raw: bytes) -> list[ParsedProviderRow]:
    """Parse + sanitise a provider CSV upload. Raises CsvImportError on fatal issues.

    Returns structurally-valid rows (name present, cells sanitised). Does NOT touch
    the DB — the router validates regions/services and inserts transactionally.
    """
    # Defense #2 — size cap BEFORE decode/parse, on the raw bytes.
    if len(raw) > MAX_UPLOAD_BYTES:
        raise CsvImportError(
            f"file exceeds max size ({len(raw)} > {MAX_UPLOAD_BYTES} bytes)"
        )

    # Defense #4 — strict UTF-8 (utf-8-sig tolerates a BOM), honest failure.
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise CsvImportError(f"file is not valid UTF-8: {exc}") from exc

    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames is None:
        raise CsvImportError("file has no header row")

    # Case-insensitive header map → canonical column name.
    header_map = {
        (h or "").strip().lower(): (h or "")
        for h in reader.fieldnames
        if (h or "").strip().lower() in _KNOWN_COLUMNS
    }
    for required in _REQUIRED_COLUMNS:
        if required not in header_map:
            raise CsvImportError(f"missing required column: '{required}'")

    def cell(rowdict: dict[str, str], col: str) -> str:
        raw_val = rowdict.get(header_map.get(col, ""), "") or ""
        return sanitize_cell(raw_val).strip()

    rows: list[ParsedProviderRow] = []
    # csv.Error can raise DURING iteration (a NUL byte → "line contains NUL", or a
    # field over csv.field_size_limit). Catch it as a fatal parse error → 422, not a
    # 500 (Orly): the file is unusable but nothing is committed (we raise before any
    # DB write). Our own body never raises csv.Error, so wrapping the loop is safe.
    try:
        for index, rowdict in enumerate(reader):
            source_row = index + 2  # header is row 1
            # Defense #3 — row cap. Checked inside the loop so we stop reading a
            # malicious huge file rather than materialising all of it first.
            if len(rows) >= MAX_ROWS:
                raise CsvImportError(f"file exceeds max rows ({MAX_ROWS})")

            name = cell(rowdict, "name")
            if not name:
                # Structurally invalid (no name). Kept as a row so the router can
                # report it skipped-with-reason under partial-accept (contract §7 Q1).
                rows.append(
                    ParsedProviderRow(
                        row=source_row, name="", description=None, email=None,
                        phone=None, website=None,
                    )
                )
                continue

            rows.append(
                ParsedProviderRow(
                    row=source_row,
                    name=name,
                    description=cell(rowdict, "description") or None,
                    email=cell(rowdict, "email") or None,
                    phone=cell(rowdict, "phone") or None,
                    website=cell(rowdict, "website") or None,
                    region_codes=_split_list(cell(rowdict, "region_codes")),
                    service_slugs=_split_list(cell(rowdict, "service_slugs")),
                )
            )
    except csv.Error as exc:
        raise CsvImportError(f"malformed CSV: {exc}") from exc

    return rows
