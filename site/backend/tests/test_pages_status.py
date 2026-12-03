"""Tests for the publication-state + authorship primitives (ADR-0010 follow-up).

Covers the `status` (draft/published) gate and the `author`/`last_edited_by`
trail added in migration 0006:

  - new pages are created `draft` and stamped with the operator email;
  - draft pages are invisible to the PUBLIC read endpoints (list 404 / detail
    404 / omitted from listings) but visible to an authenticated admin;
  - Publish/Unpublish flips visibility; a plain Save preserves status
    (edit-in-place — editing a live page keeps it live);
  - `last_edited_by` is rewritten on every save while `author` is set once;
  - the home page can never be unpublished (a draft home = no site root → 422);
  - a published child under a draft parent is unreachable publicly.

Search-side draft exclusion is enforced in routers/search.py (one WHERE clause)
but not re-tested here — the FTS path is Postgres-only; the gate is identical to
the page-read gate exercised below.
"""

from __future__ import annotations

import pathlib
from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import _DEFAULT_MESSAGES
from models import Page
from tests._test_admin import TEST_ADMIN_EMAIL
from tests.conftest import make_role_client

# A Blocks-mode Section that satisfies the publish contract (≥1 h2 + ≥1 non-empty p,
# AC-8) — used by the author auto-publish test so the publish isn't rejected 422 for an
# incomplete Section before the published_at auto-set can run. Mirrors the literal in
# test_blocks_router.py.
_COMPLETE_SECTION = {
    "type": "section",
    "headline": {"type": "h2", "inlines": [{"text": "Our work"}]},
    "content": [{"type": "p", "inlines": [{"text": "We build small-business sites."}]}],
    "image": None,
}


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


# A full PageUpdate body — every buffer field is required by the schema. These tests
# exercise the publication-state machinery on the html/Code surface, so the body pins
# `content_mode="code"`: since migration 0015 flipped the new-page default to 'blocks'
# (John, 2026-06-26), a non-empty `html` presented as source on a Blocks-mode page
# correctly 422s (AC-7). Pinning Code mode keeps these status tests honestly about
# status, not accidentally tripping the Blocks html-as-source gate.
def _update_body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "title": "T",
        "html": "<p>x</p>",
        "js": "",
        "scss": "",
        "content_mode": "code",
    }
    body.update(overrides)
    return body


def _as_utc(iso: str) -> datetime:
    """Parse an ISO timestamp, treating a naive value as UTC.

    The SQLite test DB has no tz type, so a DateTime(timezone=True) column round-trips
    NAIVE here (production Postgres preserves the offset). Normalizing lets these tests
    assert the correct instant without being an artifact of the test backend.
    """
    dt = datetime.fromisoformat(iso)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


# ---- Migration 0006 — static guards (SQLite test path never runs the migration) ----


def test_migration_0006_backfills_published_and_constrains_status() -> None:
    """The upgrade must keep existing pages live and pin the status value set.

    Static inspection — the SQLite test DB uses create_all, not `alembic upgrade`,
    so the backfill + CHECK are only exercisable here. The backfill is load-bearing:
    without it, every existing page would inherit the 'draft' default on upgrade
    and the whole site would go dark.
    """
    src = (
        pathlib.Path(__file__).parent.parent
        / "migrations"
        / "versions"
        / "20260603_0006_page_status_author.py"
    ).read_text(encoding="utf-8")
    assert "UPDATE pages SET status = 'published'" in src
    assert "status IN ('draft', 'published')" in src
    assert 'op.drop_column("pages", "status")' in src


# ---- Create: draft default + authorship stamp ------------------------------


@pytest.mark.asyncio
async def test_create_defaults_to_draft(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "about", "title": "About"})
    assert resp.status_code == 201
    assert resp.json()["status"] == "draft"


