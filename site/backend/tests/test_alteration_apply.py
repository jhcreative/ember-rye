"""When an imported alteration counts as APPLIED (BACKLOG-0050).

The defect this closes: `applied_at` had one writer in the whole product — the scaffold seed —
and nothing stamped it after an import, so every row on a rebuilt instance stayed NULL and

    verified = not missing and not changed and not unapplied

returned FALSE on a rebuild that had carried everything. A gate that cannot pass, on the check
`rebuild-and-cutover.md` §3a tells the operator to run first.

  AC-APPLY.1  a SITE row is applied on arrival — the payload IS the artifact the renderer
              serves, so there is no separate application step that could have failed
  AC-APPLY.2  a BUILD row is applied only when this instance's own build record FINGERPRINTS
              THE SAME. That is the check that keeps the stamp from being the unconditional
              `now()` the importer rightly warned against
  AC-APPLY.3  **a build row whose values were NOT reproduced stays NULL** — the withdrawn
              typeface, ADR-0075's realistic warn case, detectable for the first time because
              it is no longer hiding among rows that were NULL for no reason
  AC-APPLY.4  idempotent, and never re-dates a row that already carried an `applied_at`
  AC-APPLY.5  **the end-to-end property: a faithful rebuild verifies.** The three unit cases
              above can all pass while the thing the operator actually runs still fails, which
              is precisely how this shipped — `round-trip.sh` proved the data and the runbook
              proved the instrument, and nobody ran both against one tree.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alteration_apply import stamp_applied_alterations
from core.alterations import fingerprint
from models import Alteration

TASTE = {
    "label": "editorial",
    "source": "definitions/taste/editorial.json",
    "values": {"space-scale": 1.125, "measure": "68ch"},
}
FONTS = {
    "pair": "editorial",
    "display": {"family": "Fraunces", "cuts": [400]},
    "body": {"family": "Source Sans 3", "cuts": [400]},
}
SITE_LAYER = {"css": ".tlr-card { border-radius: 0; }", "js": "", "source": {}}


def _record_dir(tmp_path: Path, **files: object) -> Path:
    d = tmp_path / "build_record"
    d.mkdir(parents=True, exist_ok=True)
    for name, payload in files.items():
        (d / f"{name}.json").write_text(json.dumps(payload), encoding="utf-8")
    return d


def _imported(key: str, scope: str, payload: Mapping[str, object]) -> Alteration:
    """A row in exactly the state the importer leaves: dated by the source, unapplied."""
    return Alteration(
        key=key,
        label=key,
        scope=scope,
        summary="",
        authored_at=datetime.now(UTC) - timedelta(days=90),
        applied_at=None,
        fingerprint=fingerprint(payload),
        payload=payload,
        origin="import",
    )


async def _keys_applied(session: AsyncSession) -> set[str]:
    rows = (await session.execute(select(Alteration))).scalars().all()
    return {r.key for r in rows if r.applied_at is not None}


async def test_ac_apply_1_a_site_row_is_applied_on_arrival(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    db_session.add(_imported("site-layer", "site", SITE_LAYER))
    await db_session.commit()

    verdict = await stamp_applied_alterations(db_session, _record_dir(tmp_path))

    assert verdict["applied"] == ["site-layer"]
    assert await _keys_applied(db_session) == {"site-layer"}


async def test_ac_apply_2_a_matching_build_record_stamps(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    db_session.add(_imported("taste-set", "build", TASTE))
    db_session.add(_imported("type-pair", "build", FONTS))
    await db_session.commit()

    # What `build-args.mjs` reproduces on a faithful rebuild: the same resolved values.
    verdict = await stamp_applied_alterations(
        db_session, _record_dir(tmp_path, taste=TASTE, fonts=FONTS)
    )

    assert verdict["unapplied"] == []
    assert await _keys_applied(db_session) == {"taste-set", "type-pair"}


async def test_ac_apply_3_a_substituted_face_stays_unapplied_and_is_named(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """ADR-0075's warn case, finally distinguishable from noise.

    The taste reproduced; the typeface did not — the family is a reference to a vendored
    binary the export does not contain, so a face withdrawn from `definitions/fonts/` is the
    realistic failure and close to the only one.
    """
    db_session.add(_imported("taste-set", "build", TASTE))
    db_session.add(_imported("type-pair", "build", FONTS))
    await db_session.commit()

    substituted = {**FONTS, "display": {"family": "Georgia", "cuts": [400]}}
    verdict = await stamp_applied_alterations(
        db_session, _record_dir(tmp_path, taste=TASTE, fonts=substituted)
    )

    assert verdict["applied"] == ["taste-set"]
    assert verdict["unapplied"] == ["type-pair"], (
        "the substituted face must be NAMED, not merely left NULL — the operator is owed the "
        "list, and `verify` is about to fail on exactly this"
    )
    assert await _keys_applied(db_session) == {"taste-set"}


async def test_ac_apply_2_the_curated_pair_NAME_does_not_block_a_faithful_rebuild(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The fonts twin of the `source` exclusion, and it cost a real round trip to find.

    `build-args.mjs` replays type as `--display-font`/`--body-font`, never as `--font-pair`, so
    a rebuild's record carries `pair: null` where the source carried `"editorial"` — while every
    field that decides what renders is byte-identical. With `pair` inside the fingerprint,
    `type-pair` came back carried-not-applied on a tree drawing exactly the right faces, and
    `verify` refused a faithful rebuild.
    """
    db_session.add(_imported("type-pair", "build", FONTS))
    await db_session.commit()

    as_rebuilt = {**FONTS, "pair": None}
    assert as_rebuilt != FONTS, "the fixture did not actually vary the pair name"

    verdict = await stamp_applied_alterations(db_session, _record_dir(tmp_path, fonts=as_rebuilt))

    assert verdict["applied"] == ["type-pair"], (
        "the curated pairing NAME blocked the stamp — it is provenance, not what renders"
    )


