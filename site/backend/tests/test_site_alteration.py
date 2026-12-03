"""The site-scope alteration seeded from the scaffold's record (ALT-02 AC-1).

  AC-SITE.1  the record becomes ONE `scope='site'` row carrying the resolved buffers,
             `applied_at` stamped (a scaffolded instance is running what it emitted)
  AC-SITE.2  no record, an unreadable record, or empty buffers seed NOTHING — absent and
             empty are different facts, and a false row would put every brochure install in
             the ledger as altered
  AC-SITE.3  **a second boot does not overwrite an existing row.** The one that keeps a
             rebuild verifiable: the rebuilt instance imports the SOURCE's row with the
             SOURCE's `authored_at`, then boots again. An overwrite here would replace it
             with this instance's own file and reset `authored_at` to now — destroying
             exactly the evidence ALT-04 verifies against. Asserted against an imported row
             whose payload DIFFERS from the record on disk, because a same-payload fixture
             would pass whether or not the overwrite happened.
  AC-SITE.4  the fingerprint ignores `source` — two sites with identical CSS authored from
             differently-named files must compare equal (PROVENANCE_KEYS, the `tailorSha`
             lesson one slice on)

NOTE (BACKLOG-0050): `applied_at` is stamped here on the SCAFFOLD path only. Nothing stamps it
after an import, product-wide, which makes `verify` fail on a faithful rebuild. That is not
this module's defect to fix and these tests deliberately do not assert the broken behaviour as
though it were correct — see the backlog entry.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import fingerprint
from core.portability.canonical import canon
from core.site_alteration import (
    SITE_KEY,
    apply_site_alteration,
    ensure_site_alteration,
    read_site_record,
)
from models import Alteration

SOURCE: dict[str, str] = {"css": "bloom-overrides.scss", "js": "bloom.js"}
RECORD = {
    "css": ".tlr-card { border-radius: 0; }\n",
    "js": 'document.documentElement.dataset.altered = "1";\n',
    "source": SOURCE,
}


def _record_at(tmp_path: Path, payload: object | str) -> Path:
    path = tmp_path / "alteration_record" / "site-layer.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        payload if isinstance(payload, str) else json.dumps(payload),
        encoding="utf-8",
    )
    return path


async def _rows(session: AsyncSession) -> list[Alteration]:
    return list(
        (
            await session.execute(select(Alteration).where(Alteration.scope == "site"))
        ).scalars()
    )


async def test_ac_site_1_the_record_becomes_one_applied_row(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    await ensure_site_alteration(db_session, _record_at(tmp_path, RECORD))

    rows = await _rows(db_session)
    assert len(rows) == 1, "expected exactly one site-scope row"
    row = rows[0]
    assert row.key == SITE_KEY
    assert row.payload["css"] == RECORD["css"], "the resolved CSS did not reach the payload"
    assert row.payload["js"] == RECORD["js"]
    assert row.origin == "scaffold"
    assert row.authored_at is not None
    assert row.applied_at is not None, (
        "a scaffolded instance is running what it emitted — an unstamped row here would make "
        "verify report the site's own layer as carried-but-not-applied"
    )


@pytest.mark.parametrize(
    ("name", "payload"),
    [
        ("empty buffers", {"css": "", "js": "", "source": {}}),
        ("css key absent", {"source": {}}),
        ("malformed json", "{not json"),
        ("not an object", "[1, 2, 3]"),
    ],
)
async def test_ac_site_2_nothing_worth_recording_seeds_nothing(
    db_session: AsyncSession, tmp_path: Path, name: str, payload: object | str
) -> None:
    await ensure_site_alteration(db_session, _record_at(tmp_path, payload))
    assert await _rows(db_session) == [], (
        f"{name} produced a ledger row; a site that carries no layer must not appear altered"
    )


async def test_ac_site_2_no_record_file_is_a_clean_no_op(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    missing = tmp_path / "alteration_record" / "site-layer.json"
    assert read_site_record(missing) is None
    await ensure_site_alteration(db_session, missing)
    assert await _rows(db_session) == []


async def test_ac_site_3_a_reboot_does_not_overwrite_an_imported_row(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The property a rebuild's verification rests on.

    The imported row's payload deliberately DIFFERS from the record on disk. With a matching
    payload this test would pass under an overwrite implementation too — it would be
    asserting that two identical things are identical, which is the self-asserting-fixture
    shape BACKLOG-0045 found three of in one file.
    """
    imported_authored = datetime.now(UTC) - timedelta(days=90)
    imported_payload = {"css": ".from-the-source {}\n", "js": "", "source": {}}
    db_session.add(
        Alteration(
            key=SITE_KEY,
            label="Site layer",
            scope="site",
            summary="",
            authored_at=imported_authored,
            applied_at=None,  # how an import leaves it — see the module note
            fingerprint=fingerprint(imported_payload),
            payload=imported_payload,
            origin="import",
        )
    )
    await db_session.commit()

    await ensure_site_alteration(db_session, _record_at(tmp_path, RECORD))

    rows = await _rows(db_session)
    assert len(rows) == 1, "the reboot added a second site row"
    row = rows[0]
    # Through `canon()`, the product's own definition of "the same instant" and the comparison
    # `verify` actually performs — SQLite hands back a NAIVE datetime where Postgres returns an
    # aware one, so a bare `==` fails on tzinfo while the instants match (AC-BLD.3's precedent).
    assert canon(row.authored_at) == canon(imported_authored), (
        "the reboot re-dated the imported alteration — a rebuild is no longer verifiable"
    )
    assert row.payload == imported_payload, "the reboot overwrote the imported payload"
    assert row.origin == "import"


