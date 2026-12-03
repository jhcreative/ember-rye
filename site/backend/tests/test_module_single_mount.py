"""v1.1.6 cold review M-1 (Pete, Jen) and MAJOR-1 (Orly): one top-level mount per module.

0501 made a module's pillar the top-level page that MOUNTS it (`page_mode='module'`,
`module_key=<key>`, `parent_id IS NULL`), whatever its slug. Top-level slugs are unique, so the
old slug lookup was "one blog" by construction; the mount is not, and every pillar lookup assumes
one row (`scalar_one_or_none`). A second mount made every blog surface answer 500.

The write edge refuses the second mount (409 MODULE_ALREADY_MOUNTED) on create, on update, and on
import; migration 0069's partial unique index is the Postgres backstop (migration-only, like the
other partial indexes on `pages`: see models/pages.py), proven in test_postgres_migrations.py.
The blog module's own lookups, which must survive two rows a database already holds, are tested
in its suite (`modules/blog/backend/tests/test_blog_single_mount.py`).

A synthetic key, so the suite means the same in the bare template and in a vendored instance.
"""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.importer import ImportRefused, verify_importable
from models import Page
from tests.test_portability_import import _minimal_export, _write_export_dir

_KEY = "stubmod"


@pytest.fixture(autouse=True)
def _installed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("routers._pages._common.is_module_installed", lambda k: k == _KEY)


async def _mount(db: AsyncSession, slug: str, *, parent_id: uuid.UUID | None = None) -> Page:
    page = Page(
        slug=slug,
        title=slug.title(),
        page_mode="module",
        module_key=_KEY,
        parent_id=parent_id,
        nav_area="footer",
    )
    db.add(page)
    await db.commit()
    return page


def _put(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {"title": "T", "html": "", "js": "", "scss": ""}
    body.update(overrides)
    return body


async def test_create_refuses_a_second_top_level_mount(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    seed_home: object,
    _override_get_session_dep: None,
) -> None:
    await _mount(db_session, "portfolio")
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "journal", "title": "Journal", "page_mode": "module", "module_key": _KEY},
        )
    assert resp.status_code == 409
    error = resp.json()["error"]
    assert error["code"] == "MODULE_ALREADY_MOUNTED"
    # The message names the page holding the mount: the Workbench shows `error.message`
    # verbatim (backendErrorMessage), so this is what the editor reads.
    assert "Portfolio" in error["message"]


async def test_update_refuses_turning_a_page_into_a_second_mount(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    seed_home: object,
    _override_get_session_dep: None,
) -> None:
    await _mount(db_session, "portfolio")
    db_session.add(Page(slug="journal", title="Journal", nav_area="footer"))
    await db_session.commit()
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/journal", json=_put(page_mode="module", module_key=_KEY)
        )
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "MODULE_ALREADY_MOUNTED"


async def test_update_refuses_moving_a_child_mount_to_the_top_level(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    seed_home: object,
    _override_get_session_dep: None,
) -> None:
    """The placement half: a module-mode child promoted to top-level becomes a second mount."""
    await _mount(db_session, "portfolio")
    pillar = Page(slug="work", title="Work", nav_area="header")
    db_session.add(pillar)
    await db_session.commit()
    await _mount(db_session, "nested", parent_id=pillar.id)
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/work/nested", json=_put(parent_slug=None, nav_area="footer")
        )
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "MODULE_ALREADY_MOUNTED"


async def test_the_mounted_page_itself_saves(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    seed_home: object,
    _override_get_session_dep: None,
) -> None:
    """The mount does not collide with itself: re-saving the pillar, mode and key included."""
    await _mount(db_session, "portfolio")
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/portfolio",
            json=_put(title="Portfolio", page_mode="module", module_key=_KEY),
        )
    assert resp.status_code == 200, resp.json()


async def test_a_child_mount_is_not_refused(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    seed_home: object,
    _override_get_session_dep: None,
) -> None:
    """The rule is one TOP-LEVEL mount; a pillar lookup never reads a child."""
    await _mount(db_session, "portfolio")
    db_session.add(Page(slug="work", title="Work", nav_area="header"))
    await db_session.commit()
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={
                "slug": "nested",
                "title": "Nested",
                "parent_slug": "work",
                "page_mode": "module",
                "module_key": _KEY,
            },
        )
    assert resp.status_code == 201, resp.json()


async def test_import_refuses_an_export_with_two_mounts(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    export = _minimal_export()
    pages: list[dict[str, Any]] = [
        {
            "id": str(uuid.uuid4()),
            "slug": slug,
            "title": slug.title(),
            "page_mode": "module",
            "module_key": _KEY,
            "parent_id": None,
        }
        for slug in ("blog", "portfolio")
    ]
    export["content"]["pages"] = pages
    src = _write_export_dir(tmp_path, export, {})
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    reason = next(r for r in caught.value.reasons if f"'{_KEY}'" in r)
    assert "blog" in reason and "portfolio" in reason


async def test_import_accepts_one_mount(db_session: AsyncSession, tmp_path: Path) -> None:
    export = _minimal_export()
    export["content"]["pages"] = [
        {
            "id": str(uuid.uuid4()),
            "slug": "portfolio",
            "title": "Portfolio",
            "page_mode": "module",
            "module_key": _KEY,
            "parent_id": None,
        }
    ]
    src = _write_export_dir(tmp_path, export, {})
    await verify_importable(db_session, export, src)  # must not raise
