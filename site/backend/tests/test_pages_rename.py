"""Tests for RENAME-01 — POST /api/pages/{slug}/rename and .../{parent}/{child}/rename.

John's decision (2026-08-20, standing refinement pass — PP-1/DOD-7 waived for the
pass, everything else gates normally): slugs become editable via a dedicated
rename verb (not a `PageUpdate.slug` field — see the router module docstring for
why), and every successful rename automatically writes a 301 from the page's old
full path to its new one, reusing the existing `redirects` table
(`core.redirects.apply_redirect_rules`, shared with the bulk-upsert importer). A
pillar rename cascades: every child's full path changes with the parent's slug,
so a redirect is written for the parent AND for each child, atomically with the
rename (all-or-nothing — a partial rename, slug changed with a redirect missing,
is worse than no rename, PQ-5).

Covers: happy path (leaf), pillar rename with children (cascade, order), collision
rejection, reserved-slug rejection, home protection, no-op rejection, ownership
(author-tier carve-out, ADR-0027), and the atomicity proof — a redirect conflict
discovered PARTWAY through a multi-redirect cascade must not leave the slug
changed or any of the cascade's earlier redirects persisted (real transaction
rollback via `core.db.get_session`, not a code-level "undo").
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import _DEFAULT_MESSAGES
from models import Page
from models.redirects import Redirect
from tests.conftest import make_role_client

pytestmark = pytest.mark.usefixtures("seed_home")


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


async def _create(
    client: httpx.AsyncClient, slug: str, title: str = "T", parent_slug: str | None = None
) -> httpx.Response:
    body: dict[str, object] = {"slug": slug, "title": title}
    if parent_slug is not None:
        body["parent_slug"] = parent_slug
    return await client.post("/api/pages", json=body)


# ---------------------------------------------------------------- auth


@pytest.mark.asyncio
async def test_rename_requires_auth(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.post("/api/pages/about/rename", json={"new_slug": "about-us"})
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_rename_author_cannot_rename_anothers_page(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """ADR-0027 — the ownership carve-out applies to rename exactly like PUT."""
    owner = await make_role_client(db_session, "author", "owner-rn@test.local")
    async with owner as client:
        assert (await _create(client, "mine", "Mine")).status_code == 201

    other = await make_role_client(db_session, "author", "other-rn@test.local")
    async with other as client:
        resp = await client.post("/api/pages/mine/rename", json={"new_slug": "mine-2"})
    assert resp.status_code == 403


# ---------------------------------------------------------------- happy path (leaf)


@pytest.mark.asyncio
async def test_rename_leaf_happy_path(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        assert (await _create(client, "about", "About")).status_code == 201
        resp = await client.post("/api/pages/about/rename", json={"new_slug": "about-us"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["page"]["slug"] == "about-us"
    assert body["page"]["title"] == "About"  # rename touches nothing else
    assert body["redirects_created"] == [{"old_path": "/about", "new_path": "/about-us"}]


@pytest.mark.asyncio
async def test_rename_new_slug_resolves_old_gone(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "about", "About")
        await client.post("/api/pages/about/rename", json={"new_slug": "about-us"})
        # New pages are drafts (D-03) — a plain GET 404s without ?preview=1, even
        # for an authenticated caller. Not a rename concern; matches every other
        # draft-read idiom in this suite (e.g. test_meta_description_round_trips).
        new_get = await client.get("/api/pages/about-us?preview=1")
        old_get = await client.get("/api/pages/about")
    assert new_get.status_code == 200
    assert old_get.status_code == 404


@pytest.mark.asyncio
async def test_rename_creates_a_working_redirect(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    async with admin_client as client:
        await _create(client, "about", "About")
        await client.post("/api/pages/about/rename", json={"new_slug": "about-us"})
    async with anon_client as client:
        resp = await client.get("/api/redirects/resolve", params={"path": "/about"})
    assert resp.status_code == 200
    assert resp.json()["new_path"] == "/about-us"


# ---------------------------------------------------------------- pillar cascade


@pytest.mark.asyncio
async def test_rename_pillar_cascades_child_redirects_in_order(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        assert (await _create(client, "services", "Services")).status_code == 201
        assert (
            await _create(client, "web", "Web", parent_slug="services")
        ).status_code == 201
        assert (
            await _create(client, "seo", "SEO", parent_slug="services")
        ).status_code == 201
        resp = await client.post(
            "/api/pages/services/rename", json={"new_slug": "solutions"}
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["page"]["slug"] == "solutions"
    # Self first, then children in sort_order (creation order here: web, seo).
    assert body["redirects_created"] == [
        {"old_path": "/services", "new_path": "/solutions"},
        {"old_path": "/services/web", "new_path": "/solutions/web"},
        {"old_path": "/services/seo", "new_path": "/solutions/seo"},
    ]


@pytest.mark.asyncio
async def test_rename_pillar_children_reachable_at_new_parent_path(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        await client.post("/api/pages/services/rename", json={"new_slug": "solutions"})
        child_at_new = await client.get("/api/pages/solutions/web?preview=1")  # draft, D-03
        child_at_old = await client.get("/api/pages/services/web")
    assert child_at_new.status_code == 200
    assert child_at_old.status_code == 404


@pytest.mark.asyncio
async def test_rename_child_leaves_parent_and_siblings_untouched(
    admin_client: httpx.AsyncClient,
) -> None:
    """Renaming a child cascades ONLY its own redirect — a child has no children."""
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "web", "Web", parent_slug="services")
        await _create(client, "seo", "SEO", parent_slug="services")
        resp = await client.post(
            "/api/pages/services/web/rename", json={"new_slug": "web-design"}
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["page"]["slug"] == "web-design"
    assert body["page"]["parent_slug"] == "services"
    assert body["redirects_created"] == [
        {"old_path": "/services/web", "new_path": "/services/web-design"}
    ]


# ---------------------------------------------------------------- rejections


@pytest.mark.asyncio
async def test_rename_unknown_slug_404(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post("/api/pages/no-such/rename", json={"new_slug": "x"})
    assert resp.status_code == 404
    assert resp.json() == _envelope("NOT_FOUND")


@pytest.mark.asyncio
async def test_rename_to_own_current_slug_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "about", "About")
        resp = await client.post("/api/pages/about/rename", json={"new_slug": "about"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_rename_collision_with_sibling_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "about", "About")
        await _create(client, "team", "Team")
        resp = await client.post("/api/pages/about/rename", json={"new_slug": "team"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_rename_collision_only_within_sibling_group(
    admin_client: httpx.AsyncClient,
) -> None:
    """A top-level slug and a child slug under a DIFFERENT parent don't collide
    (composite-slug uniqueness, UPM-01) — mirrors create's same-shape rule."""
    async with admin_client as client:
        await _create(client, "services", "Services")
        await _create(client, "about", "About")
        await _create(client, "team", "Team-svc", parent_slug="services")
        resp = await client.post("/api/pages/about/rename", json={"new_slug": "team"})
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_rename_reserved_slug_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "about", "About")
        resp = await client.post("/api/pages/about/rename", json={"new_slug": "workbench"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_rename_bad_slug_shape_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _create(client, "about", "About")
        resp = await client.post("/api/pages/about/rename", json={"new_slug": "-bad"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_rename_home_rejected_409(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post("/api/pages/home/rename", json={"new_slug": "start"})
    assert resp.status_code == 409
    assert resp.json() == _envelope("HOME_PAGE_PROTECTED")


# ---------------------------------------------------------------- atomicity (fault injection)


@pytest.mark.asyncio
async def test_rename_conflict_leaves_slug_and_redirects_unchanged(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """A conflict discovered on the SECOND redirect of a cascade (the child's) must
    not leave the FIRST (the parent's, already `session.add()`ed earlier in the
    same loop) persisted, and must not leave the parent's slug changed either.

    Proven with a real pre-existing redirect row and a real HTTP round trip — the
    conflict is DATA, not a mock — and verified by reading the DB fresh afterward,
    exercising the actual `get_session` rollback-on-exception path (core/db.py),
    not a code-level "undo" written for this test.
    """
    async with admin_client as client:
        assert (await _create(client, "services", "Services")).status_code == 201
        assert (
            await _create(client, "web", "Web", parent_slug="services")
        ).status_code == 201

        # A pre-existing manual redirect whose OLD_PATH is exactly the child's
        # post-rename address ("/solutions/web") — so when the cascade tries to
        # write /services/web -> /solutions/web, that new_path is itself a
        # redirected old_path: a forward chain, rejected by
        # core.redirects.apply_redirect_rules. The PARENT's own rule
        # (/services -> /solutions) has no such conflict, so it is the one that
        # must be proven rolled back, not merely absent.
        decoy = Redirect(old_path="/solutions/web", new_path="/somewhere-else")
        db_session.add(decoy)
        await db_session.commit()

        resp = await client.post(
            "/api/pages/services/rename", json={"new_slug": "solutions"}
        )
        assert resp.status_code == 409
        assert resp.json()["error"]["code"] == "REDIRECT_CONFLICT"

        # And the site still resolves the page at its ORIGINAL address — the
        # rename genuinely did not happen, not merely "the response said it
        # failed". (Draft page — ?preview=1, D-03; same client, same session.)
        still_there = await client.get("/api/pages/services?preview=1")
        assert still_there.status_code == 200

    # The parent's slug is UNCHANGED — the rollback undid the in-session mutation.
    page = (
        await db_session.execute(select(Page).where(Page.slug == "services"))
    ).scalar_one_or_none()
    assert page is not None
    renamed = (
        await db_session.execute(select(Page).where(Page.slug == "solutions"))
    ).scalar_one_or_none()
    assert renamed is None

    # The parent's redirect — added to the session BEFORE the child's rule was
    # even evaluated — did not survive the rollback either.
    parent_redirect = (
        await db_session.execute(select(Redirect).where(Redirect.old_path == "/services"))
    ).scalar_one_or_none()
    assert parent_redirect is None

    # The pre-existing decoy rule is untouched.
    still_decoy = (
        await db_session.execute(
            select(Redirect).where(Redirect.old_path == "/solutions/web")
        )
    ).scalar_one()
    assert still_decoy.new_path == "/somewhere-else"


# BACKLOG-0292 — a CHILD page can't take a reserved slug either, on create or on rename. Its
# editor is /workbench/<slug> like any page's, so `content` under a pillar would be shadowed by
# the Content tab. The schema always checked every slug; its docstring said children were
# exempt, and no test covered a child until now.
@pytest.mark.parametrize("reserved", ["content", "commerce", "site-galleries"])
@pytest.mark.asyncio
async def test_child_cannot_take_a_reserved_slug(
    admin_client: httpx.AsyncClient, reserved: str
) -> None:
    async with admin_client as client:
        assert (await _create(client, "work", "Work")).status_code == 201
        created = await _create(client, reserved, "X", parent_slug="work")
        assert created.status_code == 422
        assert reserved in created.text
        assert (await _create(client, "album", "Album", parent_slug="work")).status_code == 201
        renamed = await client.post("/api/pages/work/album/rename", json={"new_slug": reserved})
    assert renamed.status_code == 422
    assert reserved in renamed.text
