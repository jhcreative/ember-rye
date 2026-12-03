"""Alterations survive export → import, and the two timestamps behave differently (ALT-01).

  AC-ALTP.1  alterations ride in the export's `content` block, sorted by `key` not `id`
  AC-ALTP.2  `authored_at` arrives BYTE-EXACT — the field verification compares on
  AC-ALTP.3  `applied_at` does NOT travel and lands NULL — "carried, not applied"
             (ADR-0075). Stamping now() here would turn every import into a claimed
             success, which is the PQ-5 failure this whole posture exists to avoid.
  AC-ALTP.4  a NON-DEFAULT build record round-trips. **This is the assertion that matters.**
             A house-to-house round trip reproduces perfectly while carrying nothing, which
             is precisely how BACKLOG-0046 and BACKLOG-0039 both hid.
  AC-ALTP.5  --replace clears the target's own seeded alterations rather than merging two
             sites' build records
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import ALTERATION_COLUMNS, fingerprint
from core.portability.canonical import canon
from core.portability.export import CLI_OPERATOR, build_export
from core.portability.importer import apply_import
from models import Alteration

# Deliberately NOT the house values. The house pair is EB Garamond / IBM Plex Sans and the
# house taste leaves every token at its default, so an export built from them is
# indistinguishable from an export that carried nothing at all.
NON_DEFAULT_TASTE: dict[str, Any] = {
    "label": "editorial",
    "source": "definitions/taste/editorial.json",
    "values": {"space-scale": 1.125, "type-scale": 1.05, "measure": "68ch"},
}
NON_DEFAULT_FONTS: dict[str, Any] = {
    "pair": "editorial",
    "display": {"family": "Fraunces", "cuts": [400, 500]},
    "body": {"family": "Source Sans 3", "cuts": [400, 500, 600]},
    "substitutions": [],
}

AUTHORED = datetime(2026, 5, 11, 14, 5, tzinfo=UTC)


def _row(key: str, payload: dict[str, Any], **over: object) -> Alteration:
    fields: dict[str, object] = {
        "key": key,
        "label": key.replace("-", " ").title(),
        "scope": "build",
        "summary": "",
        "authored_at": AUTHORED,
        "applied_at": datetime.now(UTC),
        "fingerprint": fingerprint(payload),
        "payload": payload,
        "origin": "scaffold",
    }
    fields.update(over)
    return Alteration(**fields)


@pytest.mark.asyncio
async def test_ac_altp_1_alterations_ride_in_content_sorted_by_key(
    db_session: AsyncSession,
) -> None:
    """AC-ALTP.1 — present, and ordered by the identity that survives a rebuild."""
    db_session.add(_row("type-pair", NON_DEFAULT_FONTS))
    db_session.add(_row("taste-set", NON_DEFAULT_TASTE))
    await db_session.commit()

    export = await build_export(db_session, caller_role=CLI_OPERATOR)
    rows = export["content"]["alterations"]

    # Sorted by `key`, not `id`. The id is regenerated on the target, so an id sort would put
    # two exports of the same alterations in different orders and make the manifest
    # comparison meaningless.
    assert [r["key"] for r in rows] == ["taste-set", "type-pair"]
    assert set(rows[0]) == set(ALTERATION_COLUMNS)
    assert "applied_at" not in rows[0], "applied_at must not travel"


@pytest.mark.asyncio
async def test_ac_altp_2_3_4_a_non_default_build_record_round_trips(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-ALTP.2/3/4 — the round trip, on values that are NOT the house defaults.

    The non-default part is the assertion. Both BACKLOG-0039 and BACKLOG-0046 survived
    green suites because every check ran on default inputs, where "carried it correctly"
    and "carried nothing and re-derived the default" produce identical results.
    """
    db_session.add(_row("type-pair", NON_DEFAULT_FONTS))
    db_session.add(_row("taste-set", NON_DEFAULT_TASTE))
    await db_session.commit()

    export = await build_export(db_session, caller_role=CLI_OPERATOR)

    # A fresh target: everything cleared, then the export applied — the rebuild's shape.
    await apply_import(db_session, export, tmp_path, replace=True)
    await db_session.commit()

    rows = {
        r.key: r
        for r in (await db_session.execute(select(Alteration))).scalars().all()
    }
    assert set(rows) == {"type-pair", "taste-set"}

    # AC-ALTP.4 — the RESOLVED values arrived, not a preset name and not a default.
    assert rows["type-pair"].payload["display"]["family"] == "Fraunces"
    assert rows["taste-set"].payload["values"]["measure"] == "68ch"
    assert rows["taste-set"].payload["values"]["space-scale"] == 1.125

    for row in rows.values():
        # AC-ALTP.2 — byte-exact. Compared through canon(), the product's own definition of
        # "the same instant": SQLite hands back naive datetimes where Postgres returns aware
        # ones, so a bare == would fail on tzinfo while the instants match.
        assert canon(row.authored_at) == canon(AUTHORED), (
            "authored_at was re-dated by the import — verification is dead"
        )
        # AC-ALTP.3 — carried, NOT applied, and the REASON matters now (BACKLOG-0050).
        #
        # This assertion used to read "the import must never stamp applied_at". That was one
        # half of a contradiction — ALT-04 AC-4 said the receiving instance stamps on import,
        # this said it must not, and because nothing stamped at all, `verify` failed on every
        # rebuild that had carried everything.
        #
        # The import now stamps what it can CHECK. This target has no `build_record/` at all,
        # so it cannot show it is running these values, and NULL is the correct answer for a
        # reason rather than by omission. The positive direction — a matching record DOES get
        # stamped — lives in `test_alteration_apply.py`, and the two must be read together or
        # this one drifts back into asserting the bug.
        assert row.applied_at is None, (
            "stamped with no build record to justify it — that is a claimed success (ADR-0075)"
        )
        # The fingerprint survived, so verify can actually compare on it.
        assert row.fingerprint == fingerprint(row.payload)


