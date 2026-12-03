"""Canonical form — the shape both the exporter and the round-trip test agree on.

The round-trip proof (DEPLOY-10) is `export → scaffold fresh at N+1 → import →
deep-equal`. That comparison is only meaningful if "equal" is defined somewhere
both sides can point at, so it is defined here rather than implied by whatever
`json.dumps` happened to do.

Three normalisations, each of which would otherwise produce a spurious diff:

* **UUIDs → lowercase strings.** Postgres and Python disagree on presentation,
  not on value.
* **datetimes → UTC ISO-8601 with a `Z`.** A naive datetime and an aware one
  representing the same instant are the same content.
* **dict keys sorted, rows sorted by a stable key.** Row order out of Postgres
  is not guaranteed without an ORDER BY, and jsonb key order is not preserved at
  all — so two exports of an unchanged site must still be byte-identical.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from models.pages import Page

EXPORT_SCHEMA_VERSION = 1
"""Bumped when the export FORMAT changes — not when Tailor's schema changes.

The importer maps forward from any version it knows; an export from the future
(a version this Tailor has never heard of) is refused rather than guessed at.
"""


def canon(value: Any) -> Any:
    """Normalise one value into canonical export form. Recurses into containers."""
    if isinstance(value, uuid.UUID):
        return str(value).lower()
    if isinstance(value, datetime):
        # A naive datetime out of SQLite (the fast test path) is treated as UTC;
        # an aware one from Postgres is converted. Both land on the same string.
        aware = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return aware.astimezone(UTC).isoformat().replace("+00:00", "Z")
    if isinstance(value, dict):
        return {k: canon(value[k]) for k in sorted(value)}
    if isinstance(value, (list, tuple)):
        # List ORDER is content — blocks on a page, items in a gallery. Never sorted.
        return [canon(v) for v in value]
    return value


def canon_row(row: Any, columns: list[str]) -> dict[str, Any]:
    """Canonicalise one ORM row into a plain dict, restricted to `columns`.

    Explicit column lists rather than reflection: a column added to a model should
    be a deliberate decision about whether it is CONTENT (export it) or LOCAL STATE
    (do not). Reflection would silently start exporting `last_login_at` the day
    someone adds it, and silently carry it to a rebuilt site.
    """
    return {name: canon(getattr(row, name)) for name in columns}


def sort_rows(rows: list[dict[str, Any]], key: str = "id") -> list[dict[str, Any]]:
    """Stable ordering for a table's rows, so two exports of one site match."""
    return sorted(rows, key=lambda r: str(r.get(key, "")))


# --- coming back ------------------------------------------------------------
#
# The inverse lives here, beside its counterpart, rather than inside the importer: every
# module that owns tables needs it too (ADR-0053's module seam), and a second
# implementation is a second chance to disagree with `canon()` about what a UUID or a
# timestamp is. A disagreement here reads as a round-trip diff and points at the wrong file.


def _column_python_types(model: Any) -> dict[str, Any]:
    """Map column name → Python type, for the two types `canon()` flattened.

    `type.python_type` raises NotImplementedError on JSON/JSONB — `blocks`, `feeds`,
    `galleries`, `tax_breakdown`. Those need no conversion: they left as plain dicts and
    lists and go back as plain dicts and lists. An unanswerable type is recorded as None
    and passed through, rather than taking the import down.
    """
    from sqlalchemy import inspect  # local: canonical form is useful without an engine

    types: dict[str, Any] = {}
    column: Any
    for column in inspect(model).columns:
        try:
            types[column.key] = column.type.python_type
        except NotImplementedError:
            types[column.key] = None
    return types


def decanon_value(value: Any, py_type: Any) -> Any:
    """Undo `canon()` for one value, given the column's Python type."""
    if value is None:
        return None
    if py_type is uuid.UUID and isinstance(value, str):
        return uuid.UUID(value)
    if py_type is datetime and isinstance(value, str):
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value


def decanon_row(row: dict[str, Any], model: Any) -> dict[str, Any]:
    """Undo `canon_row()` — a canonical dict back into kwargs for `model`.

    Keys the model does not have are dropped rather than raising: an export written by an
    older Tailor may carry a column this one removed, and refusing the whole import over a
    field nobody uses would be the wrong trade. A column that MATTERS and went missing is
    caught by the round trip's deep-equal, which is where it should be caught.
    """
    types = _column_python_types(model)
    return {k: decanon_value(v, types.get(k)) for k, v in row.items() if k in types}


def decanon_page(row: dict[str, Any]) -> Page:
    """A `pages` row back into a `Page`, filling what an older export could not carry.

    BACKLOG-0259 — `first_published_at` (has this page ever been public?) travels from the
    export that added it. An older export has no such key, and nothing in it can say which
    pages were once public, so the row gets migration 0058's conservative rule: a page that
    MAY have been public counts as public. Wrong the other way, the next publish of a
    once-public placeholder post would move a live address.
    """
    page = Page(**decanon_row(row, Page))
    if "first_published_at" not in row and (
        page.status == "published" or page.published_at is not None
    ):
        page.first_published_at = page.published_at or page.created_at
    return page
