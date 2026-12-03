"""Alterations — the model's two load-bearing properties, and the fingerprint (ALT-01, ALT-04).

These are not "does the ORM work" tests. Each one pins a property that, if it broke, would
disable the feature while every other test kept passing:

  AC-ALT.1  `authored_at` has NO default — the caller always supplies it, so an import can
            supply the SOURCE's value. A `default=func.now()` added later "for convenience"
            is the single most likely way to silently break verification.
  AC-ALT.2  `applied_at` is NULLABLE — "carried but not applied" is representable. ADR-0075
            lets import warn rather than refuse BECAUSE nothing is lost, and that is only
            true if this state exists.
  AC-ALT.3  the fingerprint is insensitive to key order / whitespace / UUID case / timezone
            representation, and sensitive to content.
  AC-ALT.4  the travelling and local column lists do not overlap.

**Oracle limit, stated rather than discovered:** these run on SQLite, which does not enforce
CHECK constraints. The `scope` CHECK is therefore NOT provable here — only an instance run
proves it. See `docs/runbooks/local-gate.md`, "the oracle is weaker than the product".
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import inspect, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import (
    ALTERATION_COLUMNS,
    LOCAL_ALTERATION_COLUMNS,
    fingerprint,
    manifest_entry,
)
from models import Alteration

AUTHORED = datetime(2026, 7, 14, 9, 30, tzinfo=UTC)


def _alteration(**over: object) -> Alteration:
    payload = over.pop("payload", {"radius": "0"})
    fields: dict[str, object] = {
        "key": "squared-cards",
        "label": "Cards have square corners",
        "scope": "site",
        "summary": "Every card corner is square rather than the house 8px.",
        "authored_at": AUTHORED,
        "fingerprint": fingerprint(payload),
        "payload": payload,
        "origin": "ALT-02",
    }
    fields.update(over)
    return Alteration(**fields)


def test_ac_alt_1_authored_at_has_no_default() -> None:
    """AC-ALT.1 — the column must not fill itself in.

    Asserted against the MAPPER rather than by inserting a row and looking at the value: a
    row inserted without `authored_at` would fail on NOT NULL either way, so an insert test
    would pass just as happily with a `default=func.now()` bolted on — and that default is
    exactly the defect. The absence of the default IS the property.
    """
    col = inspect(Alteration).columns["authored_at"]
    assert col.default is None, (
        "authored_at grew a Python-side default — import cannot carry the source's value"
    )
    assert col.server_default is None, (
        "authored_at grew a server default — the same defect, one layer down"
    )
    assert col.nullable is False


@pytest.mark.asyncio
async def test_ac_alt_2_applied_at_is_nullable_and_means_carried_not_applied(
    db_session: AsyncSession,
) -> None:
    """AC-ALT.2 — an alteration can be carried without being applied (ADR-0075)."""
    db_session.add(_alteration(key="editorial-pair", scope="build", applied_at=None))
    await db_session.commit()

    row = (
        await db_session.execute(select(Alteration).where(Alteration.key == "editorial-pair"))
    ).scalar_one()

    assert row.applied_at is None, "the unapplied state did not survive a round trip"
    assert row.authored_at is not None
    # The row is intact, which is the entire justification for warning instead of refusing.
    assert row.fingerprint and row.payload


@pytest.mark.asyncio
async def test_ac_alt_2b_an_applied_alteration_records_when(db_session: AsyncSession) -> None:
    """AC-ALT.2 (other direction) — applied_at is stamped locally and is NOT authored_at.

    Both directions in one place on purpose: a bug that collapsed the two timestamps into
    one value would pass a test that only ever looked at the NULL case.
    """
    applied = AUTHORED + timedelta(days=28)
    db_session.add(_alteration(key="condensed-footer", applied_at=applied))
    await db_session.commit()

    row = (
        await db_session.execute(select(Alteration).where(Alteration.key == "condensed-footer"))
    ).scalar_one()

    assert row.applied_at is not None
    assert row.applied_at != row.authored_at, "applied_at collapsed onto authored_at"


def test_ac_alt_3_fingerprint_ignores_presentation_and_tracks_content() -> None:
    """AC-ALT.3 — insensitive to how the payload is written, sensitive to what it says."""
    ident = uuid.uuid4()
    a = {"b": 2, "a": 1, "id": ident, "at": datetime(2026, 7, 14, 9, 30, tzinfo=UTC)}
    # Same content: keys in a different order, the UUID upper-cased, the datetime naive-UTC.
    b = {
        "at": datetime(2026, 7, 14, 9, 30),
        "id": uuid.UUID(str(ident).upper()),
        "a": 1,
        "b": 2,
    }
    assert fingerprint(a) == fingerprint(b)

    # Different content moves it.
    assert fingerprint(a) != fingerprint({**a, "b": 3})
    # List ORDER is content (canon() preserves it deliberately), so it must move the digest.
    assert fingerprint({"xs": [1, 2]}) != fingerprint({"xs": [2, 1]})
    # And it is a real sha256, not a truncation or a repr.
    assert len(fingerprint(a)) == 64


def test_ac_alt_4_travelling_and_local_columns_are_disjoint_and_complete() -> None:
    """AC-ALT.4 — every column is classified exactly once.

    The overlap check is the point: a column in BOTH lists would mean an import carrying the
    source's opinion about the target's own state — which is precisely the bug `applied_at`
    exists to avoid. The completeness check catches the other direction, a column added to
    the model and classified nowhere, which would silently stop travelling.
    """
    travelling = set(ALTERATION_COLUMNS)
    local = set(LOCAL_ALTERATION_COLUMNS)
    assert not (travelling & local), f"columns classified twice: {travelling & local}"

    mapped = {c.key for c in inspect(Alteration).columns}
    assert travelling | local == mapped, (
        f"unclassified columns: {mapped - (travelling | local)}; "
        f"phantom columns: {(travelling | local) - mapped}"
    )
    assert "applied_at" not in travelling, "applied_at must never travel"


def test_manifest_entry_is_exactly_the_three_travelling_fields() -> None:
    """ALT-04 AC-6 — not applied_at (expected to differ), not label/summary (rewordable)."""
    entry = manifest_entry(_alteration(applied_at=datetime.now(UTC)))
    assert set(entry) == {"key", "authored_at", "fingerprint"}
    # Canonicalised, so two instances formatting a timestamp differently still compare equal.
    assert entry["authored_at"] == "2026-07-14T09:30:00Z"


def test_provenance_does_not_move_the_fingerprint_but_semantics_do() -> None:
    """The risk ADR-0075 names by name: verify must not cry wolf.

    Two payloads that render identically but record different PROVENANCE must fingerprint the
    same, or verify reports a mismatch on a rebuild that was perfect — and an instrument its
    reader learns to ignore is worse than no instrument (BACKLOG-0047).

    Both cases here were MEASURED, not imagined:

      `tailorSha` changes on every rebuild onto a newer Tailor, which is the normal case.
      `source`    reads "definitions/taste/compact.json" on a scaffolded site and "bespoke
                  file — taste.json" on a rebuild derived from the export, because
                  build-args.mjs replays resolved VALUES through --taste-file (ALT-00 D2).
                  A rebuild reproduced compact.json's tokens byte-for-byte and differed only
                  in this one string.
    """
    scaffolded = {
        "label": "compact",
        "source": "definitions/taste/compact.json",
        "values": {"measure": "64ch"},
    }
    rebuilt = {
        "label": "compact",
        "source": "bespoke file — taste.json",
        "values": {"measure": "64ch"},
    }
    assert fingerprint(scaffolded) == fingerprint(rebuilt), (
        "provenance moved the fingerprint — every derived rebuild now reports a false mismatch"
    )

    # `source_dir` — MEASURED on rsb-978 (2026-09-16), the first v0.9.78 rebuild: the type-pair
    # row imported from a v0.9.77 export carried no `source_dir`; this build's fonts.json
    # carried an absolute path to the client repo's fonts/ (BACKLOG-0126). Same faces, same
    # cuts, and the ledger said NOT APPLIED. Where a face was vendored from is provenance;
    # a laptop and a box must agree on the same faces.
    imported = {
        "display": {"family": "IM Fell Great Primer", "cuts": [400]},
        "body": {"family": "IBM Plex Sans", "cuts": [400, 500, 600]},
    }
    rebuilt_here = {
        "display": {
            "family": "IM Fell Great Primer",
            "cuts": [400],
            "source_dir": "/Users/x/rockstar-blends/fonts",
        },
        "body": {"family": "IBM Plex Sans", "cuts": [400, 500, 600], "source_dir": None},
    }
    assert fingerprint(imported) == fingerprint(rebuilt_here), (
        "the font's source directory moved the fingerprint — a --font-dir rebuild reads NOT APPLIED"
    )
    different_cuts = {**imported, "display": {"family": "IM Fell Great Primer", "cuts": [400, 700]}}
    assert fingerprint(imported) != fingerprint(different_cuts)

    older = {"frontend": "react", "tailorSha": "aaaaaaaaaaaa"}
    newer = {"frontend": "react", "tailorSha": "bbbbbbbbbbbb"}
    assert fingerprint(older) == fingerprint(newer), (
        "tailorSha moved the fingerprint — every rebuild onto a newer Tailor now mismatches"
    )

    # And the exclusion must be narrow: a real change still moves it, at any depth.
    assert fingerprint(scaffolded) != fingerprint({**scaffolded, "values": {"measure": "68ch"}})
    assert fingerprint({"a": [{"source": "x", "v": 1}]}) != fingerprint(
        {"a": [{"source": "y", "v": 2}]}
    )
