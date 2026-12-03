"""A module pillar (e.g. /blog, /shop) owns its child pages' ADMIN surface — ADR-0047.

Its children (e.g. blog posts) are core pages (ADR-0039/0044), authored and
managed inside the module's own console (its pillar tab), NOT created as loose pages in
the global tree. So the generic `+Page` create/reparent flow no longer targets a module
pillar: a flagless create/reparent naming one as parent is refused 422
`MODULE_PILLAR_PARENT` — the belt-and-braces backstop (AC-MA1.04) behind the picker's UI
exclusion (AC-MA1.03). The module console opts past the create backstop with the generic
`under_module_pillar` flag, then fills the module's own extension.

This SUPERSEDES BLOG-02b's earlier contract (a module pillar being a freely-parentable
target for the generic flow). Under ADR-0047 the module owns the create path, so:
  - a child created via the CONSOLE opt-in (`under_module_pillar: true`) then saved /
    published / deleted still succeeds exactly as under an ordinary pillar (idempotent —
    keeping its own pillar is never a reparent);
  - a flagless generic create under a module pillar is refused;
  - MOVING an existing page onto a module pillar is refused (there is no console reparent).
The specific-error follow-ups (DUPLICATE_SLUG / UNKNOWN_PARENT / ONE_LEVEL_VIOLATION) are
unchanged — they still fire on the paths that don't involve a module-pillar destination.

Root cause of the ORIGINAL BLOG-02b bug was the React editor dropping module pillars from
its Placement select; ADR-0047 makes that exclusion the intended, backstopped behaviour.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

import httpx
import pytest

pytestmark = pytest.mark.usefixtures("seed_home")


def _blocks() -> list[dict[str, object]]:
    """A complete Section (one h2, one non-empty p) — clears the publish gate."""
    return [
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "Hello"}]},
            "content": [{"type": "p", "inlines": [{"text": "A first blog post."}]}],
        }
    ]


def _child_put(parent: str, *, status: str | None = None) -> dict[str, object]:
    """The React editor's blocks-mode PUT for a child (editor.$slug.tsx action)."""
    body: dict[str, object] = {
        "title": "First Post",
        "html": "",
        "js": "",
        "scss": "",
        "parent_slug": parent,
        "nav_area": "header",
        "content_mode": "blocks",
        "blocks": _blocks(),
        "layout": "child",
        "hero_layout": "simple_text",
        "hero_media_id": None,
        "search_phrase": None,
        "meta_description": None,
        "tag_slugs": [],
        "feeds": [],
        "galleries": [],
    }
    if status is not None:
        body["status"] = status
    return body


@pytest.fixture(autouse=True)
def _install_blog(monkeypatch: pytest.MonkeyPatch) -> None:
    """Pretend the 'blog' module is vendored in (the scaffold-generated registry does
    this in a real --module blog instance)."""
    monkeypatch.setattr("routers._pages._common.is_module_installed", lambda k: k == "blog")


