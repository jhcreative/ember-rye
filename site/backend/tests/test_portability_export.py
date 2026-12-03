"""DEPLOY-08 — the canonical export (ADR-0053, Path P).

These tests pin the properties the round-trip proof (DEPLOY-10) will depend on.
Getting them wrong produces an export that looks fine and rebuilds a subtly broken
site, which is the failure mode this whole path exists to prevent.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.canonical import EXPORT_SCHEMA_VERSION, canon, sort_rows
from core.portability.export import (
    CLI_OPERATOR,
    MEDIA_COLUMNS,
    PAGE_COLUMNS,
    USER_COLUMNS,
    build_export,
    write_export,
)
from models.media import Media
from models.pages import Page
from models.tags import Tag

# --- canonical form ---------------------------------------------------------


def test_canon_uuid_is_lowercase_string() -> None:
    u = uuid.UUID("ABCDEF01-2345-6789-ABCD-EF0123456789")
    assert canon(u) == "abcdef01-2345-6789-abcd-ef0123456789"


def test_canon_datetime_naive_and_aware_agree() -> None:
    """A naive datetime is treated as UTC, so the two storage paths cannot diverge."""
    naive = datetime(2026, 7, 29, 12, 30, 0)
    aware = datetime(2026, 7, 29, 12, 30, 0, tzinfo=UTC)
    assert canon(naive) == canon(aware) == "2026-07-29T12:30:00Z"


def test_canon_sorts_dict_keys_but_never_lists() -> None:
    """jsonb key order is not preserved by Postgres; list order IS content.

    Sorting a page's `blocks` would silently reorder the page.
    """
    assert list(canon({"b": 1, "a": 2}).keys()) == ["a", "b"]
    assert canon([{"z": 1}, {"a": 2}]) == [{"z": 1}, {"a": 2}]


def test_canon_recurses_into_nested_jsonb() -> None:
    value = {"blocks": [{"type": "section", "media_id": uuid.UUID(int=1)}]}
    assert canon(value)["blocks"][0]["media_id"] == "00000000-0000-0000-0000-000000000001"


def test_sort_rows_is_stable_by_id() -> None:
    rows = [{"id": "b"}, {"id": "a"}, {"id": "c"}]
    assert [r["id"] for r in sort_rows(rows)] == ["a", "b", "c"]


# --- the column contract ----------------------------------------------------


def test_ephemeral_and_local_state_are_not_exportable() -> None:
    """Sessions, reset tokens, and audit history do not belong on a rebuilt site.

    Asserted as an explicit absence: the export builds from hand-written column
    lists precisely so that adding a column to a model is a decision, not an
    automatic disclosure.
    """
    everything = set(PAGE_COLUMNS) | set(MEDIA_COLUMNS) | set(USER_COLUMNS)
    for leaked in ("session_token", "reset_token", "token_hash", "last_login_at"):
        assert leaked not in everything


def test_password_hash_ports_but_jwt_secret_has_no_column() -> None:
    """'No manual bridging' (John, 2026-07-29) means users arrive able to log in.

    A bcrypt hash is content — a one-way function of a password we never see.
    Instance identity (JWT_SECRET) is not content and lives only in .env.
    """
    assert "password_hash" in USER_COLUMNS
    assert not any("jwt" in c.lower() or "secret" in c.lower() for c in USER_COLUMNS)


def test_media_ids_referenced_from_pages_are_exported() -> None:
    """Media ids appear INSIDE blocks jsonb and on hero/thumbnail columns.

    If these columns were dropped, every page would still export perfectly and
    every image would break on the rebuilt site.
    """
    for col in ("hero_media_id", "thumbnail_media_id", "blocks"):
        assert col in PAGE_COLUMNS


# --- against a real database ------------------------------------------------


@pytest.mark.asyncio
async def test_build_export_shape_and_determinism(db_session: AsyncSession) -> None:
    page = Page(slug="about", title="About", status="published", blocks=[])
    tag = Tag(slug="news", name="News")
    db_session.add_all([page, tag])
    await db_session.commit()

    first = await build_export(db_session, caller_role=CLI_OPERATOR)
    second = await build_export(db_session, caller_role=CLI_OPERATOR)

    assert first["schema_version"] == EXPORT_SCHEMA_VERSION
    assert first["content"]["pages"], "the page did not export"
    assert any(t["slug"] == "news" for t in first["content"]["tags"])

    # Two exports of an unchanged site must be identical apart from the timestamp.
    # Without that, "deep-equal after round trip" (DEPLOY-10) can never be trusted.
    first.pop("exported_at")
    second.pop("exported_at")
    assert first == second


@pytest.mark.asyncio
async def test_join_tables_are_exported(db_session: AsyncSession) -> None:
    """page_tags / page_media have no model class and are the easiest thing to miss.

    Lose them and every page exports, every tag exports, and the rebuilt site has
    no tag assignments at all.
    """
    export = await build_export(db_session, caller_role=CLI_OPERATOR)
    assert "page_tags" in export["content"]
    assert "page_media" in export["content"]


@pytest.mark.asyncio
async def test_missing_media_bytes_are_recorded_not_silently_skipped(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """A media row whose bytes are gone is a real data problem.

    The export records it so the import can refuse, rather than producing a site
    with broken images and a clean exit code (PQ-5).
    """
    db_session.add(
        Media(
            filename="ghost.jpg",
            content_type="image/jpeg",
            size_bytes=123,
            storage_key="media/does-not-exist.jpg",
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)

    assert export["media_missing_bytes"], "a missing file was not reported"
    assert "ghost.jpg" in export["media_missing_bytes"][0]
    assert (tmp_path / "out" / "export.json").exists()
