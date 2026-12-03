"""Migration + schema-default tests for BLOCKS-01 (migration 0014).

The SQLite test path uses `Base.metadata.create_all`, NOT `alembic upgrade` (see
conftest), so the Postgres-specific backfill, server defaults, and CHECK constraint
are verified by STATIC TEXT INSPECTION of the migration file — the same proven idiom
as test_pages_status (0006) and test_pages_hierarchy. The real-Postgres truth-pass
(upgrade → invariants → downgrade → upgrade against a live PG) is run by the
orchestrator after merge; these checks are the cheap regression guard.

The behavioral half (AC-3 default-reads-back-[], AC-5 render-equivalence proxy) IS
exercisable on the SQLite path through the ORM defaults, and is below.

AC map:
  - AC-3 : pages.blocks jsonb NOT NULL default '[]'; an INSERT omitting it reads back [].
  - AC-4 : pages.content_mode text NOT NULL default 'code' + DB CHECK in ('code','blocks').
  - AC-5 : additive backfill — every existing page → content_mode 'code', blocks [], and
           renders byte-for-byte (the html/js/scss buffers are untouched: render-equivalent).
  - AC-6 : reversible — downgrade drops the CHECK and both columns; single head.
"""

from __future__ import annotations

import pathlib
import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

_MIGRATION = (
    pathlib.Path(__file__).parent.parent
    / "migrations"
    / "versions"
    / "20260622_0014_page_blocks_content_mode.py"
)


_MIGRATION_0015 = (
    pathlib.Path(__file__).parent.parent
    / "migrations"
    / "versions"
    / "20260626_0015_page_content_mode_default_blocks.py"
)


def _src() -> str:
    return _MIGRATION.read_text(encoding="utf-8")


def _src_0015() -> str:
    return _MIGRATION_0015.read_text(encoding="utf-8")


# ---- AC-3 / AC-4 / AC-5 / AC-6 — static migration guards --------------------


def test_migration_adds_blocks_jsonb_with_empty_default_AC3() -> None:
    src = _src()
    assert '"blocks"' in src
    assert "'[]'::jsonb" in src  # server default backfills every existing row with []
    assert "nullable=False" in src


def test_migration_adds_content_mode_with_code_default_AC4() -> None:
    src = _src()
    assert '"content_mode"' in src
    assert "'code'" in src  # NOT NULL default 'code'


def test_migration_backfills_content_mode_code_AC5() -> None:
    # The explicit, self-documenting backfill — every existing page becomes Code mode,
    # i.e. byte-for-byte today's behavior (no row-by-row content migration).
    assert "UPDATE pages SET content_mode = 'code'" in _src()


def test_migration_creates_content_mode_check_AC4() -> None:
    src = _src()
    assert "content_mode IN ('code', 'blocks')" in src
    assert "pages_content_mode_valid" in src


def test_migration_is_reversible_AC6() -> None:
    src = _src()
    assert "def downgrade()" in src
    assert 'op.drop_column("pages", "content_mode")' in src
    assert 'op.drop_column("pages", "blocks")' in src
    assert 'op.drop_constraint(' in src and "type_=\"check\"" in src


def test_migration_single_head_chains_to_prior_AC6() -> None:
    # down_revision is the prior head (0013) — one linear head, no fork.
    assert 'down_revision = "20260618_0013"' in _src()
    assert 'revision = "20260622_0014"' in _src()


# ---- Migration 0015 — content_mode default flip 'code' → 'blocks' -----------


def test_migration_0015_flips_default_to_blocks() -> None:
    # Static guard (same idiom as the 0014 guards above; the live-PG truth-pass runs the
    # real ALTER): 0015 sets the content_mode server-default to 'blocks' and reverts to
    # 'code' on downgrade, via op.alter_column — and touches no rows (no UPDATE).
    src = _src_0015()
    assert "def upgrade()" in src and "def downgrade()" in src
    assert 'op.alter_column(' in src
    assert "'blocks'" in src  # upgrade SET DEFAULT 'blocks'
    assert "'code'" in src  # downgrade reverts to 'code'
    assert "UPDATE pages" not in src  # a default flip rewrites no existing row


def test_migration_0015_single_head_chains_to_0014() -> None:
    src = _src_0015()
    assert 'revision = "20260626_0015"' in src
    assert 'down_revision = "20260622_0014"' in src


# ---- AC-3 / AC-5 — behavioral: defaults + render-equivalence proxy ----------


@pytest.mark.asyncio
async def test_insert_omitting_columns_reads_back_defaults_AC3(
    db_session: AsyncSession,
) -> None:
    """An INSERT that omits blocks/content_mode satisfies NOT NULL and reads back the
    defaults — blocks == [] and content_mode == 'blocks' (migration 0015: Blocks is now
    the primary authoring surface, so a freshly created page starts in Blocks mode)."""
    page = Page(
        id=uuid.uuid4(),
        slug="defaults-probe",
        title="Probe",
        html="<section><h1>Probe</h1></section>",
        js="",
        scss="",
        sort_order=1,
        is_home=False,
        status="draft",
    )
    db_session.add(page)
    await db_session.commit()
    row = (
        await db_session.execute(select(Page).where(Page.slug == "defaults-probe"))
    ).scalar_one()
    assert row.blocks == []
    assert row.content_mode == "blocks"


@pytest.mark.asyncio
async def test_existing_code_page_renders_equivalent_after_columns_AC5(
    db_session: AsyncSession,
) -> None:
    """AC-5 render-equivalence proxy: a page whose body buffers are authored stays
    byte-for-byte identical once the new columns exist.

    This models a *pre-existing / migrated* Code-mode page. Since migration 0015 the
    column default is now 'blocks', so we pin content_mode='code' explicitly here rather
    than rely on the default — this is the post-migration state of a page authored before
    Blocks existed. The render path is buffer-driven for Code-mode pages (ADR-0023
    Decision 5), so 'the html/js/scss are untouched' IS render-equivalence. We assert the
    body buffers round-trip unchanged with the new columns present.
    """
    html = "<section>\n  <h1>About</h1>\n  <p>Byte-for-byte.</p>\n</section>\n"
    js = "console.log('hi');"
    scss = ".about { color: rebeccapurple; }"
    page = Page(
        id=uuid.uuid4(),
        slug="render-equiv",
        title="About",
        html=html,
        js=js,
        scss=scss,
        sort_order=2,
        is_home=False,
        status="published",
        content_mode="code",  # pre-existing Code-mode page (default is now 'blocks')
    )
    db_session.add(page)
    await db_session.commit()
    row = (
        await db_session.execute(select(Page).where(Page.slug == "render-equiv"))
    ).scalar_one()
    # The Code-mode body buffers — the render source — are untouched.
    assert row.html == html and row.js == js and row.scss == scss
    # And the page stays in the Code mode it was authored in (not silently re-moded).
    assert row.content_mode == "code" and row.blocks == []
