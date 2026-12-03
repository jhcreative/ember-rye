"""Tests for UPM-01 — page hierarchy, composite-slug uniqueness, tags-slug reserve.

Companion to `test_pages.py` (S2-CMS-01). Test names map to the AC-UPM01.*
acceptance criteria. Two kinds of test, same split as the S2-CMS-01 suite and
for the same reason (conftest preamble — the SQLite test DB does not run the
Postgres migration):

  - **Behavioral** (the bulk): exercise the router's app-layer enforcement of
    composite-slug uniqueness and the one-level rule. On SQLite the partial
    unique indexes + the one-level trigger do not exist, so the *app-layer*
    checks are what hold the line here — and per Pete's UPM-01 review that is
    deliberate: the DB objects are the production backstop, the app checks are
    the contract the tests pin.
  - **Migration-text** (structural): the Postgres-only DDL — two partial unique
    indexes, the one-level trigger, the FK ON DELETE RESTRICT, the dropped old
    unique, and the loud-fail downgrade pre-check — is verified by static
    inspection of the migration file (AC-UPM01.10), mirroring
    `test_partial_unique_home_index_declared_in_migration`.

The Postgres enforcement itself was additionally verified end-to-end against a
live throwaway Postgres during implementation (upgrade, all invariants, both
downgrade paths); these migration-text checks are the regression guard that the
DDL stays present.
"""

from __future__ import annotations

import pathlib

import httpx
import pytest

from core.errors import _DEFAULT_MESSAGES

pytestmark = pytest.mark.usefixtures("seed_home")


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


async def _create(
    client: httpx.AsyncClient,
    slug: str,
    title: str = "T",
    parent_slug: str | None = None,
) -> httpx.Response:
    body: dict[str, object] = {"slug": slug, "title": title}
    if parent_slug is not None:
        body["parent_slug"] = parent_slug
    return await client.post("/api/pages", json=body)


# ---- AC-UPM01.04 — reserved `tag` slug ------------------------------------


