"""Seed the site-scope alteration from the scaffold's record (ALT-02 AC-1).

The scaffold compiles `--site-css` / `--site-js` and drops the resolved buffers in
`backend/alteration_record/site-layer.json`. This module turns that into the single
`scope='site'` row in `alterations` at first boot, so a site layer travels in the export like
content, appears in the ledger, and is compared by verify (ALT-04).

This is `core/build_alterations.py`'s shape, deliberately — same seam, same posture, same
reasons — and it is a separate module rather than a fourth entry in `_RECORDS` because the two
answer different questions. A build alteration describes *how this instance was generated*; a
site alteration is *authored content that happens to be CSS*. They differ on scope, on how many
rows there may be, and on what "applied" means (see below), and folding them together would put
three conditionals inside a loop that currently has none.

## Why the record lives under `backend/`

Because that is the only place the process that must carry it can see. The backend image is
built from `context: ./backend` with `COPY . .`, and nothing mounts the instance root — so
`tailor.json`, which also records the authored paths, is invisible to
`core.portability.export`. That is BACKLOG-0046 in one sentence.

## Exactly one row, and the uniqueness is the schema's

`key` is UNIQUE and this module writes one key. `routers/alterations.py:site_layer` reads with
`.limit(1)` on the same assumption. If a second site layer is ever wanted it is a story — with
an answer for what order they cascade in — and not a `.limit(1)` somebody quietly removes.

## Idempotent, insert-if-absent, never an overwrite

The same rule as every other `ensure_*`, and it matters most here for the reason
`build_alterations` states: **an imported row must survive the next reboot.** A rebuilt
instance imports the SOURCE's alteration — carrying the source's `authored_at` — and then boots
again. An overwrite keyed on this file would replace it with this instance's own scaffold
values and reset `authored_at` to now, destroying the evidence ALT-04 exists to preserve.

## `applied_at` on a SCAFFOLD is stamped; on an IMPORT it is not this module's business

A scaffolded instance is running what it emitted, so the row is applied by construction.
An imported row arrives with `applied_at` NULL and this function correctly no-ops on it —
which today leaves it NULL forever and makes `verify` fail on a perfect rebuild. That defect is
**BACKLOG-0050**; it predates this module, spans build scope too, and is fixed by a post-import
stamping path rather than by weakening insert-if-absent here.
"""

from __future__ import annotations

import asyncio
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import fingerprint
from models import Alteration

# Resolved beside this package inside the image, exactly as `build_record/` is: core/ and
# alteration_record/ are both children of the backend root that `COPY . .` lays down.
SITE_RECORD_PATH = (
    Path(__file__).resolve().parent.parent / "alteration_record" / "site-layer.json"
)

SITE_KEY = "site-layer"
SITE_LABEL = "Site layer"
SITE_SUMMARY = (
    "Authored CSS and JS applied to every public page. Never to /login or /workbench "
    "(ADR-0076)."
)


def read_site_record(path: Path | None = None) -> dict[str, Any] | None:
    """Load the site-layer record, or None when there is none.

    **None and `{"css": "", "js": ""}` are different facts and only the first is normal.**
    Most sites carry no site layer; defaulting an absent file to empty buffers would put a row
    in every ledger claiming the site was altered when it was not, and every such row would
    fingerprint identically. `read_build_record` draws the same distinction for a missing
    `taste.json`, for the same reason.
    """
    target = path or SITE_RECORD_PATH
    if not target.is_file():
        return None
    try:
        loaded = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        # Skipped rather than fatal, matching `read_build_record`: refusing to boot would take
        # a client's whole site down over a styling record, and the absence is visible in the
        # ledger, which is where it should surface.
        return None
    return loaded if isinstance(loaded, dict) else None


