"""The Feeds and Galleries registries' `created_at` (BACKLOG-0301, ADR-0105 canon rule 5).

WHAT. `site_settings.feeds` and `site_settings.galleries` are jsonb arrays, one dict per row. Each
row now carries `created_at`, an ISO-8601 instant, so the Workbench can list the registry newest
first (John, 2026-10-01: "I think we should add the date").

WHO WRITES IT: THE SERVER, AND ONLY ONCE PER ROW. `stamp_created_at` runs on every
`PUT /api/site-settings` that carries the array. It throws away whatever `created_at` the client
sent, then gives each row the date the server already holds for it, or the save's own instant if
it holds none. A client therefore cannot backdate a row, push one to the top, or erase a date: the
only dates that exist are ones this function issued.

ROW IDENTITY IS THE ROW'S `name`. It is required, slug-shaped, unique within the registry (the
`_no_duplicate_*_names` validators in `schemas/site_settings.py`), and it is the key every page
places the row by (`{{gallery.NAME}}`, `{{#feed.NAME}}`, an Image block's `gallery_name`). There is
no other stable key: the rows carry no id, and array position moves when a row is removed. The one
consequence: renaming a row is, to the registry, a new row, so it is stamped anew and reads as the
newest. Pages placing the OLD name stop finding it at the same moment, which is the same identity
change seen from the other side.

ROWS FROM BEFORE THIS (no `created_at`) ARE NOT BACKFILLED BY A MIGRATION. Deploy runs migrate,
then imports the export it took, so a backfill migration's dates are overwritten by the import's
undated rows (BACKLOG-0291). An undated row is stamped instead by the next save of its registry,
which sends every row; until then the Workbench reads it after every dated row, in reverse array
order, which is the order the rows were added. After that one save the old rows share one instant,
and the Workbench's tiebreak (reverse array order) keeps them in the same relative order.

THE STORED VALUE IS KEPT BYTE-FOR-BYTE. A known row gets back the exact string stored, not a
re-serialised datetime, so no save can drift it (an imported "+00:00" stays "+00:00").

ARRAY ORDER IS UNTOUCHED. The array's order belongs to its other readers (the public render, feed
resolution, the page editor); the Workbench orders its own copy (`lib/registry-order.ts`).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field, TypeAdapter

_INSTANT: TypeAdapter[datetime] = TypeAdapter(datetime)


class RegistryRow(BaseModel):
    """The `created_at` both registry row schemas inherit (`_FeedBindingBase`, `GalleryBinding`).

    Optional so an undated legacy row still validates (the row schemas are `extra="forbid"`, so
    without the field every stored row `validate_feed_binding` re-reads would 422), and dropped
    from a dump when absent so an undated row does not acquire a `"created_at": null` key each
    time another writer (`core/reviews.py`, a page save) round-trips it. The same schemas serve
    the legacy per-page bindings, whose writers drop the field: a page has no registry to date.
    """

    created_at: datetime | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "When the server first saw this row (BACKLOG-0301). Server-stamped on the site "
            "registry (`PUT /api/site-settings`) and kept on every later save: a value sent by "
            "a client is ignored. Absent on a row that predates it until the registry's next save."
        ),
    )


def stamp_created_at(
    incoming: list[dict[str, Any]],
    stored: list[Any] | None,
    *,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """The incoming rows, each with its server-issued `created_at` (see the module docstring).

    `incoming` is the validated PUT body dumped to jsonb dicts; `stored` is the column as it was
    before this save. Returns new dicts in the incoming order; neither argument is mutated.
    """
    known: dict[str, str] = {}
    for row in stored or []:
        if isinstance(row, dict) and isinstance(row.get("name"), str) and row.get("created_at"):
            known[row["name"]] = row["created_at"]
    stamp = _INSTANT.dump_python(now or datetime.now(UTC), mode="json")
    out: list[dict[str, Any]] = []
    for row in incoming:
        stamped = {k: v for k, v in row.items() if k != "created_at"}
        stamped["created_at"] = known.get(row.get("name", ""), stamp)
        out.append(stamped)
    return out