async def test_create_rejects_reserved_tag_slug(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await _create(client, "tag", "Tag")
    assert resp.status_code == 422


# ---- AC-UPM01.05 — create with parent -------------------------------------


async def test_create_child_returns_parent_slug(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        assert (await _create(client, "services", "Services")).status_code == 201
        resp = await _create(client, "web", "Web", parent_slug="services")
    assert resp.status_code == 201
    assert resp.json()["parent_slug"] == "services"


async def test_create_child_unknown_parent_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await _create(client, "web", "Web", parent_slug="nope")
    assert resp.status_code == 422


async def test_sort_order_is_per_sibling_group(admin_client: httpx.AsyncClient) -> None:
    """Children number from 0 within their pillar, independent of the top-level group."""
    async with admin_client as client:
        await _create(client, "services", "Services")  # top-level, sort 0
        await _create(client, "about", "About")  # top-level, sort 1
        r1 = await _create(client, "web", "Web", parent_slug="services")
        r2 = await _create(client, "seo", "Seo", parent_slug="services")
    assert r1.json()["sort_order"] == 0  # first child of services
    assert r2.json()["sort_order"] == 1  # second child of services


# ---- AC-UPM01.02 — composite-slug uniqueness (app layer) ------------------


async def test_same_parent_duplicate_slug_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        assert (await _create(client, "web", "A", parent_slug="services")).status_code == 201
        resp = await _create(client, "web", "B", parent_slug="services")
    assert resp.status_code == 422


async def test_different_parent_same_slug_ok(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "about", "About")
        r1 = await _create(client, "team", "Team-svc", parent_slug="services")
        r2 = await _create(client, "team", "Team-about", parent_slug="about")
    assert r1.status_code == 201
    assert r2.status_code == 201


async def test_two_toplevel_same_slug_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        assert (await _create(client, "services", "One")).status_code == 201
        resp = await _create(client, "services", "Two")
    assert resp.status_code == 422


# ---- AC-UPM01.03 — one-level rule (app layer) -----------------------------


async def test_grandchild_rejected_422(admin_client: httpx.AsyncClient) -> None:
    """A child cannot be a parent — parenting under a child is 422."""
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        resp = await _create(client, "deep", "Deep", parent_slug="web")
    assert resp.status_code == 422


async def test_reparent_pillar_with_children_422(admin_client: httpx.AsyncClient) -> None:
    """A page that has children cannot itself be given a parent."""
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "about", "About")
        await _create(client, "web", "Web", parent_slug="services")
        resp = await client.put(
            "/api/pages/services",
            json={"title": "Services", "html": "", "js": "", "scss": "", "parent_slug": "about"},
        )
    assert resp.status_code == 422


# ---- AC-UPM01.06 — hierarchical resolution --------------------------------


async def test_child_resolves_at_hierarchical_path(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        resp = await client.get("/api/pages/services/web?preview=1")  # draft read → preview (D-03)
    assert resp.status_code == 200
    body = resp.json()
    assert body["slug"] == "web"
    assert body["parent_slug"] == "services"


async def test_child_does_not_resolve_at_toplevel_path(admin_client: httpx.AsyncClient) -> None:
    """A bare /{slug} addresses top-level only — a child slug 404s there."""
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        resp = await client.get("/api/pages/web")
    assert resp.status_code == 404
    assert resp.json() == _envelope("NOT_FOUND")


async def test_bad_hierarchical_path_404(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "about", "About")
        await _create(client, "web", "Web", parent_slug="services")
        # 'web' exists, but not under 'about'
        wrong_parent = await client.get("/api/pages/about/web")
        # parent doesn't exist at all
        no_parent = await client.get("/api/pages/ghost/web")
    assert wrong_parent.status_code == 404
    assert no_parent.status_code == 404


async def test_pillar_get_includes_children(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        await _create(client, "seo", "Seo", parent_slug="services")
        resp = await client.get("/api/pages/services?preview=1")  # draft pillar → preview (D-03)
    assert resp.status_code == 200
    child_slugs = [c["slug"] for c in resp.json()["children"]]
    assert child_slugs == ["web", "seo"]  # in sort_order


async def test_leaf_get_has_empty_children(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "about", "About")
        resp = await client.get("/api/pages/about?preview=1")  # draft read → preview (D-03)
    assert resp.status_code == 200
    assert resp.json()["children"] == []


# ---- AC-UPM01.07 — delete a pillar is blocked while children exist --------


async def test_delete_pillar_with_children_409(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        resp = await client.delete("/api/pages/services")
    assert resp.status_code == 409
    assert resp.json() == _envelope("HAS_CHILDREN")


async def test_delete_child_then_pillar_succeeds(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        child_del = await client.delete("/api/pages/services/web")
        pillar_del = await client.delete("/api/pages/services")
    assert child_del.status_code == 204
    assert pillar_del.status_code == 204


# ---- AC-UPM01.08 — list carries parent_slug -------------------------------


async def test_list_carries_parent_slug(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        resp = await client.get("/api/pages")
    by_slug = {p["slug"]: p for p in resp.json()}
    assert by_slug["services"]["parent_slug"] is None
    assert by_slug["web"]["parent_slug"] == "services"


# ---- Parent-scoped reorder (UPM-01 reorder ripple) ------------------------


async def test_reorder_children_within_pillar(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "a", "A", parent_slug="services")
        await _create(client, "b", "B", parent_slug="services")
        await _create(client, "c", "C", parent_slug="services")
        resp = await client.put(
            "/api/pages/order", json={"parent_slug": "services", "order": ["c", "a", "b"]}
        )
        assert resp.status_code == 200
        pillar = await client.get("/api/pages/services?preview=1")  # draft pillar → preview (D-03)
    assert [c["slug"] for c in pillar.json()["children"]] == ["c", "a", "b"]


async def test_reorder_rejects_slug_from_other_group_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")  # top-level
        await _create(client, "web", "Web", parent_slug="services")  # child
        # 'services' is top-level, not a child of 'services' — wrong group
        resp = await client.put(
            "/api/pages/order", json={"parent_slug": "services", "order": ["web", "services"]}
        )
    assert resp.status_code == 422


# ---- Reparent (promote / dup-on-move) -------------------------------------


async def test_promote_child_to_toplevel(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        # explicit null parent_slug → promote to top-level
        promoted = await client.put(
            "/api/pages/services/web",
            json={"title": "Web", "html": "", "js": "", "scss": "", "parent_slug": None},
        )
        assert promoted.status_code == 200
        assert promoted.json()["parent_slug"] is None
        # now resolves at the top-level path
        resp = await client.get("/api/pages/web?preview=1")  # draft read → preview (D-03)
    assert resp.status_code == 200


async def test_promote_into_existing_toplevel_slug_422(admin_client: httpx.AsyncClient) -> None:
    """Promoting a child collides if a top-level page already owns that slug."""
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "TopWeb")  # top-level 'web'
        # child 'web' (different group, ok)
        await _create(client, "web", "ChildWeb", parent_slug="services")
        resp = await client.put(
            "/api/pages/services/web",
            json={"title": "ChildWeb", "html": "", "js": "", "scss": "", "parent_slug": None},
        )
    assert resp.status_code == 422


# ---- AC-UPM01.10 — migration-text (Postgres-only DDL) ---------------------


def _hierarchy_migration_src() -> str:
    path = (
        pathlib.Path(__file__).parent.parent
        / "migrations"
        / "versions"
        / "20260601_0003_page_hierarchy.py"
    )
    return path.read_text(encoding="utf-8")


def test_migration_declares_two_partial_unique_indexes() -> None:
    src = _hierarchy_migration_src()
    assert "pages_toplevel_slug_uniq" in src
    assert "pages_child_slug_uniq" in src
    assert "parent_id IS NULL" in src
    assert "parent_id IS NOT NULL" in src
    assert "postgresql_where" in src


def test_migration_declares_one_level_trigger() -> None:
    src = _hierarchy_migration_src()
    assert "pages_one_level_trigger" in src
    assert "pages_enforce_one_level" in src
    assert "BEFORE INSERT OR UPDATE" in src


def test_migration_fk_is_on_delete_restrict() -> None:
    src = _hierarchy_migration_src()
    assert "pages_parent_id_fkey" in src
    assert 'ondelete="RESTRICT"' in src


def test_migration_drops_old_unique_and_redundant_index() -> None:
    src = _hierarchy_migration_src()
    assert "pages_slug_key" in src  # dropped on upgrade, restored on downgrade
    assert "ix_pages_slug" in src


def test_migration_downgrade_has_loud_fail_precheck() -> None:
    src = _hierarchy_migration_src()
    assert "downgrade blocked" in src
    assert "HAVING count(*) > 1" in src
