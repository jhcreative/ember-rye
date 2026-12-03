"""Seed the build-scope alterations from the scaffold's build record (ALT-01).

The scaffold resolves a site's build inputs — the font pair down to real family names, the
taste preset down to real token values, the mode, the primary, the frontend — and drops them
in `backend/build_record/` as three JSON files. This module turns those into `scope='build'`
rows in `alterations` at first boot, so they travel in the export like content and appear in
the ledger (ALT-04).

## Why the record lives under `backend/`

Because that is the only place the process that must carry it can see. The backend image is
built from `context: ./backend` with `COPY . .`, and nothing mounts the instance root — so
`tailor.json`, which has recorded these inputs since it was introduced, is invisible to
`core.portability.export`. That is the whole reason BACKLOG-0046 exists: the build record was
written and read by nobody, and a rebuild silently reset a client's typeface.

## Why RESOLVED VALUES, not the preset name (ALT-00 D2)

A row saying `taste: "editorial"` depends on the target still having a preset by that name and
still meaning the same thing by it, and cannot represent `--taste-file` at all. Rows carrying
`space-scale: 1.125, measure: 68ch, …` reproduce on any Tailor and cover the bespoke case for
free. Fonts are the asymmetric one: the family NAME resolves, but the vendored binary does not
travel — which is why a withdrawn face is the realistic ADR-0075 warn case and taste essentially
never is.

## Idempotent, insert-if-absent, never an overwrite

The same posture and the same reasoning as `ensure_bootstrap_user` and `ensure_seed_pillars`.
A build alteration is seeded ONCE, on the boot that first finds the table empty of it; every
later boot is a no-op. That matters more here than elsewhere: **an imported row must survive
the next reboot.** A rebuilt instance imports the SOURCE's alterations — with the source's
`authored_at` — and then boots again. If this function overwrote by key, that reboot would
replace the imported record with this instance's own scaffold values and reset `authored_at`
to now, silently destroying exactly the evidence ALT-04 exists to preserve. Insert-if-absent
is not tidiness here; it is the thing that keeps a rebuild verifiable.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import fingerprint
from models import Alteration, SiteSettings

log = logging.getLogger(__name__)

# The only colour shape `site_settings` accepts (schemas.site_settings._HEX_COLOR — the
# CSS-injection gate, since the palette is interpolated into an inline `:root{}` block).
# The scaffold's `--primary` is wider (#rgb, rgb(), oklch()); anything it accepts that this
# does not is left for the operator to set in Site settings, and logged so it is not silent.
_HEX6 = re.compile(r"^#[0-9a-fA-F]{6}$")
_HEX3 = re.compile(r"^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$")
_SITE_SETTINGS_ID = 1

# Resolved beside this package inside the image: core/ and build_record/ are both children of
# the backend root that `COPY . .` lays down.
BUILD_RECORD_DIR = Path(__file__).resolve().parent.parent / "build_record"

# One row per file, so a site that changed only its taste shows only that in the ledger.
# `fonts` and `taste` are react-only (their emitters are — ADR-0062, ADR-0064); `site` is
# written for every frontend. A missing file is NOT an error: a svelte instance legitimately
# has no taste record, and refusing to boot over it would be inventing a requirement.
_RECORDS: list[tuple[str, str, str, str]] = [
    (
        "site",
        "site-build",
        "Site build configuration",
        # NOT "and installed modules" — the module set lives in the export's own
        # `modules_installed` and is classified by the importer (ADR-0070, BACKLOG-0053). It was
        # in this payload once, inside the fingerprint, and that made a tier upgrade fail the
        # cutover check.
        "The frontend, colour mode and brand primary this site was built with.",
    ),
    (
        "fonts",
        "type-pair",
        "Typeface pair",
        "The display and body faces, resolved to families and the weight cuts actually vendored.",
    ),
    (
        "taste",
        "taste-set",
        "Taste set",
        "Spacing rhythm, type scale, motion pace, reading measure and radii.",
    ),
]


# alteration key → the record file that produced it. Derived from `_RECORDS` rather than
# written out again, so a fourth build record is covered everywhere by one edit. Public
# because `core.alteration_apply` needs it to decide whether an imported build row matches
# what this tree is actually running (BACKLOG-0050), and reaching into a private would make
# that coupling invisible from this side.
BUILD_RECORD_KEYS: dict[str, str] = {key: name for name, key, _label, _summary in _RECORDS}


def read_build_record(directory: Path | None = None) -> dict[str, Any]:
    """Load whichever build-record files exist. Absent files are omitted, not defaulted.

    Omission is meaningful and must not be papered over with `{}`: "this frontend emits no
    taste" and "this taste resolved to nothing" are different facts, and only the first is
    normal. A defaulted empty payload would fingerprint identically on every site and make
    the ledger claim they all share a taste set.
    """
    base = directory or BUILD_RECORD_DIR
    found: dict[str, Any] = {}
    for name, _key, _label, _summary in _RECORDS:
        path = base / f"{name}.json"
        if not path.is_file():
            continue
        try:
            found[name] = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            # A malformed record is skipped rather than fatal. It costs the ledger one row;
            # refusing to boot would take a client's whole site down over a cosmetic record,
            # and the missing row is visible in the ledger, which is where it should surface.
            continue
    return found


async def ensure_build_alterations(
    session: AsyncSession, directory: Path | None = None
) -> None:
    """Insert a `scope='build'` alteration per build-record file, if absent.

    Called once at startup from `main.py`'s lifespan, alongside the other `ensure_*` seeds.

    `authored_at` is stamped NOW, and only on the boot that creates the row — this instance
    IS the author of its own build configuration. On a rebuilt instance the rows arrive from
    the import carrying the SOURCE's `authored_at`, this function finds them present, and
    does nothing. That is how the original authoring date survives a rebuild, which is the
    property ALT-04's verification rests on.
    """
    record = read_build_record(directory)
    if not record:
        return

    rows = {
        row.key: row
        for row in (
            await session.execute(select(Alteration).where(Alteration.scope == "build"))
        ).scalars()
    }
    existing = set(rows)

    now = datetime.now(UTC)
    added = False
    for name, key, label, summary in _RECORDS:
        payload = record.get(name)
        if payload is None:
            continue
        if key in existing:
            # BACKLOG-0145 — present, and NOT rewritten (see the module docstring for why an
            # imported row must survive this boot). But not silent either: a row whose
            # payload disagrees with the record this tree was built from means the ledger
            # describes a build this instance is no longer running — a same-slug rescaffold
            # onto a persisted DB, or an import whose substitution (ADR-0075) has not been
            # reviewed. `build-args.mjs` reads the ROW, so a rebuild would reproduce the
            # stale one. Reported on every boot until someone resolves it; the first
            # instance this bit served IM Fell for a week while its export said EB Garamond.
            if fingerprint(payload) != fingerprint(rows[key].payload):
                log.warning(
                    "build alteration %r disagrees with this tree's build record "
                    "(BACKLOG-0145): the ledger row was authored %s by %r and is NOT "
                    "rewritten; the export would reproduce the ROW, not this build. "
                    "Rebuild the slug cold or re-import the intended record.",
                    key,
                    rows[key].authored_at.isoformat(),
                    rows[key].origin,
                )
            continue
        if key == "site-build":
            # BACKLOG-0143 — the ONE boot that first records the build is the one boot that
            # may seed the runtime palette from it. `--primary` used to land in `tailor.json`
            # and this ledger row and nowhere the React root loader reads: `site_settings`
            # kept migration 0018's default navy, and a client instance painted the wrong
            # brand colour for six days. Keyed on the row insert rather than on "is the
            # palette still the default" so that a rebuild — which imports the source's
            # `site_settings` AND its `site-build` row before this boot — never touches an
            # authored palette, and a client who deliberately chose navy keeps it.
            await _seed_brand_primary(session, payload.get("primary"))
        session.add(
            Alteration(
                key=key,
                label=label,
                scope="build",
                summary=summary,
                authored_at=now,
                # Applied by construction: the scaffold already emitted the SCSS these values
                # describe, so this instance is running them. An import is the path that can
                # produce a carried-but-unapplied row (ADR-0075), not a scaffold.
                applied_at=now,
                fingerprint=fingerprint(payload),
                payload=payload,
                origin="scaffold",
            )
        )
        added = True

    if added:
        await session.commit()


def _to_hex6(value: object) -> str | None:
    """`#rgb` → `#rrggbb`; `#rrggbb` as-is; anything else → None (not seedable here)."""
    if not isinstance(value, str):
        return None
    v = value.strip()
    if _HEX6.match(v):
        return v
    m = _HEX3.match(v)
    if m:
        return "#" + "".join(ch * 2 for ch in m.groups())
    return None


async def _seed_brand_primary(session: AsyncSession, primary: object) -> None:
    """Write `site_settings.brand_primary` from the scaffold's `--primary`, once.

    Only called on the boot that inserts `site-build` (see the caller). The singleton row is
    seeded by migration 0010; if it is somehow absent the palette is left to the router's
    materialise-on-first-access path — this seed never creates the row, it only fills one
    column of it.
    """
    hex6 = _to_hex6(primary)
    if hex6 is None:
        if primary is not None:
            log.warning(
                "brand palette not seeded: --primary %r is not #rrggbb; set it in Site settings",
                primary,
            )
        return
    row = (
        await session.execute(select(SiteSettings).where(SiteSettings.id == _SITE_SETTINGS_ID))
    ).scalar_one_or_none()
    if row is None:
        return
    row.brand_primary = hex6
