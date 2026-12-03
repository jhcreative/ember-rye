"""Core page-mode discriminator tests — ADR-0029 / MOD-01 AC-01.01/.02/.08.

Covers the CORE seam only (the part that ships in every instance): the
`page_mode` / `module_key` columns, the Pydantic coupling validator, the router's
installed-module check, and the read-side echo. The Providers module's own
CRUD/filter/import live in the module's tests (run in a vendored instance).

The installed-module registry (`core.modules.INSTALLED_MODULES`) is EMPTY in the
template — a no-module instance. Tests that need a module to be "installed"
monkeypatch `routers._pages._common.is_module_installed` (the name bound at import
where the check is made; BACKLOG-0233 moved it out of `routers/pages.py`), which is
exactly the seam the scaffold-generated registry feeds in a real `--module providers`
instance.

Error-shape note: the router's UNKNOWN_MODULE is an AppError →
`{"error": {"code": ...}}`. The Pydantic coupling failures are raised inside a
model_validator, so FastAPI returns its default 422 `{"detail": [...]}` shape (no
custom RequestValidationError handler is wired). Tests assert accordingly.
"""

from __future__ import annotations

import httpx
import pytest


def _put_body(**overrides: object) -> dict[str, object]:
    """PageUpdate requires title + the three body buffers; merge in overrides."""
    body: dict[str, object] = {"title": "T", "html": "", "js": "", "scss": ""}
    body.update(overrides)
    return body


async def test_navigation_is_the_default(
    admin_client: httpx.AsyncClient, seed_home: object
) -> None:
    """A page created without page_mode is 'navigation' with a null module_key."""
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "about", "title": "About"})
    assert resp.status_code == 201
    body = resp.json()
    assert body["page_mode"] == "navigation"
    assert body["module_key"] is None


async def test_module_page_with_uninstalled_module_is_422_unknown_module(
    admin_client: httpx.AsyncClient, seed_home: object
) -> None:
    """Mounting a module that isn't installed → 422 UNKNOWN_MODULE.

    Install-awareness (MOD-02): this core suite runs in BOTH a no-module template AND
    a vendored `--module providers` instance (where 'providers' IS installed). The key
    here must therefore be one that is never installed in ANY context — a synthetic
    sentinel — so the assertion tests the uninstalled-module path regardless of which
    modules the running instance happens to carry. (Real registered keys are exercised
    by the monkeypatched tests below.)
    """
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "dir", "title": "Directory", "page_mode": "module",
                  "module_key": "__no_such_module__"},
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "UNKNOWN_MODULE"


async def test_module_page_with_installed_module_succeeds(
    admin_client: httpx.AsyncClient, seed_home: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With the module registered, a module-mode page is created and echoes both fields."""
    monkeypatch.setattr("routers._pages._common.is_module_installed", lambda k: k == "providers")
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "dir", "title": "Directory", "page_mode": "module",
                  "module_key": "providers"},
        )
    assert resp.status_code == 201
    body = resp.json()
    assert body["page_mode"] == "module"
    assert body["module_key"] == "providers"


async def test_coupling_module_without_key_rejected(
    admin_client: httpx.AsyncClient, seed_home: object
) -> None:
    """page_mode='module' with no module_key → 422 at the schema (before the router)."""
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "dir", "title": "Directory", "page_mode": "module"},
        )
    assert resp.status_code == 422  # Pydantic model_validator, FastAPI default shape


async def test_coupling_navigation_with_key_rejected(
    admin_client: httpx.AsyncClient, seed_home: object
) -> None:
    """page_mode='navigation' with a module_key → 422 (the other coupling direction)."""
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "dir", "title": "Directory", "page_mode": "navigation",
                  "module_key": "providers"},
        )
    assert resp.status_code == 422


async def test_update_navigation_to_module_then_back_clears_key(
    admin_client: httpx.AsyncClient, seed_home: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Switching a page to 'module' sets the key; switching back to 'navigation' clears it."""
    monkeypatch.setattr("routers._pages._common.is_module_installed", lambda k: k == "providers")
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "dir", "title": "Directory"})

        to_module = await client.put(
            "/api/pages/dir",
            json=_put_body(page_mode="module", module_key="providers"),
        )
        assert to_module.status_code == 200
        assert to_module.json()["page_mode"] == "module"
        assert to_module.json()["module_key"] == "providers"

        back = await client.put(
            "/api/pages/dir",
            json=_put_body(page_mode="navigation"),
        )
        assert back.status_code == 200
        assert back.json()["page_mode"] == "navigation"
        assert back.json()["module_key"] is None


async def test_list_echoes_page_mode(
    admin_client: httpx.AsyncClient, seed_home: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The slim list carries page_mode/module_key so the nav/resolver needs no 2nd fetch."""
    monkeypatch.setattr("routers._pages._common.is_module_installed", lambda k: k == "providers")
    async with admin_client as client:
        await client.post(
            "/api/pages",
            json={"slug": "dir", "title": "Directory", "page_mode": "module",
                  "module_key": "providers"},
        )
        listing = await client.get("/api/pages")
    assert listing.status_code == 200
    by_slug = {p["slug"]: p for p in listing.json()}
    assert by_slug["dir"]["page_mode"] == "module"
    assert by_slug["dir"]["module_key"] == "providers"