@pytest.mark.asyncio
async def test_create_stamps_author_and_last_edited_by(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """Authorship is stamped on the DB ROW, not exposed on the wire (SEC-04).

    The `author`/`last_edited_by` login-email stamp is the ownership key (ADR-0027) and
    is verified where it lives — the `pages` row — via the parallel `db_session`. The
    HTTP response must NOT carry either raw email (SEC-04: it leaked on the public GET);
    identity travels only as the display-name projections.
    """
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "about", "title": "About"})
    body = resp.json()
    # SEC-04 — the login email is absent from the response model entirely.
    assert "author" not in body
    assert "last_edited_by" not in body
    # …but the stamp is on the row (the server-side ownership key), unchanged.
    db_session.expunge_all()  # drop any identity-mapped (stale) copies; read fresh
    stamped = (
        await db_session.execute(select(Page).where(Page.slug == "about"))
    ).scalar_one()
    assert stamped.author == TEST_ADMIN_EMAIL
    assert stamped.last_edited_by == TEST_ADMIN_EMAIL


# ---- Draft visibility: public vs admin -------------------------------------


@pytest.mark.asyncio
async def test_draft_hidden_from_public_list_visible_to_admin(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        admin = await client.get("/api/pages")
    assert "about" in [p["slug"] for p in admin.json()]
    async with anon_client as client:
        public = await client.get("/api/pages")
    assert [p["slug"] for p in public.json()] == ["home"]


@pytest.mark.asyncio
async def test_draft_detail_revealed_only_under_preview_and_auth(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """D-03 (content-leak fix). A draft is revealed ONLY under `preview AND auth`.

    The old contract revealed a draft to ANY authenticated cookie (cookie-presence
    alone). Because the public SSR render path forwards the visitor's cookie, a
    logged-in user merely browsing the site rendered drafts at their real URL — the
    leak. The four cases below pin the closed contract:
      • authenticated, no preview  → 404 (the leak — now closed; browsing ≠ preview)
      • authenticated + preview     → 200 draft (the workbench "View ↗" / editor load)
      • anonymous, preview flag only → 404 (the flag is not a credential; auth required)
      • anonymous, no preview        → 404 (unchanged baseline)
    """
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        browsing = await client.get("/api/pages/about")  # authenticated but NOT previewing
        preview = await client.get("/api/pages/about?preview=1")  # explicit preview
    # The leak: a merely-authenticated visit no longer reveals the draft.
    assert browsing.status_code == 404
    assert browsing.json() == _envelope("NOT_FOUND")
    # Author preview still works.
    assert preview.status_code == 200
    assert preview.json()["status"] == "draft"
    async with anon_client as client:
        anon_preview = await client.get("/api/pages/about?preview=1")  # flag, no auth
        anon_plain = await client.get("/api/pages/about")
    # The preview flag alone reveals nothing — the cookie is the credential.
    assert anon_preview.status_code == 404
    assert anon_plain.status_code == 404


@pytest.mark.asyncio
async def test_draft_child_detail_revealed_only_under_preview_and_auth(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """D-03 for the hierarchical child path — same gate, both parent and child.

    A published child under a draft parent stays unreachable (a draft anywhere on
    the path 404s); a draft child under a published parent is revealed only under
    `preview AND auth`.
    """
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "services", "title": "Services"})
        await client.put("/api/pages/services", json=_update_body(status="published"))
        await client.post(
            "/api/pages", json={"slug": "web", "title": "Web", "parent_slug": "services"}
        )  # child defaults to draft
        browsing = await client.get("/api/pages/services/web")  # authed, no preview
        preview = await client.get("/api/pages/services/web?preview=1")
    assert browsing.status_code == 404  # the leak is closed on the child path too
    assert preview.status_code == 200
    assert preview.json()["status"] == "draft"
    async with anon_client as client:
        anon = await client.get("/api/pages/services/web?preview=1")
    assert anon.status_code == 404  # no auth → the draft child stays hidden


# ---- Publish / Unpublish ----------------------------------------------------


@pytest.mark.asyncio
async def test_publish_makes_public_visible(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        pub = await client.put("/api/pages/about", json=_update_body(status="published"))
    assert pub.status_code == 200
    assert pub.json()["status"] == "published"
    async with anon_client as client:
        detail = await client.get("/api/pages/about")
        listing = await client.get("/api/pages")
    assert detail.status_code == 200
    assert "about" in [p["slug"] for p in listing.json()]


@pytest.mark.asyncio
async def test_unpublish_hides_again(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        await client.put("/api/pages/about", json=_update_body(status="published"))
        unpub = await client.put("/api/pages/about", json=_update_body(status="draft"))
    assert unpub.json()["status"] == "draft"
    async with anon_client as client:
        detail = await client.get("/api/pages/about")
    assert detail.status_code == 404


@pytest.mark.asyncio
async def test_save_without_status_preserves_published_and_updates_editor(
    admin_client: httpx.AsyncClient,
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
) -> None:
    """A plain Save (no `status`) keeps a published page live (edit-in-place).

    Also: `last_edited_by` is rewritten on save while `author` is untouched.
    """
    db_session.add(
        Page(
            slug="about",
            title="About",
            status="published",
            author="someone-else@example.test",
            last_edited_by="someone-else@example.test",
        )
    )
    await db_session.commit()

    async with admin_client as client:
        resp = await client.put("/api/pages/about", json=_update_body(title="About v2"))
    body = resp.json()
    assert body["status"] == "published"
    # SEC-04 — neither login email is on the wire; the author/editor trail is verified
    # on the row via the parallel session. `author` stays the ORIGINAL creator (set once)
    # while `last_edited_by` is rewritten to the saving admin — the ownership invariant.
    assert "author" not in body
    assert "last_edited_by" not in body
    db_session.expunge_all()  # drop the stale identity-mapped copy from the seed insert
    row = (
        await db_session.execute(select(Page).where(Page.slug == "about"))
    ).scalar_one()
    assert row.author == "someone-else@example.test"
    assert row.last_edited_by == TEST_ADMIN_EMAIL
    async with anon_client as client:
        detail = await client.get("/api/pages/about")
    assert detail.status_code == 200
    assert detail.json()["title"] == "About v2"


# ---- Home is always published ----------------------------------------------


@pytest.mark.asyncio
async def test_home_cannot_be_unpublished_422(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.put("/api/pages/home", json=_update_body(status="draft"))
    assert resp.status_code == 422
    assert resp.json() == _envelope("VALIDATION_ERROR")
    async with anon_client as client:
        home = await client.get("/api/pages/home")
    assert home.status_code == 200
    assert home.json()["status"] == "published"


# ---- Published child under a draft parent is unreachable publicly ----------


@pytest.mark.asyncio
async def test_published_child_under_draft_parent_unreachable_publicly(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "services", "title": "Services"})
        await client.post(
            "/api/pages", json={"slug": "web", "title": "Web", "parent_slug": "services"}
        )
        await client.put(
            "/api/pages/services/web", json=_update_body(status="published")
        )
        admin_list = await client.get("/api/pages")
    admin_slugs = [p["slug"] for p in admin_list.json()]
    assert "services" in admin_slugs and "web" in admin_slugs
    async with anon_client as client:
        path = await client.get("/api/pages/services/web")  # parent draft → 404
        listing = await client.get("/api/pages")
    assert path.status_code == 404
    assert "web" not in [p["slug"] for p in listing.json()]


# ---- BLOG-06 — published_at first-class publish timestamp -------------------


def test_migration_0036_adds_published_at_and_backfills() -> None:
    """AC-06.01 — the core migration adds the column and backfills existing published rows.

    Static inspection (the SQLite test path uses create_all, not `alembic upgrade`, so
    the add/backfill/drop are only exercisable here — same pattern as the 0006 guard).
    The backfill keys off status='published' and uses created_at (never updated_at),
    and the migration must root on the core head (0035) so it does not fork a branch.
    """
    src = (
        pathlib.Path(__file__).parent.parent
        / "migrations"
        / "versions"
        / "20260727_0036_page_published_at.py"
    ).read_text(encoding="utf-8")
    assert 'op.add_column(' in src and '"published_at"' in src
    assert "UPDATE pages SET published_at = created_at WHERE status = 'published'" in src
    assert 'op.drop_column("pages", "published_at")' in src
    assert 'down_revision = "20260726_0035"' in src


@pytest.mark.asyncio
async def test_first_publish_sets_published_at(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-06.02 — a draft page has null published_at; the first draft→published sets it."""
    async with admin_client as client:
        created = await client.post("/api/pages", json={"slug": "about", "title": "About"})
        assert created.json()["published_at"] is None  # a draft is never-published
        pub = await client.put("/api/pages/about", json=_update_body(status="published"))
    assert pub.status_code == 200
    assert pub.json()["published_at"] is not None


@pytest.mark.asyncio
async def test_republish_does_not_overwrite_published_at(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-06.02 — after an unpublish/republish, the ORIGINAL first-publish date stands."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        first = await client.put("/api/pages/about", json=_update_body(status="published"))
        first_pub = first.json()["published_at"]
        await client.put("/api/pages/about", json=_update_body(status="draft"))
        again = await client.put("/api/pages/about", json=_update_body(status="published"))
    assert first_pub is not None
    assert again.json()["published_at"] == first_pub  # not re-stamped on republish


@pytest.mark.asyncio
async def test_content_edit_does_not_change_published_at(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-06.03 — editing a published page's content leaves published_at unchanged."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        pub = await client.put("/api/pages/about", json=_update_body(status="published"))
        pub_at = pub.json()["published_at"]
        # A plain Save (no status) with a real content change.
        edited = await client.put(
            "/api/pages/about", json=_update_body(title="About v2", html="<p>new</p>")
        )
    assert pub_at is not None
    assert edited.json()["published_at"] == pub_at


@pytest.mark.asyncio
async def test_editor_can_backdate_published_at(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-06.04 — an authenticated editor can set an explicit published_at; it round-trips."""
    backdate = "2024-03-01T09:00:00Z"
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.put(
            "/api/pages/about", json=_update_body(status="published", published_at=backdate)
        )
        assert resp.status_code == 200
        assert _as_utc(resp.json()["published_at"]) == datetime(2024, 3, 1, 9, 0, tzinfo=UTC)
        got = await client.get("/api/pages/about")  # now public
    assert _as_utc(got.json()["published_at"]) == datetime(2024, 3, 1, 9, 0, tzinfo=UTC)


@pytest.mark.asyncio
async def test_explicit_published_at_overrides_auto_set(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-06.04 — an explicit published_at on the publishing PUT wins over the server auto-set."""
    backdate = "2020-01-15T00:00:00Z"
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.put(
            "/api/pages/about", json=_update_body(status="published", published_at=backdate)
        )
    # The auto-set would be ~now; the explicit backdate must be what persists.
    assert _as_utc(resp.json()["published_at"]).year == 2020


@pytest.mark.asyncio
async def test_editor_can_clear_published_at(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-06.04 — an explicit null clears published_at (an editor action, not implicit)."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        await client.put("/api/pages/about", json=_update_body(status="published"))
        cleared = await client.put(
            "/api/pages/about", json=_update_body(status="published", published_at=None)
        )
    assert cleared.json()["published_at"] is None


# ---- AC-06.04 — explicit published_at is EDITOR-TIER (Orly BP-6 Low) --------
#
# The explicit body-provided `published_at` (set / backdate / clear) is an editorial
# act, reserved to editor-tier. Both write routes admit `author` (create is
# `require_user`; the per-page PUT gives owners a carve-out, ADR-0027), so an author
# reaches the code — the gate is what stops them forging their OWN post's publication
# date, which drives both feed ordering and the visible card date. The AUTO-set-on-
# first-publish path (server clock) stays open to any writer; only the operator-chosen
# value is gated. The author-tier bodies below deliberately avoid `content_mode='code'`,
# which would 403 at the router-level content-privilege gate for a DIFFERENT reason.


@pytest.mark.asyncio
async def test_author_cannot_set_explicit_published_at_on_create(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-06.04 — an `author` POSTing an explicit published_at → 403 CONTENT_PRIVILEGE.
    The create route is only `require_user`, so an author reaches the write; the tier
    gate refuses the forged date before the row is created."""
    backdate = "2020-01-15T00:00:00Z"
    client = await make_role_client(db_session, "author", "pa-create@example.test")
    async with client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "pa-create", "title": "T", "published_at": backdate},
        )
        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "CONTENT_PRIVILEGE"
        # The gate runs before the write — nothing partial landed.
        assert (await client.get("/api/pages/pa-create")).status_code == 404


@pytest.mark.asyncio
async def test_author_cannot_set_explicit_published_at_on_update(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-06.04 (PUT half) — on a page the author OWNS. Ownership is not the control;
    the tier is. An author backdating their own post is exactly the forge this gates.
    No status/content_mode in the body, so ONLY the published_at gate can fire."""
    backdate = "2020-01-15T00:00:00Z"
    client = await make_role_client(db_session, "author", "pa-update@example.test")
    async with client:
        created = await client.post("/api/pages", json={"slug": "pa-update", "title": "T"})
        assert created.status_code == 201
        resp = await client.put(
            "/api/pages/pa-update",
            json={
                "title": "T",
                "html": "",
                "js": "",
                "scss": "",
                "published_at": backdate,
            },
        )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "CONTENT_PRIVILEGE"


@pytest.mark.asyncio
async def test_author_cannot_clear_published_at_on_update(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-06.04 — an explicit null is a write too: an `author` must not WIPE a post's
    publication date any more than set one. `model_fields_set` fires the gate on the
    explicit null, not just on a value."""
    client = await make_role_client(db_session, "author", "pa-clear@example.test")
    async with client:
        created = await client.post("/api/pages", json={"slug": "pa-clear", "title": "T"})
        assert created.status_code == 201
        resp = await client.put(
            "/api/pages/pa-clear",
            json={
                "title": "T",
                "html": "",
                "js": "",
                "scss": "",
                "published_at": None,
            },
        )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "CONTENT_PRIVILEGE"


@pytest.mark.asyncio
async def test_editor_can_set_explicit_published_at_on_create(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-06.04 — an `editor` MAY set an explicit published_at at create; it round-trips.
    The create gate admits editor-tier, so migration/editorial backdating still works
    (the positive space the author tests must not have cost)."""
    backdate = "2024-03-01T09:00:00Z"
    client = await make_role_client(db_session, "editor", "pa-editor@example.test")
    async with client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "pa-editor", "title": "T", "published_at": backdate},
        )
    assert resp.status_code == 201
    assert _as_utc(resp.json()["published_at"]) == datetime(2024, 3, 1, 9, 0, tzinfo=UTC)


@pytest.mark.asyncio
async def test_author_auto_publish_still_stamps_published_at(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-06.04 negative-space — the tier gate is scoped to the EXPLICIT set ONLY. An
    `author` publishing their OWN draft (no explicit published_at) still gets the
    server-clock auto-stamp: the honest first-publish date they cannot forge, but also
    are never denied. This is the path the gate must leave open."""
    client = await make_role_client(db_session, "author", "pa-auto@example.test")
    async with client:
        created = await client.post("/api/pages", json={"slug": "pa-auto", "title": "T"})
        assert created.status_code == 201
        assert created.json()["published_at"] is None  # a fresh draft is never-published
        pub = await client.put(
            "/api/pages/pa-auto",
            json={
                "title": "T",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
                "status": "published",
                "blocks": [_COMPLETE_SECTION],
            },
        )
    assert pub.status_code == 200, pub.json()
    assert pub.json()["published_at"] is not None  # auto-stamped by the server clock