async def test_ac_apply_2_a_bespoke_taste_files_LABEL_does_not_block_a_faithful_rebuild(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The third instance of the `source`/`pair` mistake, and the only one no run would catch.

    A PRESET round-trips its label by accident — `house`/`editorial`/`compact` carry `name`
    inside their values, so `emit-taste`'s `bespoke.name ?? basename(file)` resolves back to
    the same string. A `--taste-file` client does not: with no `name` key, the source records
    `label: "acme-taste"` (the file's basename) and the rebuild records `label: "house"` (the
    basename of the temp file `build-args.mjs` writes is `taste.json`, and the house default
    supplies `name`). Measured, both directions, with byte-identical `values`.

    That is the bespoke-per-client path ALT-00 D1 put IN SCOPE and ALT-01 AC-3 has an AC for,
    and no round trip exercises it — so this test is the only thing standing between a bespoke
    client and a `verify` that refuses their faithful rebuild.
    """
    bespoke_source = {
        "label": "acme-taste",
        "source": "bespoke file — acme-taste.json",
        "values": {"name": "house", "space-scale": 1.05, "measure": "70ch"},
    }
    db_session.add(_imported("taste-set", "build", bespoke_source))
    await db_session.commit()

    as_rebuilt = {**bespoke_source, "label": "house", "source": "bespoke file — taste.json"}
    assert as_rebuilt["values"] == bespoke_source["values"], "the fixture must vary only naming"

    verdict = await stamp_applied_alterations(db_session, _record_dir(tmp_path, taste=as_rebuilt))

    assert verdict["applied"] == ["taste-set"], (
        "the taste set's LABEL blocked the stamp — it names how the operator asked, not what "
        "renders, and a bespoke-taste client's rebuild would never verify"
    )


async def test_ac_apply_2_different_taste_VALUES_still_block_the_stamp(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The label exclusion must not have widened into blindness — the values still decide."""
    db_session.add(_imported("taste-set", "build", TASTE))
    await db_session.commit()

    wrong = {
        **TASTE,
        "label": "editorial",
        # A real tuning difference: the reading measure changed. Written out rather than
        # spread from TASTE so the thing that differs is visible in the fixture.
        "values": {"space-scale": 1.125, "measure": "50ch"},
    }
    verdict = await stamp_applied_alterations(db_session, _record_dir(tmp_path, taste=wrong))

    assert verdict["unapplied"] == ["taste-set"]


async def test_ac_apply_2_a_different_FACE_still_blocks_the_stamp(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The exclusion above must not have widened into blindness.

    Dropping `pair` from the fingerprint is only correct if the FAMILIES still decide. If this
    ever passes, the fonts row has stopped checking anything and ADR-0075's warn case is
    undetectable again.
    """
    db_session.add(_imported("type-pair", "build", FONTS))
    await db_session.commit()

    substituted = {**FONTS, "pair": None, "display": {"family": "Georgia", "cuts": [400]}}
    verdict = await stamp_applied_alterations(db_session, _record_dir(tmp_path, fonts=substituted))

    assert verdict["unapplied"] == ["type-pair"]


async def test_ac_apply_3_a_missing_build_record_proves_nothing(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """No record at all is not evidence of success. It is the absence of evidence."""
    db_session.add(_imported("taste-set", "build", TASTE))
    await db_session.commit()

    verdict = await stamp_applied_alterations(db_session, tmp_path / "nothing-here")

    assert verdict["applied"] == []
    assert await _keys_applied(db_session) == set()


async def test_ac_apply_4_idempotent_and_never_re_dates(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    already = datetime.now(UTC) - timedelta(days=7)
    row = _imported("site-layer", "site", SITE_LAYER)
    row.applied_at = already
    db_session.add(row)
    await db_session.commit()

    first = await stamp_applied_alterations(db_session, _record_dir(tmp_path))
    second = await stamp_applied_alterations(db_session, _record_dir(tmp_path))

    assert first == {"applied": [], "unapplied": []}, "an applied row was reconsidered"
    assert second == {"applied": [], "unapplied": []}
    fresh = (
        await db_session.execute(select(Alteration).where(Alteration.key == "site-layer"))
    ).scalar_one()
    assert fresh.applied_at is not None
    assert abs((fresh.applied_at.replace(tzinfo=UTC) - already).total_seconds()) < 1, (
        "applied_at was re-dated on a row that was already applied"
    )


@pytest.mark.parametrize("scope", ["page"])
async def test_ac_apply_a_scope_with_no_mechanism_is_never_claimed(
    db_session: AsyncSession, tmp_path: Path, scope: str
) -> None:
    """`page` is in the CHECK and nothing writes it — claiming it applied would invent a fact."""
    db_session.add(_imported("some-page", scope, {"html": "<p>x</p>"}))
    await db_session.commit()

    verdict = await stamp_applied_alterations(db_session, _record_dir(tmp_path))

    assert verdict["applied"] == []
    assert verdict["unapplied"] == ["some-page"]


async def test_ac_apply_5_a_faithful_rebuild_verifies(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """THE regression test for BACKLOG-0050, expressed as `verify`'s own rule.

    Every unit case above can pass while the operator's check still fails, because `verified`
    is a conjunction over a set none of them look at as a whole. That gap is not hypothetical:
    it is exactly how this shipped green. So this asserts the predicate `verify_alterations`
    computes, over the full row set, after the stamping an import performs.
    """
    for key, payload in (("taste-set", TASTE), ("type-pair", FONTS)):
        db_session.add(_imported(key, "build", payload))
    db_session.add(_imported("site-layer", "site", SITE_LAYER))
    await db_session.commit()

    await stamp_applied_alterations(db_session, _record_dir(tmp_path, taste=TASTE, fonts=FONTS))

    rows = (await db_session.execute(select(Alteration))).scalars().all()
    unapplied = sorted(r.key for r in rows if r.applied_at is None)
    assert unapplied == [], (
        f"a faithful rebuild still reports {unapplied} unapplied, so `verify` returns "
        "verified=false on a cutover that carried everything — BACKLOG-0050 has regressed"
    )
