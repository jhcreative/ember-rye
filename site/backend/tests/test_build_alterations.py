"""Build-scope alterations seeded from the scaffold's build record (ALT-01).

  AC-BLD.1  each build-record file becomes one `scope='build'` row, carrying RESOLVED
            values rather than the preset name (ALT-00 D2)
  AC-BLD.2  a missing record file is omitted, not defaulted — and no record at all is a
            clean no-op rather than an error
  AC-BLD.3  **a second boot does NOT overwrite an existing row.** This is the one that
            keeps a rebuild verifiable: a rebuilt instance imports the SOURCE's alterations
            with the SOURCE's authored_at and then boots again. An overwrite-by-key here
            would reset authored_at to now on that reboot and silently destroy the evidence
            ALT-04's verification rests on.
  AC-BLD.4  a malformed record costs one ledger row, not the instance's boot
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import fingerprint
from core.build_alterations import ensure_build_alterations, read_build_record
from core.portability.canonical import canon
from models import Alteration, SiteSettings

TASTE = {
    "label": "editorial",
    "source": "definitions/taste/editorial.json",
    "values": {"space-scale": 1.125, "measure": "68ch", "radius-sm": "2px"},
}
FONTS = {
    "pair": "editorial",
    "display": {"family": "Fraunces", "cuts": [400, 500]},
    "body": {"family": "Source Sans 3", "cuts": [400, 500, 600]},
    "substitutions": [],
}
SITE = {"frontend": "react", "mode": "light", "primary": "#3D2A6E", "modules": ["email"]}


def _record_dir(tmp_path: Path, **files: object) -> Path:
    d = tmp_path / "build_record"
    d.mkdir()
    for name, body in files.items():
        (d / f"{name}.json").write_text(json.dumps(body), encoding="utf-8")
    return d


@pytest.mark.asyncio
async def test_ac_bld_1_each_record_becomes_a_build_row_with_resolved_values(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-BLD.1 — three files, three rows, and the payloads carry VALUES not names."""
    d = _record_dir(tmp_path, site=SITE, fonts=FONTS, taste=TASTE)
    await ensure_build_alterations(db_session, d)

    rows = {
        r.key: r
        for r in (
            await db_session.execute(select(Alteration).where(Alteration.scope == "build"))
        )
        .scalars()
        .all()
    }
    assert set(rows) == {"site-build", "type-pair", "taste-set"}

    # D2: resolved values. A row carrying only "editorial" would depend on the target still
    # having a preset by that name and could not represent --taste-file at all.
    taste = rows["taste-set"].payload
    assert taste["values"]["measure"] == "68ch"
    assert rows["type-pair"].payload["display"]["family"] == "Fraunces"

    for row in rows.values():
        assert row.fingerprint == fingerprint(row.payload)
        # A scaffolded instance is running what it emitted, so these are applied by
        # construction. Only an IMPORT can produce a carried-but-unapplied row (ADR-0075).
        assert row.applied_at is not None
        assert row.origin == "scaffold"