@pytest.mark.asyncio
async def test_ac_altp_5_replace_clears_the_targets_own_alterations(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-ALTP.5 — a rebuild carries the SOURCE's build record, not a merge of two sites'.

    The target has already seeded its own build alterations at first boot. Leaving them
    would merge two sites' records, and would leave the TARGET's authored_at in place on a
    key the source also carries — so the ledger would date a rebuild wrongly on a row nobody
    touched.
    """
    source_authored = AUTHORED
    export = {
        "content": {
            "alterations": [
                {
                    "key": "taste-set",
                    "label": "Taste set",
                    "scope": "build",
                    "summary": "",
                    "authored_at": canon(source_authored),
                    "fingerprint": fingerprint(NON_DEFAULT_TASTE),
                    "payload": NON_DEFAULT_TASTE,
                    "origin": "scaffold",
                }
            ]
        },
        "modules": {},
    }

    # The target's OWN seeded row, same key, different values and a different date.
    db_session.add(
        _row(
            "taste-set",
            {"label": "house", "values": {"measure": "72ch"}},
            authored_at=datetime.now(UTC) - timedelta(days=1),
        )
    )
    await db_session.commit()

    await apply_import(db_session, export, tmp_path, replace=True)
    await db_session.commit()

    rows = (await db_session.execute(select(Alteration))).scalars().all()
    assert len(rows) == 1, "the target's own alteration survived --replace"
    assert canon(rows[0].authored_at) == canon(source_authored)
    assert rows[0].payload["values"]["measure"] == "68ch"


@pytest.mark.asyncio
async def test_ac_altp_6_absent_and_empty_alteration_blocks_are_distinguishable(
    db_session: AsyncSession, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """ALT-01 AC-5 — an export that PREDATES the block says so; an empty one does not.

    Both used to print `alterations: 0`. The AC names why that is not good enough and cites
    ADR-0070's `modules_installed`: a key that cannot distinguish "the source had none" from
    "the source wrote none" makes the decision it exists for undecidable. Only the first case
    should send a reader back to the source.

    Found by auditing which ACs in this epic were signed on a design argument rather than a
    measurement — AC-5's build-args half WAS tested, and its importer clause had never been
    implemented at all.
    """
    # No `alterations` key at all — an export written before ALT-01 existed.
    await apply_import(db_session, {"content": {}, "modules": {}}, tmp_path, replace=True)
    assert "predates ALT-01" in capsys.readouterr().err, (
        "an export with no alterations block imported silently — indistinguishable from a "
        "site that genuinely carries none"
    )

    # Present and empty — a current export from a site that carries no alterations.
    await apply_import(
        db_session, {"content": {"alterations": []}, "modules": {}}, tmp_path, replace=True
    )
    assert "predates ALT-01" not in capsys.readouterr().err, (
        "a present-but-empty block was reported as absent — the two facts collapsed again, "
        "the other way round"
    )
