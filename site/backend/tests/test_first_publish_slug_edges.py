"""BACKLOG-0259 — the edges of 0253's first-publish slug derivation.

0253 turns an `untitled-post-*` placeholder into the title's slug on a post's FIRST publish.
It decided "first" by `published_at is None`, and `published_at` is the one field an editor may
set or clear by hand (BLOG-06 AC-06.04). Three orders of events fell outside it:

  A  a draft backdated BEFORE its first publish went public at its placeholder;
  B  a cleared `published_at` on a post already public at its placeholder made the next publish
     look like a first one, and the public address moved with no 301;
  C  two siblings with one title published at the same moment: both passed the free-slug check,
     one write hit the unique index, and Publish answered 422 instead of `-2`.

AC-1: "never been public" is `first_published_at`, which only the server writes. AC-2: so B can
no longer move an address at all. AC-3: C retries the derivation once, in a savepoint.

The race (C) needs the partial unique index that only the migration creates. The tests here
create it themselves (SQLite supports partial indexes too) and drop it again, so the index is
exactly production's and no other test inherits it on the Postgres tier. The same race with two
real transactions, on the migrated schema as the app role, is in test_postgres_migrations.py.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

import core.post_slug as post_slug
from models import Page, Redirect

_PLACEHOLDER = "untitled-post-ab12cd"
_SIBLING = "untitled-post-ef34gh"
_BACKDATE = "2025-03-01T09:00:00Z"


def _body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "title": "Untitled post",
        "html": "<p>x</p>",
        "js": "",
        "scss": "",
        "content_mode": "code",
    }
    body.update(overrides)
    return body


async def _news_with_posts(client: httpx.AsyncClient, *slugs: str) -> None:
    await client.post("/api/pages", json={"slug": "news", "title": "News"})
    await client.put("/api/pages/news", json=_body(title="News", status="published"))
    for slug in slugs:
        created = await client.post(
            "/api/pages",
            json={"slug": slug, "title": "Untitled post", "parent_slug": "news"},
        )
        assert created.status_code == 201, created.text


@pytest.fixture
async def child_slug_index(db_session: AsyncSession) -> AsyncIterator[None]:
    """Production's `pages_child_slug_uniq` (migration 20260601_0003), verbatim."""
    await db_session.execute(
        text(
            "CREATE UNIQUE INDEX pages_child_slug_uniq ON pages (parent_id, slug) "
            "WHERE parent_id IS NOT NULL"
        )
    )
    await db_session.commit()
    yield
    await db_session.execute(text("DROP INDEX IF EXISTS pages_child_slug_uniq"))
    await db_session.commit()


# ---- A — a backdated draft still derives on its first publish -----------------------------


@pytest.mark.asyncio
async def test_a_backdated_draft_takes_the_titles_slug_on_first_publish(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """The DropInBlog migration order: set the original date on the draft, then publish.
    The date is the editor's; the address still follows the title, and the backdate stays."""
    async with admin_client as client:
        await _news_with_posts(client, _PLACEHOLDER)
        dated = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", published_at=_BACKDATE),
        )
        assert dated.status_code == 200, dated.text
        assert dated.json()["slug"] == _PLACEHOLDER  # a draft save never moves it
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", status="published"),
        )
    assert res.status_code == 200, res.text
    assert res.json()["slug"] == "private-event-in-tampa-fl"
    assert res.json()["published_at"].startswith("2025-03-01T09:00:00")
    async with anon_client as client:
        assert (await client.get("/api/pages/news/private-event-in-tampa-fl")).status_code == 200
        assert (await client.get(f"/api/pages/news/{_PLACEHOLDER}")).status_code == 404


@pytest.mark.asyncio
async def test_backdating_in_the_same_put_as_the_first_publish_still_derives(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await _news_with_posts(client, _PLACEHOLDER)
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Tampa", status="published", published_at=_BACKDATE),
        )
    assert res.json()["slug"] == "tampa"


# ---- B — clearing published_at never makes a public page "new" again ----------------------


@pytest.mark.asyncio
async def test_a_cleared_published_at_does_not_move_a_public_address(
    admin_client: httpx.AsyncClient,
    anon_client: httpx.AsyncClient,
    seed_home: Page,
    db_session: AsyncSession,
) -> None:
    """Public at the placeholder (its title gave no slug), then an editor clears the date,
    retitles and republishes. The address has been public: it stays, and nothing 404s."""
    async with admin_client as client:
        await _news_with_posts(client, _PLACEHOLDER)
        first = await client.put(f"/api/pages/news/{_PLACEHOLDER}", json=_body(status="published"))
        assert first.json()["slug"] == _PLACEHOLDER
        cleared = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", status="draft", published_at=None),
        )
        assert cleared.json()["published_at"] is None
        again = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", status="published"),
        )
    assert again.status_code == 200, again.text
    assert again.json()["slug"] == _PLACEHOLDER
    assert again.json()["published_at"] is not None  # BLOG-06 re-stamps the cleared date
    async with anon_client as client:
        assert (await client.get(f"/api/pages/news/{_PLACEHOLDER}")).status_code == 200
    # AC-2: nothing moved, so there is nothing to redirect.
    rows = (await db_session.execute(select(Redirect))).scalars().all()
    assert [r for r in rows if _PLACEHOLDER in r.old_path] == []


@pytest.mark.asyncio
async def test_clearing_published_at_while_still_published_does_not_move_it_either(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await _news_with_posts(client, _PLACEHOLDER)
        await client.put(f"/api/pages/news/{_PLACEHOLDER}", json=_body(status="published"))
        await client.put(f"/api/pages/news/{_PLACEHOLDER}", json=_body(published_at=None))
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Tampa", status="published"),
        )
    assert res.json()["slug"] == _PLACEHOLDER


