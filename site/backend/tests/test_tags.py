"""Tests for UPM-02 — tags: model, CRUD, usage_count, and page assignment.

Test names map to the AC-UPM02.* acceptance criteria. All behavioral (the
tag tables round-trip cleanly through SQLite, and tag slug IS globally unique
so `unique=True` enforces honestly on both backends). The Postgres-only bits
(CASCADE on the join, the usage_count aggregate, the tags trigger) were verified
end-to-end against a live throwaway Postgres during implementation; the CASCADE
behavior is additionally guaranteed at the app layer (the delete endpoint clears
join rows explicitly), which is what the SQLite path exercises here.
"""

from __future__ import annotations

import httpx
import pytest

from core.errors import _DEFAULT_MESSAGES

pytestmark = pytest.mark.usefixtures("seed_home")


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


def _anon() -> httpx.AsyncClient:
    """A fresh, cookie-less client against the same app — a genuine anonymous caller.

    Minted per use (not the single-instance `anon_client` fixture) for tests that
    interleave several public reads with admin writes and would otherwise try to
    reopen a closed fixture client. The app's `get_session` override is installed by
    `_override_get_session_dep`, so callers must depend on that fixture (directly or
    via admin_client/anon_client) for these to hit the test DB."""
    from main import app

    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    )


async def _mk_tag(client: httpx.AsyncClient, slug: str, name: str = "T", color: str | None = None):
    body: dict[str, object] = {"slug": slug, "name": name}
    if color is not None:
        body["color"] = color
    return await client.post("/api/tags", json=body)


async def _mk_page(client: httpx.AsyncClient, slug: str, tag_slugs=None):
    body: dict[str, object] = {"slug": slug, "title": slug.title()}
    if tag_slugs is not None:
        body["tag_slugs"] = tag_slugs
    return await client.post("/api/pages", json=body)


async def _publish(client: httpx.AsyncClient, slug: str) -> httpx.Response:
    """PUT a page to published. New pages are created `draft` (ADR-0011), and the tag
    hub is a public surface that shows PUBLISHED pages only — so a hub test that wants
    a page to APPEAR must publish it first. html is empty because a Blocks-mode page
    (the create default) treats html as the system render cache, not source, and an
    empty stack has no incomplete Section, so the publish gate passes."""
    return await client.put(
        f"/api/pages/{slug}",
        json={"title": slug.title(), "html": "", "js": "", "scss": "", "status": "published"},
    )


async def _mk_published_page(
    client: httpx.AsyncClient, slug: str, tag_slugs=None
) -> None:
    """Create a page AND publish it — the common tag-hub setup now that the hub is
    published-only. Asserts both legs so a setup failure surfaces as itself, not as a
    confusing downstream 404."""
    created = await _mk_page(client, slug, tag_slugs=tag_slugs)
    assert created.status_code == 201, created.json()
    pub = await _publish(client, slug)
    assert pub.status_code == 200, pub.json()


# ---- AC-UPM02.04 — create ------------------------------------------------