async def _make_module_pillar(client: httpx.AsyncClient, slug: str = "blog") -> None:
    r = await client.post(
        "/api/pages",
        json={"slug": slug, "title": slug.title(), "page_mode": "module", "module_key": "blog"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["page_mode"] == "module"


async def _make_normal_pillar(client: httpx.AsyncClient, slug: str) -> None:
    r = await client.post("/api/pages", json={"slug": slug, "title": slug.title()})
    assert r.status_code == 201, r.text


# ---- The matrix: module-parent (console opt-in) vs normal-parent × lifecycle ----


@pytest.mark.parametrize(
    ("pillar", "make", "is_module"),
    [("blog", _make_module_pillar, True), ("guides", _make_normal_pillar, False)],
    ids=["module-pillar", "normal-pillar"],
)
async def test_child_full_lifecycle_succeeds(
    admin_client: httpx.AsyncClient,
    pillar: str,
    make: Callable[[httpx.AsyncClient, str], Awaitable[None]],
    is_module: bool,
) -> None:
    """create → save → publish → delete a child under BOTH a module pillar (via the
    console opt-in) and an ordinary pillar. Every step is a 2xx: once the child exists,
    save/publish/delete keep its own pillar (idempotent) and never re-trip the backstop."""
    async with admin_client as client:
        await make(client, pillar)

        create_body: dict[str, object] = {"slug": "post", "title": "Post", "parent_slug": pillar}
        if is_module:
            # The module console's +Post/+Product path (ADR-0047 §2): the ONLY sanctioned
            # way to place a child under a module pillar.
            create_body["under_module_pillar"] = True
        created = await client.post("/api/pages", json=create_body)
        assert created.status_code == 201, created.text
        assert created.json()["parent_slug"] == pillar

        saved = await client.put(f"/api/pages/{pillar}/post", json=_child_put(pillar))
        assert saved.status_code == 200, saved.text
        assert saved.json()["parent_slug"] == pillar
        assert saved.json()["status"] == "draft"

        published = await client.put(
            f"/api/pages/{pillar}/post", json=_child_put(pillar, status="published")
        )
        assert published.status_code == 200, published.text
        assert published.json()["status"] == "published"
        assert published.json()["parent_slug"] == pillar

        deleted = await client.delete(f"/api/pages/{pillar}/post")
        assert deleted.status_code == 204, deleted.text


async def test_module_pillar_survives_child_crud(admin_client: httpx.AsyncClient) -> None:
    """The mount-point invariant: authoring children under /blog never mutates the
    pillar's own module identity — it stays page_mode='module', module_key='blog'."""
    async with admin_client as client:
        await _make_module_pillar(client, "blog")
        await client.post(
            "/api/pages",
            json={
                "slug": "post",
                "title": "Post",
                "parent_slug": "blog",
                "under_module_pillar": True,
            },
        )
        await client.put("/api/pages/blog/post", json=_child_put("blog", status="published"))

        # draft pillar → preview (D-03)
        pillar = (await client.get("/api/pages/blog?preview=1")).json()
        assert pillar["page_mode"] == "module"
        assert pillar["module_key"] == "blog"
        # The pillar lists its published child (UPM-01) — proof it really parents it.
        assert [c["slug"] for c in pillar["children"]] == ["post"]


# ---- ADR-0047 §1 backstop (AC-MA1.04): generic create/reparent onto a module pillar ----


async def test_generic_create_under_module_pillar_is_refused(
    admin_client: httpx.AsyncClient,
) -> None:
    """A flagless generic create (what the `+Page` picker would send) naming a module
    pillar as parent is refused 422 MODULE_PILLAR_PARENT — the belt-and-braces backstop
    behind the picker's UI exclusion. A plain page cannot become a module child."""
    async with admin_client as client:
        await _make_module_pillar(client, "blog")
        resp = await client.post(
            "/api/pages", json={"slug": "sneaky", "title": "Sneaky", "parent_slug": "blog"}
        )
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"]["code"] == "MODULE_PILLAR_PARENT"


async def test_console_create_under_module_pillar_succeeds(
    admin_client: httpx.AsyncClient,
) -> None:
    """The console opt-in (`under_module_pillar: true`) is the sanctioned path — it
    creates the child under the module pillar (ADR-0047 §2)."""
    async with admin_client as client:
        await _make_module_pillar(client, "blog")
        resp = await client.post(
            "/api/pages",
            json={
                "slug": "post",
                "title": "Post",
                "parent_slug": "blog",
                "under_module_pillar": True,
            },
        )
    assert resp.status_code == 201, resp.text
    assert resp.json()["parent_slug"] == "blog"


async def test_reparent_onto_module_pillar_is_refused(
    admin_client: httpx.AsyncClient,
) -> None:
    """MOVING an existing top-level page onto a module pillar is refused 422
    MODULE_PILLAR_PARENT (ADR-0047 §1). There is no console reparent — the console
    CREATES its items — so nothing legitimately moves a page onto a module pillar.
    (Inverts the pre-ADR-0047 BLOG-02b contract that allowed it.)"""
    async with admin_client as client:
        await _make_module_pillar(client, "blog")
        await client.post("/api/pages", json={"slug": "stray", "title": "Stray"})
        resp = await client.put(
            "/api/pages/stray",
            json={"title": "Stray", "html": "", "js": "", "scss": "", "parent_slug": "blog"},
        )
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"]["code"] == "MODULE_PILLAR_PARENT"


# ---- Honest-error (DOD-5): non-module reparent failures stay SPECIFIC, not opaque -----


async def test_promote_off_module_pillar_slug_collision_is_duplicate_slug(
    admin_client: httpx.AsyncClient,
) -> None:
    """A /blog child (created via the console opt-in) re-pointed to top-level whose slug
    already exists there returns the SPECIFIC `DUPLICATE_SLUG` (the module-pillar backstop
    does not fire — the destination is top-level, not a module pillar)."""
    async with admin_client as client:
        await _make_module_pillar(client, "blog")
        await client.post("/api/pages", json={"slug": "news", "title": "News (top-level)"})
        await client.post(
            "/api/pages",
            json={
                "slug": "news",
                "title": "News (post)",
                "parent_slug": "blog",
                "under_module_pillar": True,
            },
        )
        # Promote the child to top-level, where 'news' already exists.
        body = _child_put("blog")
        body["parent_slug"] = None
        resp = await client.put("/api/pages/blog/news", json=body)
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "DUPLICATE_SLUG"


async def test_reparent_unknown_parent_is_specific(admin_client: httpx.AsyncClient) -> None:
    """Re-pointing a child at a non-existent parent → `UNKNOWN_PARENT` (not generic)."""
    async with admin_client as client:
        await _make_module_pillar(client, "blog")
        await client.post(
            "/api/pages",
            json={
                "slug": "post",
                "title": "Post",
                "parent_slug": "blog",
                "under_module_pillar": True,
            },
        )
        body = _child_put("blog")
        body["parent_slug"] = "no-such-pillar"
        resp = await client.put("/api/pages/blog/post", json=body)
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "UNKNOWN_PARENT"


async def test_reparent_under_a_child_is_one_level_violation(
    admin_client: httpx.AsyncClient,
) -> None:
    """A pillar that has children cannot be demoted under another page → the specific
    `ONE_LEVEL_VIOLATION` (was opaque generic)."""
    async with admin_client as client:
        await _make_normal_pillar(client, "services")
        await _make_normal_pillar(client, "about")
        await client.post(
            "/api/pages", json={"slug": "web", "title": "Web", "parent_slug": "services"}
        )
        # 'services' now has a child; try to place 'services' under 'about'.
        resp = await client.put(
            "/api/pages/services",
            json={"title": "Services", "html": "", "js": "", "scss": "", "parent_slug": "about"},
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ONE_LEVEL_VIOLATION"


# ---- The module pillar that lives in the FOOTER (ADR-0074) ----------------------
#
# `_make_module_pillar` above builds its pillar with the default `nav_area`, which is
# 'header'. THE REAL BLOG PILLAR IS NOT: `modules/blog/backend/seed.py` declares
# `nav_area="footer"` explicitly and says why (ADR-0074 — a header slot is scarce and
# blog is a utility destination). So the whole matrix above proved the module-parent
# contract against a shape the shipped blog module never has.
#
# That mattered the moment "a child may only hang off a pillar" arrived (2026-09-11):
# 'pillar' means top-level AND header, the blog pillar is top-level AND footer, and
# every +Post in every blog instance would have been refused 422 PARENT_NOT_PILLAR.
# A module pillar answers to its module's placement, not to the header rule.


async def _make_footer_module_pillar(client: httpx.AsyncClient, slug: str = "blog") -> None:
    """The pillar the blog module actually seeds: page_mode='module' AND nav_area='footer'."""
    r = await client.post(
        "/api/pages",
        json={
            "slug": slug,
            "title": slug.title(),
            "page_mode": "module",
            "module_key": "blog",
            "nav_area": "footer",
        },
    )
    assert r.status_code == 201, r.text
    assert r.json()["nav_area"] == "footer"


async def test_console_child_under_a_footer_module_pillar_is_allowed(
    admin_client: httpx.AsyncClient,
) -> None:
    """+Post under the blog module's FOOTER pillar still works — the header-pillar rule
    stands down for a module pillar, whose placement is the module's decision."""
    async with admin_client as client:
        await _make_footer_module_pillar(client, "blog")
        created = await client.post(
            "/api/pages",
            json={
                "slug": "post",
                "title": "Post",
                "parent_slug": "blog",
                "under_module_pillar": True,
            },
        )
        assert created.status_code == 201, created.text
        assert created.json()["parent_slug"] == "blog"

        # And the rest of the lifecycle, because a create that succeeds and a save that
        # 422s is the same outage one step later.
        saved = await client.put("/api/pages/blog/post", json=_child_put("blog"))
        assert saved.status_code == 200, saved.text


async def test_flagless_child_under_a_footer_module_pillar_still_says_module(
    admin_client: httpx.AsyncClient,
) -> None:
    """A generic +Page naming the footer blog pillar is still refused — and with the
    MODULE_PILLAR_PARENT message, not the pillar one. The operator's next move is
    'use the blog console', not 'pick a header pillar'."""
    async with admin_client as client:
        await _make_footer_module_pillar(client, "blog")
        resp = await client.post(
            "/api/pages", json={"slug": "loose", "title": "Loose", "parent_slug": "blog"}
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "MODULE_PILLAR_PARENT"