@pytest.mark.asyncio
async def test_first_published_at_is_written_once_by_the_server(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    """AC-1's fact: stamped on the first publish, untouched by unpublish, republish, or any
    published_at the editor sends — and not a field the API accepts."""
    async with admin_client as client:
        await _news_with_posts(client, _PLACEHOLDER)
        await client.put(f"/api/pages/news/{_PLACEHOLDER}", json=_body(published_at=_BACKDATE))
        row = (await db_session.execute(select(Page).where(Page.slug == _PLACEHOLDER))).scalar_one()
        assert row.first_published_at is None  # a date is not a publish
        await client.put(
            f"/api/pages/news/{_PLACEHOLDER}", json=_body(title="Tampa", status="published")
        )
        db_session.expire_all()
        row = (await db_session.execute(select(Page).where(Page.slug == "tampa"))).scalar_one()
        stamped = row.first_published_at
        assert stamped is not None
        await client.put("/api/pages/news/tampa", json=_body(title="Tampa", status="draft"))
        await client.put(
            "/api/pages/news/tampa",
            json=_body(title="Tampa", status="published", published_at=None),
        )
        await client.put(
            "/api/pages/news/tampa",
            json=_body(title="Tampa", first_published_at=None),
        )
    db_session.expire_all()
    row = (await db_session.execute(select(Page).where(Page.slug == "tampa"))).scalar_one()
    assert row.first_published_at == stamped


# ---- C — two siblings, one title, one moment ---------------------------------------------


@pytest.mark.asyncio
async def test_a_lost_race_takes_the_next_suffix_instead_of_422(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    child_slug_index: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The race, made deterministic: the free-slug check answers as it did BEFORE a sibling's
    write landed (once), so the write meets the unique index. One retry, then `-2`."""
    async with admin_client as client:
        await _news_with_posts(client, _PLACEHOLDER)
        await client.post(
            "/api/pages", json={"slug": "tampa", "title": "Tampa", "parent_slug": "news"}
        )
        real = post_slug.slug_taken_in_group
        lied: list[str] = []

        async def _stale_once(session: AsyncSession, parent_id: Any, slug: str, **kw: Any) -> bool:
            if slug == "tampa" and not lied:
                lied.append(slug)
                return False
            return await real(session, parent_id, slug, **kw)

        monkeypatch.setattr(post_slug, "slug_taken_in_group", _stale_once)
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}", json=_body(title="Tampa", status="published")
        )
    assert lied == ["tampa"], "the race window was never opened; the test proves nothing"
    assert res.status_code == 200, res.text
    assert res.json()["slug"] == "tampa-2"
    assert res.json()["title"] == "Tampa"
    assert res.json()["status"] == "published"


@pytest.mark.asyncio
async def test_a_second_lost_race_is_a_422_not_a_500(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    child_slug_index: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Retry ONCE (AC-3). A check that keeps lying gets the existing 422 backstop."""
    async with admin_client as client:
        await _news_with_posts(client, _PLACEHOLDER)
        for slug in ("tampa", "tampa-2"):
            await client.post(
                "/api/pages", json={"slug": slug, "title": "Tampa", "parent_slug": "news"}
            )

        async def _always_free(*_a: Any, **_kw: Any) -> bool:
            return False

        monkeypatch.setattr(post_slug, "slug_taken_in_group", _always_free)
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}", json=_body(title="Tampa", status="published")
        )
    assert res.status_code == 422, res.text


# The race with two live transactions, and migration 0058's backfill, need a real Postgres and
# the migrated schema: they live in tests/test_postgres_migrations.py (the Postgres tier).


# ---- the fact travels (Path P) -----------------------------------------------------------


@pytest.mark.asyncio
async def test_first_published_at_round_trips_and_an_older_export_gets_the_backfill_rule(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """A rebuild that dropped the fact would make a once-public placeholder post "new" again,
    and its next publish would move a live address — case B through the back door."""
    from core.portability.export import CLI_OPERATOR, write_export
    from core.portability.importer import apply_import

    dated = datetime(2025, 3, 1, 9, tzinfo=UTC)
    first = datetime(2025, 4, 1, 9, tzinfo=UTC)
    rows = {
        "cleared": Page(
            slug="cleared", title="c", status="draft", published_at=None, first_published_at=first
        ),
        "was-live": Page(slug="was-live", title="w", status="draft", published_at=dated),
        "live": Page(slug="live", title="l", status="published", published_at=dated),
        "never": Page(slug="never", title="n", status="draft", published_at=None),
    }
    db_session.add_all(rows.values())
    await db_session.commit()
    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)

    def _got() -> dict[str, datetime | None]:
        return {
            slug: (
                row.first_published_at.replace(tzinfo=UTC)
                if row.first_published_at is not None
                else None
            )
            for slug, row in ((p.slug, p) for p in pages)
        }

    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    pages = (await db_session.execute(select(Page))).scalars().all()
    assert _got() == {"cleared": first, "was-live": None, "live": None, "never": None}

    older = json.loads(json.dumps(export))
    for row in older["content"]["pages"]:
        row.pop("first_published_at")
    await apply_import(db_session, older, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    pages = (await db_session.execute(select(Page))).scalars().all()
    # The pre-0259 world could not know "cleared" had been public — the conservative rule is
    # all an older export allows, and it errs toward keeping addresses.
    assert _got() == {"cleared": None, "was-live": dated, "live": dated, "never": None}