async def ensure_site_alteration(
    session: AsyncSession, path: Path | None = None
) -> None:
    """Insert the `scope='site'` alteration if the record exists and no row does yet.

    Called at startup from `main.py`'s lifespan, after `ensure_build_alterations`.
    """
    record = read_site_record(path)
    if record is None:
        return

    css = str(record.get("css") or "")
    js = str(record.get("js") or "")
    if not css and not js:
        # A record whose buffers are both empty is a scaffold that was handed empty files.
        # Nothing to apply, so nothing to record — the ledger stays honest about what this
        # site actually carries.
        return

    existing = (
        await session.execute(select(Alteration.id).where(Alteration.scope == "site"))
    ).first()
    if existing is not None:
        return

    now = datetime.now(UTC)
    session.add(
        Alteration(
            key=SITE_KEY,
            label=SITE_LABEL,
            scope="site",
            summary=SITE_SUMMARY,
            authored_at=now,
            # Applied by construction on a scaffold — see the module docstring.
            applied_at=now,
            fingerprint=fingerprint(record),
            payload=record,
            origin="scaffold",
        )
    )
    await session.commit()


async def apply_site_alteration(
    session: AsyncSession, record: dict[str, Any], origin: str = "operator"
) -> str:
    """Write a site layer to a LIVE instance (ALT-02 AC-2). Returns what happened.

    The scaffold flag is the front door for a site that does not exist yet. This is the front
    door for one that does — and it is not a convenience. ALT-00 D5's design condition is that
    **the sanctioned path has to be cheaper than the unsanctioned one at the moment of writing
    it**, not merely more correct. A scaffold-only mechanism prices every later tweak to a live
    client site at a full re-scaffold, and under deadline somebody edits `app.scss` inside
    `~/jhc/sites/<slug>` instead — which the next rebuild eats. That is the failure ALT-00
    exists to prevent, reintroduced at the input.

    Three outcomes, and the middle one is the reason this is not a blind UPDATE:

      created         no site layer here before
      updated         different content — a NEW authorship, so `authored_at` moves
      source-updated  same rendered bytes, different AUTHORED source (BACKLOG-0140) — the
                      payload's `source` is written, no timestamp moves
      unchanged       byte-identical payload — **nothing is written at all**

    `unchanged` matters because `authored_at` is half of what `verify` compares. Re-running
    this after an edit that changed nothing would move the timestamp, and every other instance
    built from this one would then report `changed` against a site that had not changed. An
    instrument whose readings move when nothing moved is noise.
    """
    row = (
        await session.execute(select(Alteration).where(Alteration.scope == "site").limit(1))
    ).scalar_one_or_none()

    if row is not None:
        record = _keep_omitted_halves(record, row.payload or {})
    digest = fingerprint(record)
    now = datetime.now(UTC)

    if row is None:
        session.add(
            Alteration(
                key=SITE_KEY,
                label=SITE_LABEL,
                scope="site",
                summary=SITE_SUMMARY,
                authored_at=now,
                applied_at=now,
                fingerprint=digest,
                payload=record,
                origin=origin,
            )
        )
        await session.commit()
        return "created"

    if row.fingerprint == digest:
        # BACKLOG-0140 — same RENDER, but the authored SOURCE may have moved: a comment
        # trimmed, a variable renamed, a restructure that compiles to the same bytes. The
        # fingerprint answers "did what renders change?" (ADR-0089) and that is the right
        # test for moving `authored_at`; it was the wrong test for whether the payload is
        # written at all, because the payload is the only place the authored text lives —
        # `core.materialize_alteration_source` writes it back to disk on a rebuild. John's
        # comment tidy on jhc-967 (2026-09-11) was reported `unchanged … Live now` and the row
        # kept the 841-line draft. So: the source is synced (incoming keys replace, absent
        # keys are kept), no timestamp moves, and the outcome SAYS which of the two happened.
        if _sync_source(row, record):
            await session.commit()
            return "source-updated"
        return "unchanged"

    row.payload = record
    row.fingerprint = digest
    # A new authorship, not a re-application of the old one. `applied_at` moves with it because
    # this instance is serving the new bytes from the moment the row lands.
    row.authored_at = now
    row.applied_at = now
    row.origin = origin
    await session.commit()
    return "updated"