async def test_create_tag_requires_admin(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await _mk_tag(client, "web", "Web")
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")


async def test_create_tag_happy_path(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await _mk_tag(client, "web-design", "Web Design", color="#3D2A6E")
    assert resp.status_code == 201
    body = resp.json()
    assert body["slug"] == "web-design"
    assert body["color"] == "#3D2A6E"
    assert body["usage_count"] == 0


async def test_create_tag_duplicate_slug_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        assert (await _mk_tag(client, "web", "Web")).status_code == 201
        resp = await _mk_tag(client, "web", "Web2")
    assert resp.status_code == 422


async def test_create_tag_bad_slug_shape_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await _mk_tag(client, "Web Design", "X")
    assert resp.status_code == 422


# ---- AC-UPM02.03 — list with usage_count ----------------------------------


async def test_list_tags_public_with_usage_count(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    async with admin_client as client:
        await _mk_tag(client, "alpha", "Alpha")
        await _mk_tag(client, "beta", "Beta")
        await _mk_page(client, "p1", tag_slugs=["alpha", "beta"])
        await _mk_page(client, "p2", tag_slugs=["alpha"])
    async with anon_client as client:  # list is public
        resp = await client.get("/api/tags")
    assert resp.status_code == 200
    counts = {t["slug"]: t["usage_count"] for t in resp.json()}
    assert counts == {"alpha": 2, "beta": 1}
    # ordered by name
    assert [t["slug"] for t in resp.json()] == ["alpha", "beta"]


# ---- AC-UPM02.05 — update (name + color; slug immutable) ------------------


async def test_update_tag_name_and_color(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _mk_tag(client, "web", "Web", color="#111111")
        resp = await client.put("/api/tags/web", json={"name": "Web Dev", "color": "#222222"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "Web Dev"
    assert resp.json()["color"] == "#222222"
    assert resp.json()["slug"] == "web"  # unchanged


async def test_update_tag_description_is_set_kept_and_cleared(
    admin_client: httpx.AsyncClient,
) -> None:
    """BACKLOG-0207 — sent sets it; OMITTED keeps it (a client that predates the field PUTs
    name + color only and must not erase it); an explicit null clears it."""
    async with admin_client as client:
        await _mk_tag(client, "podcast", "Podcast")
        set_ = await client.put(
            "/api/tags/podcast", json={"name": "Podcast", "description": "Every episode."}
        )
        kept = await client.put("/api/tags/podcast", json={"name": "Podcast", "color": "#222222"})
        cleared = await client.put(
            "/api/tags/podcast", json={"name": "Podcast", "description": None}
        )
    assert set_.json()["description"] == "Every episode."
    assert kept.json()["description"] == "Every episode."
    assert kept.json()["color"] == "#222222"
    assert cleared.json()["description"] is None


async def test_feature_layout_reads_false_when_never_set(admin_client: httpx.AsyncClient) -> None:
    """BACKLOG-0403 — a tag created without the flag stores NULL (ADR-0109) and the API reads
    it as a plain false on create, list and a page's embedded briefs: never a null-vs-false
    ambiguity a renderer has to resolve."""
    async with admin_client as client:
        created = await _mk_tag(client, "events", "Events")
        listing = await client.get("/api/tags")
        page = await _mk_page(client, "spring-fair", tag_slugs=["events"])
    assert created.json()["feature_layout"] is False
    assert [t["feature_layout"] for t in listing.json()] == [False]
    assert page.json()["tags"][0]["feature_layout"] is False


async def test_feature_layout_set_on_create_rides_into_page_tags(
    admin_client: httpx.AsyncClient,
) -> None:
    """BACKLOG-0403 — a flagged tag says so on create, and a page carrying it sees the flag in
    PageRead.tags (the brief the post render and the editor both read)."""
    async with admin_client as client:
        created = await client.post(
            "/api/tags", json={"slug": "podcast", "name": "Podcast", "feature_layout": True}
        )
        page = await _mk_page(client, "episode-1", tag_slugs=["podcast"])
        fetched = await client.get("/api/pages/episode-1?preview=1")  # a draft read
    assert created.status_code == 201
    assert created.json()["feature_layout"] is True
    assert page.json()["tags"] == [
        {
            "slug": "podcast",
            "name": "Podcast",
            "color": None,
            "feature_layout": True,
            "feature_lightbox": True,
            "feature_variant": "text-led",
        }
    ]
    assert fetched.json()["tags"][0]["feature_layout"] is True


async def test_update_tag_feature_layout_is_set_kept_and_cleared(
    admin_client: httpx.AsyncClient,
) -> None:
    """BACKLOG-0403 — PATCH-like, exactly as description is: sent sets it; OMITTED keeps it (a
    v1.0.8 client PUTs name + color only and must not unflag the podcast tag); false or null
    clears it, and null reads back as false."""
    async with admin_client as client:
        await _mk_tag(client, "botanicals", "Botanicals")
        set_ = await client.put(
            "/api/tags/botanicals", json={"name": "Botanicals", "feature_layout": True}
        )
        kept = await client.put(
            "/api/tags/botanicals", json={"name": "Botanicals", "color": "#222222"}
        )
        off = await client.put(
            "/api/tags/botanicals", json={"name": "Botanicals", "feature_layout": False}
        )
        await client.put(
            "/api/tags/botanicals", json={"name": "Botanicals", "feature_layout": True}
        )
        nulled = await client.put(
            "/api/tags/botanicals", json={"name": "Botanicals", "feature_layout": None}
        )
    assert set_.json()["feature_layout"] is True
    assert kept.json()["feature_layout"] is True
    assert kept.json()["color"] == "#222222"
    assert off.json()["feature_layout"] is False
    assert nulled.status_code == 200
    assert nulled.json()["feature_layout"] is False


async def test_feature_lightbox_is_on_when_never_set(admin_client: httpx.AsyncClient) -> None:
    """BACKLOG-0503 — the cover lightbox is ON by default: a tag created without the setting
    stores NULL (ADR-0109) and reads true on create, list, a page's briefs and the tag's own
    page listing. Only an explicit false turns it off."""
    async with admin_client as client:
        created = await client.post(
            "/api/tags", json={"slug": "pieces", "name": "Pieces", "feature_layout": True}
        )
        listing = await client.get("/api/tags")
        page = await _mk_page(client, "a-ring", tag_slugs=["pieces"])
        await _mk_published_page(client, "a-band", tag_slugs=["pieces"])  # the hub needs one
        hub = await client.get("/api/tags/pieces/pages")
        off = await client.post(
            "/api/tags",
            json={
                "slug": "notes",
                "name": "Notes",
                "feature_layout": True,
                "feature_lightbox": False,
            },
        )
    assert created.json()["feature_lightbox"] is True
    assert [t["feature_lightbox"] for t in listing.json()] == [True]
    assert page.json()["tags"][0]["feature_lightbox"] is True
    assert hub.json()["tag"]["feature_lightbox"] is True
    assert off.status_code == 201
    assert off.json()["feature_lightbox"] is False


async def test_update_tag_feature_lightbox_is_set_kept_and_nulled_back_on(
    admin_client: httpx.AsyncClient,
) -> None:
    """BACKLOG-0503 — PATCH-like, as feature_layout is: false turns it off; an update that
    omits it (an older workbench) keeps it off; null puts it back to the default, on."""
    async with admin_client as client:
        await client.post(
            "/api/tags", json={"slug": "pieces", "name": "Pieces", "feature_layout": True}
        )
        off = await client.put(
            "/api/tags/pieces", json={"name": "Pieces", "feature_lightbox": False}
        )
        kept = await client.put("/api/tags/pieces", json={"name": "Pieces", "color": "#222222"})
        page = await _mk_page(client, "a-ring", tag_slugs=["pieces"])
        nulled = await client.put(
            "/api/tags/pieces", json={"name": "Pieces", "feature_lightbox": None}
        )
    assert off.json()["feature_lightbox"] is False
    assert kept.json()["feature_lightbox"] is False
    assert kept.json()["feature_layout"] is True
    assert page.json()["tags"][0]["feature_lightbox"] is False
    assert nulled.json()["feature_lightbox"] is True


async def test_feature_variant_reads_text_led_until_set_and_rides_into_page_tags(
    admin_client: httpx.AsyncClient,
) -> None:
    """BACKLOG-0505 — a never-set tag reads `text-led` (today's fold); `image-led` set on create
    reaches the page's briefs; an update that omits it keeps it; null puts it back to
    text-led; a value outside the two is refused."""
    async with admin_client as client:
        plain = await client.post(
            "/api/tags", json={"slug": "notes", "name": "Notes", "feature_layout": True}
        )
        led = await client.post(
            "/api/tags",
            json={
                "slug": "pieces",
                "name": "Pieces",
                "feature_layout": True,
                "feature_variant": "image-led",
            },
        )
        page = await _mk_page(client, "a-ring", tag_slugs=["pieces"])
        kept = await client.put("/api/tags/pieces", json={"name": "Pieces"})
        nulled = await client.put(
            "/api/tags/pieces", json={"name": "Pieces", "feature_variant": None}
        )
        bad = await client.put(
            "/api/tags/pieces", json={"name": "Pieces", "feature_variant": "sideways"}
        )
    assert plain.json()["feature_variant"] == "text-led"
    assert led.json()["feature_variant"] == "image-led"
    assert page.json()["tags"][0]["feature_variant"] == "image-led"
    assert kept.json()["feature_variant"] == "image-led"
    assert nulled.json()["feature_variant"] == "text-led"
    assert bad.status_code == 422


async def test_update_tag_slug_is_immutable(admin_client: httpx.AsyncClient) -> None:
    """A stray `slug` in the body is ignored (TagUpdate has no slug field)."""
    async with admin_client as client:
        await _mk_tag(client, "web", "Web")
        resp = await client.put("/api/tags/web", json={"name": "Web", "slug": "hacked"})
        listing = await client.get("/api/tags")
    assert resp.status_code == 200
    assert resp.json()["slug"] == "web"
    assert {t["slug"] for t in listing.json()} == {"web"}


async def test_update_tag_404(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.put("/api/tags/ghost", json={"name": "Ghost"})
    assert resp.status_code == 404


# ---- AC-UPM02.06 — delete detaches; pages survive -------------------------


async def test_delete_tag_detaches_and_pages_survive(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _mk_tag(client, "web", "Web")
        await _mk_page(client, "p1", tag_slugs=["web"])
        delete = await client.delete("/api/tags/web")
        page = await client.get("/api/pages/p1?preview=1")  # draft read → preview (D-03)
        tags = await client.get("/api/tags")
    assert delete.status_code == 204
    assert page.status_code == 200  # page survived
    assert page.json()["tags"] == []  # association gone
    assert tags.json() == []  # tag gone


async def test_delete_tag_404(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.delete("/api/tags/ghost")
    assert resp.status_code == 404


# ---- AC-UPM02.07 — page assignment (set-reconciliation) -------------------


async def test_page_create_with_tags(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _mk_tag(client, "a", "A")
        await _mk_tag(client, "b", "B")
        resp = await _mk_page(client, "p1", tag_slugs=["a", "b"])
    assert resp.status_code == 201
    assert {t["slug"] for t in resp.json()["tags"]} == {"a", "b"}


async def test_page_create_unknown_tag_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await _mk_page(client, "p1", tag_slugs=["ghost"])
    assert resp.status_code == 422


async def test_page_update_reconciles_to_set(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        for s in ("a", "b", "c"):
            await _mk_tag(client, s, s.upper())
        await _mk_page(client, "p1", tag_slugs=["a", "b"])
        resp = await client.put(
            "/api/pages/p1",
            json={"title": "P1", "html": "", "js": "", "scss": "", "tag_slugs": ["b", "c"]},
        )
    assert resp.status_code == 200
    assert {t["slug"] for t in resp.json()["tags"]} == {"b", "c"}  # a detached, c attached


async def test_page_update_empty_list_clears_tags(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _mk_tag(client, "a", "A")
        await _mk_page(client, "p1", tag_slugs=["a"])
        resp = await client.put(
            "/api/pages/p1",
            json={"title": "P1", "html": "", "js": "", "scss": "", "tag_slugs": []},
        )
    assert resp.status_code == 200
    assert resp.json()["tags"] == []


async def test_page_update_omitting_tags_leaves_them(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _mk_tag(client, "a", "A")
        await _mk_page(client, "p1", tag_slugs=["a"])
        # no tag_slugs key → tags untouched. content_mode='code' pins the html/Code
        # surface: migration 0015 made 'blocks' the new-page default, where a non-empty
        # html-as-source 422s (AC-7); this test edits the html buffer, a Code-mode op.
        resp = await client.put(
            "/api/pages/p1",
            json={"title": "P1 edited", "html": "x", "js": "", "scss": "", "content_mode": "code"},
        )
    assert resp.status_code == 200
    assert {t["slug"] for t in resp.json()["tags"]} == {"a"}


# ---- AC-UPM02.08 — tags in detail, omitted from list ----------------------


async def test_deleting_tagged_page_detaches_join(admin_client: httpx.AsyncClient) -> None:
    """Deleting a page clears its page_tags rows (review F1) — usage_count drops,
    the tag survives. Guards the explicit cleanup in _do_delete (the SQLite path
    has no FK CASCADE to fall back on)."""
    async with admin_client as client:
        await _mk_tag(client, "web", "Web")
        await _mk_page(client, "p1", tag_slugs=["web"])
        await _mk_page(client, "p2", tag_slugs=["web"])
        before = await client.get("/api/tags")
        await client.delete("/api/pages/p1")
        after = await client.get("/api/tags")
    assert {t["slug"]: t["usage_count"] for t in before.json()} == {"web": 2}
    assert {t["slug"]: t["usage_count"] for t in after.json()} == {"web": 1}


async def test_tags_in_detail_omitted_from_list(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _mk_tag(client, "a", "A")
        await _mk_page(client, "p1", tag_slugs=["a"])
        detail = await client.get("/api/pages/p1?preview=1")  # draft read → preview (D-03)
        listing = await client.get("/api/pages")
    assert "tags" in detail.json()
    assert {t["slug"] for t in detail.json()["tags"]} == {"a"}
    # list items are slim — no tags key (BP-3)
    assert all("tags" not in item for item in listing.json())


# ---- Tag hub: GET /api/tags/{slug}/pages + minimum-pages threshold ---------


async def test_tag_pages_lists_pages_with_hierarchical_url(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        await _mk_tag(client, "web", "Web")
        await _mk_published_page(client, "about", tag_slugs=["web"])
        # a child page also tagged, to assert the /parent/child URL. Both parent and
        # child are published so the child's /services/design URL is publicly reachable
        # (a published child under a DRAFT parent 404s — that dead-URL edge is out of
        # scope for this disclosure fix; see the router docstring / carry-forward note).
        await _mk_published_page(client, "services")
        created = await client.post(
            "/api/pages",
            json={
                "slug": "design",
                "title": "Design",
                "parent_slug": "services",
                "tag_slugs": ["web"],
            },
        )
        assert created.status_code == 201, created.json()
        pub = await client.put(
            "/api/pages/services/design",
            json={"title": "Design", "html": "", "js": "", "scss": "", "status": "published"},
        )
        assert pub.status_code == 200, pub.json()
        resp = await client.get("/api/tags/web/pages")
    assert resp.status_code == 200
    body = resp.json()
    assert body["tag"]["slug"] == "web"
    assert {p["url"] for p in body["pages"]} == {"/about", "/services/design"}


async def test_tag_pages_below_minimum_404(admin_client: httpx.AsyncClient) -> None:
    """A tag with fewer than TAG_HUB_MIN_PAGES pages has no hub → 404 (the frontend
    asks the redirect map, then renders an honest 404 — BACKLOG-0202; never a 302 →
    home). With the threshold at 1, a 0-page tag is below it."""
    async with admin_client as client:
        await _mk_tag(client, "lonely", "Lonely")  # created, never assigned
        resp = await client.get("/api/tags/lonely/pages")
    assert resp.status_code == 404
    assert resp.json() == _envelope("NOT_FOUND")


async def test_tag_pages_at_minimum_renders(admin_client: httpx.AsyncClient) -> None:
    """Exactly TAG_HUB_MIN_PAGES (1) PUBLISHED tagged page → the hub renders."""
    async with admin_client as client:
        await _mk_tag(client, "solo", "Solo")
        await _mk_published_page(client, "only-one", tag_slugs=["solo"])
        resp = await client.get("/api/tags/solo/pages")
    assert resp.status_code == 200
    assert len(resp.json()["pages"]) == 1


async def test_tag_pages_unknown_tag_404(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/tags/ghost/pages")
    assert resp.status_code == 404


# ---- BACKLOG-0203 — parent_module_key: a module's tag collection, named by data ----
#
# The frontend's tag route 301s a hub whose every page is a child of one module pillar
# that declares a tag collection (the blog's `/blog?tag=`). It learns the parent's
# module from THIS field, so the backend must state it truthfully for all three shapes:
# a child of a module pillar, a child of an ordinary page, and a top-level page.


async def test_tag_pages_carry_parent_module_key(
    admin_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Pretend the blog module is vendored in, exactly as test_pages_module_parent does —
    # a module pillar can only be created for an installed module.
    monkeypatch.setattr("routers._pages._common.is_module_installed", lambda k: k == "blog")
    async with admin_client as client:
        await _mk_tag(client, "news", "News")
        pillar = await client.post(
            "/api/pages",
            json={"slug": "blog", "title": "Blog", "page_mode": "module", "module_key": "blog"},
        )
        assert pillar.status_code == 201, pillar.json()
        assert (await _publish(client, "blog")).status_code == 200
        # The console's create path — the only sanctioned way under a module pillar.
        post = await client.post(
            "/api/pages",
            json={
                "slug": "hello",
                "title": "Hello",
                "parent_slug": "blog",
                "under_module_pillar": True,
                "tag_slugs": ["news"],
            },
        )
        assert post.status_code == 201, post.json()
        pub = await client.put(
            "/api/pages/blog/hello",
            json={"title": "Hello", "html": "", "js": "", "scss": "", "status": "published"},
        )
        assert pub.status_code == 200, pub.json()
        # An ordinary pillar's child and a top-level page carry the same tag.
        await _mk_published_page(client, "services")
        child = await client.post(
            "/api/pages",
            json={"slug": "design", "title": "Design", "parent_slug": "services",
                  "tag_slugs": ["news"]},
        )
        assert child.status_code == 201, child.json()
        pub = await client.put(
            "/api/pages/services/design",
            json={"title": "Design", "html": "", "js": "", "scss": "", "status": "published"},
        )
        assert pub.status_code == 200, pub.json()
        await _mk_published_page(client, "about", tag_slugs=["news"])
        resp = await client.get("/api/tags/news/pages")
    assert resp.status_code == 200
    by_url = {p["url"]: p for p in resp.json()["pages"]}
    assert by_url["/blog/hello"]["parent_module_key"] == "blog"
    assert by_url["/blog/hello"]["parent_slug"] == "blog"
    # A child of an ordinary page: a parent, but no module.
    assert by_url["/services/design"]["parent_module_key"] is None
    assert by_url["/services/design"]["parent_slug"] == "services"
    # A top-level page has no parent at all.
    assert by_url["/about"]["parent_module_key"] is None
    assert by_url["/about"]["parent_slug"] is None


def test_tag_hub_minimum_is_one() -> None:
    """The starting threshold is 1 (was proposed at 3 in UPM-06). This pins the
    current value so changing it is a deliberate, reviewed edit (John, 2026-06-02)."""
    from routers.tags import TAG_HUB_MIN_PAGES

    assert TAG_HUB_MIN_PAGES == 1


# ---- SEC (2026-07-16) — the tag hub must not leak DRAFT pages to the public ----
#
# get_tag_pages had no status filter: /api/tags/{slug}/pages returned draft page
# titles/slugs/URLs to anonymous callers (confirmed by Orly + Cesar). The published
# `list_tags` counter already excluded drafts; the hub CONTENT missed the filter.
# NOT covered by ADR-0028 — that accepts *authenticated* author-tier draft visibility,
# never anonymous public. The fix is published-only, unconditionally (see the router
# docstring for why this endpoint is deliberately NOT auth-aware like list_pages).


async def test_tag_hub_hides_draft_pages_from_anonymous(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    """AC: a DRAFT page tagged #t is ABSENT from GET /api/tags/t/pages for an anon
    caller, while a published sibling on the same tag is present. This is the leak."""
    async with admin_client as client:
        await _mk_tag(client, "t", "Topic")
        await _mk_published_page(client, "shown", tag_slugs=["t"])
        await _mk_page(client, "secret-draft", tag_slugs=["t"])  # left DRAFT
    async with anon_client as client:
        resp = await client.get("/api/tags/t/pages")
    assert resp.status_code == 200
    slugs = {p["slug"] for p in resp.json()["pages"]}
    assert "shown" in slugs
    assert "secret-draft" not in slugs, "DRAFT page leaked to an anonymous caller"


async def test_tag_hub_of_only_drafts_404s_not_renders_empty(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    """AC: the threshold counts only PUBLISHED pages. A tag whose pages are ALL draft
    falls below TAG_HUB_MIN_PAGES → 404 (the hub does not exist), not a 200 rendering
    an empty hub. Proves the filter is applied BEFORE the count, not after."""
    async with admin_client as client:
        await _mk_tag(client, "hidden", "Hidden")
        await _mk_page(client, "d1", tag_slugs=["hidden"])  # draft
        await _mk_page(client, "d2", tag_slugs=["hidden"])  # draft
        # Admin's own usage_count still sees both (that surface is unchanged)…
        admin_view = await client.get("/api/tags")
    tags = {t["slug"]: t for t in admin_view.json()}
    assert tags["hidden"]["usage_count"] == 2
    assert tags["hidden"]["published_count"] == 0
    # …but the PUBLIC hub, counting only published, is below threshold → 404.
    async with anon_client as client:
        resp = await client.get("/api/tags/hidden/pages")
    assert resp.status_code == 404
    assert resp.json() == _envelope("NOT_FOUND")


async def test_tag_hub_threshold_counts_published_only(
    db_session, _override_get_session_dep: None, monkeypatch
) -> None:
    """AC: 2 published + 1 draft against a threshold of 3 must NOT render (it clears
    threshold only if drafts are miscounted). With the filter applied before the count,
    the published tally is 2 < 3 → 404. Raise the threshold to 3 for this one test so
    the boundary is exercised (default is 1).

    Uses a minted admin (kept open across the whole test) + fresh anonymous clients per
    check, rather than the single-instance admin_client/anon_client fixtures, because the
    assertion interleaves admin writes with anon reads and a fixture client cannot be
    reopened once its `async with` closes."""
    import routers.tags as tags_mod
    from tests.conftest import make_role_client

    monkeypatch.setattr(tags_mod, "TAG_HUB_MIN_PAGES", 3)
    admin = await make_role_client(db_session, "agency", "hub-thr-admin@example.test")
    async with admin as client:
        await _mk_tag(client, "mix", "Mix")
        await _mk_published_page(client, "p-a", tag_slugs=["mix"])
        await _mk_published_page(client, "p-b", tag_slugs=["mix"])
        await _mk_page(client, "d-c", tag_slugs=["mix"])  # draft — 3rd tagged page

        # 2 published < 3 → the hub does not exist. A draft-inflated count (3) would 200.
        async with _anon() as pub:
            resp = await pub.get("/api/tags/mix/pages")
        assert resp.status_code == 404, "draft counted toward the hub threshold (leak)"

        # Once a third page is genuinely published, the hub clears the threshold.
        assert (await _publish(client, "d-c")).status_code == 200
        async with _anon() as pub:
            resp = await pub.get("/api/tags/mix/pages")
    assert resp.status_code == 200
    assert len(resp.json()["pages"]) == 3


async def test_tag_hub_published_only_for_authenticated_editor_too(
    db_session, _override_get_session_dep: None
) -> None:
    """AC: the chosen auth behavior, asserted explicitly. The hub is published-only for
    EVERY caller — an authenticated editor sees only published pages here too, NOT drafts
    (deliberately unlike list_pages, which doubles as the editor dashboard). This pins the
    decision so a future 'make it auth-aware' change is a conscious, reviewed edit."""
    from tests.conftest import make_role_client

    editor = await make_role_client(db_session, "editor", "hub-editor@example.test")
    async with editor as client:
        await _mk_tag(client, "e", "E")
        await _mk_published_page(client, "pub-page", tag_slugs=["e"])
        await _mk_page(client, "draft-page", tag_slugs=["e"])  # draft
        resp = await client.get("/api/tags/e/pages")
    assert resp.status_code == 200
    slugs = {p["slug"] for p in resp.json()["pages"]}
    assert slugs == {"pub-page"}, "editor saw a draft in the public tag hub"


# ---- BLOCKS-09 — published_count is public-reachable (draft-excluding) ---------


async def test_published_count_excludes_drafts(admin_client: httpx.AsyncClient) -> None:
    """The Tags-block chip shows PUBLISHED pages only (PQ-5 honest count). usage_count
    still counts every tagged page (admin total); published_count excludes drafts."""
    async with admin_client as client:
        await _mk_tag(client, "topic", "Topic")
        await _mk_page(client, "pub", tag_slugs=["topic"])
        # Publish via PUT. html is empty because a Blocks-mode page rejects a non-empty
        # html in the body (it's the system render cache, not source); an empty stack has
        # no incomplete Section, so the publish gate passes.
        pub = await client.put(
            "/api/pages/pub",
            json={"title": "Pub", "html": "", "js": "", "scss": "", "status": "published"},
        )
        assert pub.status_code == 200, pub.json()
        await _mk_page(client, "draftpg", tag_slugs=["topic"])  # left draft
        resp = await client.get("/api/tags")
    tags = {t["slug"]: t for t in resp.json()}
    assert tags["topic"]["usage_count"] == 2
    assert tags["topic"]["published_count"] == 1


async def test_published_count_zero_for_unused_tag(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await _mk_tag(client, "unused", "Unused")
        resp = await client.get("/api/tags")
    tags = {t["slug"]: t for t in resp.json()}
    assert tags["unused"]["usage_count"] == 0
    assert tags["unused"]["published_count"] == 0