@pytest.mark.asyncio
async def test_ac_bld_2_missing_records_are_omitted_and_no_record_is_a_no_op(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-BLD.2 — a svelte instance emits no fonts/taste, and that is normal, not broken."""
    d = _record_dir(tmp_path, site=SITE)
    await ensure_build_alterations(db_session, d)

    keys = set(
        (await db_session.execute(select(Alteration.key))).scalars().all()
    )
    assert keys == {"site-build"}, "an absent record was defaulted into a row"

    # And an entirely absent directory does nothing at all, rather than raising.
    await ensure_build_alterations(db_session, tmp_path / "nope")
    assert read_build_record(tmp_path / "nope") == {}


@pytest.mark.asyncio
async def test_ac_bld_3_a_second_boot_does_not_overwrite_an_imported_row(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-BLD.3 — the property that keeps a rebuild verifiable.

    Simulates the real sequence: a rebuilt instance imports the SOURCE's alteration (with the
    source's authored_at), then boots. If this function overwrote by key, the reboot would
    replace the imported record with this instance's scaffold values and reset authored_at to
    now — destroying exactly the field ALT-04 compares on, while every "the row is present"
    test kept passing.
    """
    imported_at = datetime.now(UTC) - timedelta(days=90)
    db_session.add(
        Alteration(
            key="taste-set",
            label="Taste set",
            scope="build",
            summary="Imported from the source instance.",
            authored_at=imported_at,
            applied_at=datetime.now(UTC),
            fingerprint=fingerprint({"values": {"measure": "72ch"}}),
            payload={"values": {"measure": "72ch"}},
            origin="import",
        )
    )
    await db_session.commit()

    # Now boot, with a build record that says something DIFFERENT.
    d = _record_dir(tmp_path, taste=TASTE)
    await ensure_build_alterations(db_session, d)

    row = (
        await db_session.execute(select(Alteration).where(Alteration.key == "taste-set"))
    ).scalar_one()

    # Compared through `canon()`, the product's own definition of "the same instant", rather
    # than by raw equality: SQLite (the fast test path) hands back a NAIVE datetime where
    # Postgres returns an aware one, so a bare `==` fails on tzinfo while the instants match.
    # Using the comparison the verify step actually performs is also the more honest test.
    assert canon(row.authored_at) == canon(imported_at), (
        "the reboot reset authored_at — verification is dead"
    )
    assert row.payload["values"]["measure"] == "72ch", "the reboot overwrote the imported payload"
    assert row.origin == "import"


@pytest.mark.asyncio
async def test_ac_bld_4_a_malformed_record_costs_one_row_not_the_boot(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-BLD.4 — a cosmetic record must not be able to stop a client's site from starting."""
    d = _record_dir(tmp_path, site=SITE)
    (d / "taste.json").write_text("{ this is not json", encoding="utf-8")

    await ensure_build_alterations(db_session, d)

    keys = set((await db_session.execute(select(Alteration.key))).scalars().all())
    assert keys == {"site-build"}, "a malformed record either killed the boot or was invented"


# ── BACKLOG-0143 — the scaffold's --primary reaches the runtime palette ──────────────────
#
#   AC-0143.1  the boot that inserts `site-build` seeds `site_settings.brand_primary` from
#              the record's `primary` — the React root loader reads the palette from there
#   AC-0143.2  a later boot (the `site-build` row present) never touches the palette, so an
#              imported or hand-edited palette survives a restart
#   AC-0143.3  `#rgb` is normalised to `#rrggbb` (the only shape the settings gate accepts)
#   AC-0143.4  a `--primary` the gate cannot accept (oklch/rgb) leaves the default in place


async def _site_settings_row(db_session: AsyncSession) -> SiteSettings:
    row = SiteSettings(id=1, brand_primary="#1E2A38")
    db_session.add(row)
    await db_session.commit()
    return row


@pytest.mark.asyncio
async def test_ac_0143_1_first_boot_seeds_brand_primary(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    row = await _site_settings_row(db_session)
    d = _record_dir(tmp_path, site={**SITE, "primary": "#291c3b"})
    await ensure_build_alterations(db_session, d)
    await db_session.refresh(row)
    assert row.brand_primary == "#291c3b"


@pytest.mark.asyncio
async def test_ac_0143_2_second_boot_leaves_an_authored_palette_alone(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    row = await _site_settings_row(db_session)
    d = _record_dir(tmp_path, site={**SITE, "primary": "#291c3b"})
    await ensure_build_alterations(db_session, d)
    row.brand_primary = "#AA0000"  # the client chose in Site settings
    await db_session.commit()
    await ensure_build_alterations(db_session, d)
    await db_session.refresh(row)
    assert row.brand_primary == "#AA0000"


@pytest.mark.asyncio
async def test_ac_0143_3_short_hex_is_normalised(db_session: AsyncSession, tmp_path: Path) -> None:
    row = await _site_settings_row(db_session)
    d = _record_dir(tmp_path, site={**SITE, "primary": "#2a3"})
    await ensure_build_alterations(db_session, d)
    await db_session.refresh(row)
    assert row.brand_primary == "#22aa33"


@pytest.mark.asyncio
async def test_ac_0143_4_unseedable_shape_keeps_the_default(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    row = await _site_settings_row(db_session)
    d = _record_dir(tmp_path, site={**SITE, "primary": "oklch(40% 0.1 300)"})
    await ensure_build_alterations(db_session, d)
    await db_session.refresh(row)
    assert row.brand_primary == "#1E2A38"
    # the ledger row still lands — the palette is a side effect, not a gate
    keys = (await db_session.execute(select(Alteration.key))).scalars().all()
    assert "site-build" in keys


# ── BACKLOG-0145 — a ledger row that disagrees with the tree is REPORTED, never rewritten ──


@pytest.mark.asyncio
async def test_ac_0145_stale_row_is_kept_and_reported(
    db_session: AsyncSession, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    first = _record_dir(tmp_path / "a", fonts=FONTS)
    await ensure_build_alterations(db_session, first)

    rescaffolded = _record_dir(
        tmp_path / "b",
        fonts={**FONTS, "display": {"family": "IM Fell Great Primer", "cuts": [400]}},
    )
    with caplog.at_level("WARNING", logger="core.build_alterations"):
        await ensure_build_alterations(db_session, rescaffolded)

    row = (
        await db_session.execute(select(Alteration).where(Alteration.key == "type-pair"))
    ).scalar_one()
    assert row.payload["display"]["family"] == "Fraunces", "the row was rewritten"
    assert any("BACKLOG-0145" in r.message and "type-pair" in r.message for r in caplog.records)


@pytest.mark.asyncio
async def test_ac_0145_a_matching_row_is_quiet(
    db_session: AsyncSession, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    d = _record_dir(tmp_path, fonts=FONTS)
    await ensure_build_alterations(db_session, d)
    with caplog.at_level("WARNING", logger="core.build_alterations"):
        await ensure_build_alterations(db_session, d)
    assert not [r for r in caplog.records if "BACKLOG-0145" in r.message]