def _keep_omitted_halves(record: dict[str, Any], existing: dict[str, Any]) -> dict[str, Any]:
    """A record that OMITS `css` or `js` keeps that half from the row it is replacing.

    The layer is one row with two buffers, and `apply-alteration.sh --css` is a sanctioned,
    documented call on its own. It used to send `"js": ""` for the half it was not given, so
    a CSS-only apply on a site that carried a JS layer silently erased the JS — the fades on
    rockstarblends' trust strip lost their state script twice in one evening (2026-09-22)
    before anyone looked at the row. Omitted means "leave it"; an explicit `""` still clears,
    so a site can drop a layer on purpose. `source.*_text` follows the same rule, so the
    export can still materialize the half that was not re-sent.
    """
    merged = dict(record)
    src_in = merged.get("source")
    src = dict(src_in) if isinstance(src_in, dict) else {}
    old_src = existing.get("source")
    old_src = old_src if isinstance(old_src, dict) else {}
    for half in ("css", "js"):
        if half not in merged:
            merged[half] = str(existing.get(half) or "")
            for key in (half, f"{half}_text"):
                if key not in src and key in old_src:
                    src[key] = old_src[key]
    if src:
        merged["source"] = src
    return merged


def _sync_source(row: Alteration, record: dict[str, Any]) -> bool:
    """Bring `row.payload.source` up to `record.source`; True when anything changed.

    Incoming keys REPLACE (a trimmed comment lands; a renamed file is recorded); keys the
    record does not carry are KEPT (a basename-only record must not erase the text the row
    already holds — the export could no longer materialize it). Reassigns `row.payload` as
    a NEW dict — the ORM does not see an in-place mutation of a JSON column.
    """
    incoming = record.get("source")
    if not isinstance(incoming, dict):
        return False
    payload = dict(row.payload or {})
    source = dict(payload.get("source") or {})
    changed = False
    for key, value in incoming.items():
        if source.get(key) != value:
            source[key] = value
            changed = True
    if not changed:
        return False
    payload["source"] = source
    row.payload = payload
    return True


async def _main(argv: list[str] | None = None) -> int:  # pragma: no cover — CLI wrapper
    """`python -m core.site_alteration --record <path>` — apply a compiled layer.

    Takes a RECORD, never a stylesheet: the compile happens outside (in the frontend image,
    which is where dart-sass lives), so this module never grows a second opinion about how a
    site layer is built. Same division as `build_record/` — whoever resolved a value owns it.
    """
    import argparse

    from core.db import async_session_factory

    parser = argparse.ArgumentParser(
        prog="python -m core.site_alteration",
        description="Apply a compiled site-scope alteration to this instance (ALT-02 AC-2).",
    )
    parser.add_argument("--record", required=True, type=Path, help="site-layer.json to apply")
    parser.add_argument("--origin", default="operator", help="who is applying it")
    args = parser.parse_args(argv)

    record = read_site_record(args.record)
    if record is None:
        print(f"error: {args.record} is missing or not readable JSON", file=sys.stderr)
        return 2
    css = str(record.get("css") or "")
    js = str(record.get("js") or "")
    if not css and not js:
        print("error: both buffers are empty — nothing to apply", file=sys.stderr)
        return 2

    async with async_session_factory() as session:
        outcome = await apply_site_alteration(session, record, origin=args.origin)

    print(f"site layer {outcome}: css {len(css)}B, js {len(js)}B")
    if outcome == "unchanged":
        print("  (byte-identical to what this site already carries — authored_at left alone)")
    elif outcome == "source-updated":
        print(
            "  (the AUTHORED source was updated — comments, names, structure; what renders is "
            "byte-identical, so authored_at is left alone and nothing needs verifying)"
        )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(asyncio.run(_main()))