class TestApplyToALiveInstance:
    """ALT-02 AC-2 — `scripts/apply-alteration.sh`'s backend half.

    The scaffold flag serves a site that does not exist yet; this serves one that does. It is
    the D5 ergonomics condition made real: without it, every later tweak to a live client site
    costs a re-scaffold, and the cheap unsanctioned path (editing app.scss in the instance
    tree) wins under deadline — after which the rebuild eats the work.
    """

    async def test_ac_2_1_creates_when_there_is_no_layer(
        self, db_session: AsyncSession
    ) -> None:
        outcome = await apply_site_alteration(db_session, RECORD)
        assert outcome == "created"
        (row,) = await _rows(db_session)
        assert row.payload == RECORD
        assert row.applied_at is not None, "a live apply is serving immediately"

    async def test_ac_2_1_new_content_is_a_NEW_authorship(
        self, db_session: AsyncSession
    ) -> None:
        await apply_site_alteration(db_session, RECORD)
        (before,) = await _rows(db_session)
        first_authored = canon(before.authored_at)

        changed = {**RECORD, "css": ".tlr-card { border-radius: 9px; }\n"}
        outcome = await apply_site_alteration(db_session, changed)

        assert outcome == "updated"
        (after,) = await _rows(db_session)
        assert after.payload["css"] == changed["css"]
        assert after.fingerprint == fingerprint(changed)
        assert canon(after.authored_at) != first_authored, (
            "an edit that changed the site did not change authored_at — the ledger would "
            "claim the new layer was authored when the old one was"
        )

    async def test_ac_2_1_an_omitted_half_is_KEPT_an_empty_one_clears(
        self, db_session: AsyncSession
    ) -> None:
        """`apply-alteration.sh --css` alone must not erase a JS layer (2026-09-22)."""
        await apply_site_alteration(db_session, RECORD)

        css_only = {"css": ".tlr-card { border-radius: 9px; }\n", "source": {"css": "site.scss"}}
        assert await apply_site_alteration(db_session, css_only) == "updated"
        (row,) = await _rows(db_session)
        assert row.payload["css"] == css_only["css"]
        assert row.payload["js"] == RECORD["js"], "a CSS-only apply erased the JS layer"
        assert row.payload["source"]["js"] == SOURCE["js"], (
            "the kept half lost its provenance — the export could not materialize it"
        )
        assert row.payload["source"]["css"] == "site.scss"

        # The same call with the half sent EMPTY is a deliberate clear.
        assert await apply_site_alteration(db_session, {**css_only, "js": ""}) == "updated"
        (row,) = await _rows(db_session)
        assert row.payload["js"] == ""

        # Re-sending only the CSS the row already has is still `unchanged`.
        assert (await apply_site_alteration(db_session, {"css": css_only["css"]})).startswith(
            "unchanged"
        )

    async def test_ac_2_2_identical_content_writes_NOTHING(
        self, db_session: AsyncSession
    ) -> None:
        """The one that protects the instrument.

        `authored_at` is half of what `verify` compares. If a re-run moved it, every instance
        rebuilt from this one would report `changed` against a site that had not changed —
        an instrument whose readings move when nothing moved.
        """
        await apply_site_alteration(db_session, RECORD)
        (before,) = await _rows(db_session)
        first_authored = canon(before.authored_at)

        outcome = await apply_site_alteration(db_session, dict(RECORD))

        assert outcome == "unchanged"
        (after,) = await _rows(db_session)
        assert canon(after.authored_at) == first_authored

    async def test_ac_2_2_a_renamed_source_file_moves_no_timestamp(
        self, db_session: AsyncSession
    ) -> None:
        """Provenance is not content. Same CSS from `bloom.scss` and `site.scss` is one layer —
        the fingerprint agrees and `authored_at` stays; the new name is recorded (BACKLOG-0140:
        the source block is written, the render is not), and the export names the file the
        operator now has."""
        await apply_site_alteration(db_session, RECORD)
        (before,) = await _rows(db_session)
        renamed = {**RECORD, "source": {"css": "totally-different.scss", "js": "other.js"}}

        assert await apply_site_alteration(db_session, renamed) == "source-updated"
        (after,) = await _rows(db_session)
        assert after.payload["source"]["css"] == "totally-different.scss"
        assert after.fingerprint == before.fingerprint
        assert canon(after.authored_at) == canon(before.authored_at)

    async def test_ac_0146_unchanged_css_still_backfills_missing_authored_source(
        self, db_session: AsyncSession
    ) -> None:
        """BACKLOG-0146 — a row scaffolded through `--site-css` used to carry only the
        basename. A byte-identical re-apply that DOES carry `css_text` fills it in — as
        provenance, moving no timestamp — so the export can materialize the SCSS on a rebuild
        instead of losing it."""
        await apply_site_alteration(db_session, RECORD)  # source: basenames only
        (before,) = await _rows(db_session)
        first_authored = canon(before.authored_at)

        with_text = {
            **RECORD,
            "source": {**SOURCE, "css_text": ".tlr-card { border-radius: 0 }"},
        }
        outcome = await apply_site_alteration(db_session, with_text)

        assert outcome == "source-updated"
        (after,) = await _rows(db_session)
        assert after.payload["source"]["css_text"] == ".tlr-card { border-radius: 0 }"
        assert canon(after.authored_at) == first_authored, "provenance moved a timestamp"
        assert after.fingerprint == before.fingerprint

    async def test_ac_0140_a_source_only_edit_lands_and_moves_no_timestamp(
        self, db_session: AsyncSession
    ) -> None:
        """BACKLOG-0140 AC-1/2/4/5 — the case that shipped without coverage: a comment is
        trimmed, the compiled CSS is byte-identical, and the row used to keep the old draft
        while the tool said `unchanged … Live now`."""
        draft = {
            **RECORD,
            "source": {**SOURCE, "css_text": "// flagged for John\n.tlr-card { border-radius: 0 }"},
        }
        await apply_site_alteration(db_session, draft)
        (before,) = await _rows(db_session)
        first_authored = canon(before.authored_at)

        kept = "// John: keep square\n.tlr-card { border-radius: 0 }"
        tidied = {**RECORD, "source": {**SOURCE, "css_text": kept}}
        assert await apply_site_alteration(db_session, tidied) == "source-updated"
        (after,) = await _rows(db_session)
        assert after.payload["source"]["css_text"].startswith("// John: keep square")
        assert canon(after.authored_at) == first_authored, "a comment edit is not an authorship"
        assert after.fingerprint == before.fingerprint, "the render did not change"
        assert after.payload["css"] == RECORD["css"]

        # AC-4: the same file again writes nothing and still reads `unchanged`.
        assert await apply_site_alteration(db_session, tidied) == "unchanged"
        # A basename-only record (the scaffold's shape) keeps the text the row already holds.
        assert await apply_site_alteration(db_session, RECORD) == "unchanged"
        (final,) = await _rows(db_session)
        assert final.payload["source"]["css_text"].startswith("// John: keep square")

    async def test_the_live_apply_never_creates_a_second_site_row(
        self, db_session: AsyncSession
    ) -> None:
        await apply_site_alteration(db_session, RECORD)
        await apply_site_alteration(db_session, {**RECORD, "css": ".a{}"})
        await apply_site_alteration(db_session, {**RECORD, "css": ".b{}"})
        assert len(await _rows(db_session)) == 1, (
            "`site_layer` reads with .limit(1); a second row would make which layer renders "
            "depend on row order"
        )


async def test_ac_site_4_the_authored_filename_is_not_in_the_fingerprint(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    renamed = {**RECORD, "source": {"css": "totally-different-name.scss", "js": "x.js"}}
    assert fingerprint(RECORD) == fingerprint(renamed), (
        "the authored filename leaked into the fingerprint — verify would report a difference "
        "that changes nothing on screen"
    )

    await ensure_site_alteration(db_session, _record_at(tmp_path, RECORD))
    (row,) = await _rows(db_session)
    assert row.fingerprint == fingerprint(renamed)
