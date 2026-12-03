"""BACKLOG-0270 — `site_settings.title_suffix`: the name a page's <title> ends with.

WHAT THIS DEFENDS AGAINST. The site's name (`site_title` + `site_subtitle`, ADR-0069) does two
jobs that want different lengths: it is the header's two-line LOCKUP and the Organization's
legal-ish NAME, and it was also the tail of every <title>. Rockstar Blends' lockup is
"Rockstar" over "Topical Botanical Blends", so every title ended in 35 characters of brand and
truncated in search results. The only fix available was to shorten the lockup — a brand mark
forced to double as an SEO title. The suffix separates the two: set, it replaces the site name
in <title> ONLY; unset, nothing about any site changes (PP-8).

These pin the storage contract. The frontend's pure composition is pinned in
`app/lib/page-title.test.ts`; the <title>-only scope is proven on a scaffolded instance.
"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import apply_import
from models.site_settings import SiteSettings

_URL = "/api/site-settings"


@pytest.mark.usefixtures("seed_home")
async def test_title_suffix_defaults_to_null(anon_client: httpx.AsyncClient) -> None:
    """Every existing instance reads null — the state in which <title> is exactly as before."""
    async with anon_client as client:
        body = (await client.get(_URL)).json()
    assert "title_suffix" in body
    assert body["title_suffix"] is None


@pytest.mark.usefixtures("seed_home")
async def test_title_suffix_sets_trims_and_leaves_the_name_alone(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        await client.put(
            _URL, json={"site_title": "Rockstar", "site_subtitle": "Topical Botanical Blends"}
        )
        put = await client.put(_URL, json={"title_suffix": "  Rockstar Blends  "})
        assert put.status_code == 200
        got = (await client.get(_URL)).json()
    assert got["title_suffix"] == "Rockstar Blends"
    # The lockup halves are the NAME and are untouched by the suffix — the whole point.
    assert got["site_title"] == "Rockstar"
    assert got["site_subtitle"] == "Topical Botanical Blends"


@pytest.mark.usefixtures("seed_home")
@pytest.mark.parametrize("cleared", ["", "   ", None])
async def test_blank_or_null_clears_the_suffix(
    admin_client: httpx.AsyncClient, cleared: str | None
) -> None:
    """Blank is UNSET, never a suffix of "" — which would print "Page • " in every tab."""
    async with admin_client as client:
        await client.put(_URL, json={"title_suffix": "Rockstar Blends"})
        put = await client.put(_URL, json={"title_suffix": cleared})
    assert put.status_code == 200
    assert put.json()["title_suffix"] is None


@pytest.mark.usefixtures("seed_home")
async def test_a_body_without_the_key_leaves_it_unchanged(admin_client: httpx.AsyncClient) -> None:
    """The Audience → Settings form and the feed/gallery tabs PUT partial bodies."""
    async with admin_client as client:
        await client.put(_URL, json={"title_suffix": "Rockstar Blends"})
        await client.put(_URL, json={"contact_email": "hello@rockstar.example"})
        got = (await client.get(_URL)).json()
    assert got["title_suffix"] == "Rockstar Blends"


@pytest.mark.usefixtures("seed_home")
async def test_the_suffix_is_capped_after_trimming(admin_client: httpx.AsyncClient) -> None:
    """60 characters, measured on the trimmed value: padding is not a reason to refuse."""
    async with admin_client as client:
        ok = await client.put(_URL, json={"title_suffix": "  " + "x" * 60 + "  "})
        too_long = await client.put(_URL, json={"title_suffix": "x" * 61})
    assert ok.status_code == 200
    assert ok.json()["title_suffix"] == "x" * 60
    assert too_long.status_code == 422


async def test_the_suffix_round_trips_through_an_export(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    db_session.add(
        SiteSettings(
            id=1,
            site_title="Rockstar",
            site_subtitle="Topical Botanical Blends",
            title_suffix="Rockstar Blends",
        )
    )
    await db_session.commit()
    export = await write_export(db_session, tmp_path / "src", caller_role=CLI_OPERATOR)
    assert export["content"]["site_settings"]["title_suffix"] == "Rockstar Blends"

    await db_session.execute(delete(SiteSettings))
    db_session.add(SiteSettings(id=1, site_title="Placeholder"))
    await db_session.commit()
    await apply_import(db_session, export, tmp_path / "src", replace=True)
    await db_session.commit()

    row = (await db_session.execute(select(SiteSettings))).scalars().one()
    assert row.title_suffix == "Rockstar Blends"
    assert row.site_subtitle == "Topical Botanical Blends"


async def test_an_older_export_without_the_key_imports_as_null(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """Every export written before v0.9.98 lacks the key. It imports as null — the
    unset state, so the rebuilt site's titles are the ones the source site had."""
    db_session.add(SiteSettings(id=1, site_title="Bloom", site_subtitle="Integrated Health"))
    await db_session.commit()
    export = await write_export(db_session, tmp_path / "src", caller_role=CLI_OPERATOR)
    export["content"]["site_settings"].pop("title_suffix")
    (tmp_path / "src" / "export.json").write_text(json.dumps(export, indent=2, sort_keys=True))

    await db_session.execute(delete(SiteSettings))
    db_session.add(SiteSettings(id=1, site_title="Placeholder", title_suffix="Stale"))
    await db_session.commit()
    await apply_import(db_session, export, tmp_path / "src", replace=True)
    await db_session.commit()

    row = (await db_session.execute(select(SiteSettings))).scalars().one()
    assert row.site_title == "Bloom"
    assert row.title_suffix is None
