"""BACKLOG-0216 — an `author` may upload an image onto a page it owns, and nothing more.

The author tier could already point its own post at a Cover Image (`thumbnail_media_id`)
but `POST /api/media` was `require_editor`, so no author — human or the RockstarPodcast
pipeline — could supply one. The route now admits the author tier through
`routers/media.py:_authorize_upload`, and these tests pin its edges (AC-1..6, AC-9) and the
per-account budget Orly asked for.

Every refusal asserts that STORAGE IS UNCHANGED, not only the status code: the ticket's
promise is "checked before any bytes are read or stored", and a 403 that still wrote the
file would pass a status-only test.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from io import BytesIO

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from core.rate_limit import author_upload_limiter
from models import Media, page_media
from tests.conftest import make_role_client

# `make_role_client` authenticates against the test DB's `user_sessions`; the override routes
# the app's session dependency onto that same DB (the idiom `test_pages_authorship.py` uses).
pytestmark = pytest.mark.usefixtures("_override_get_session_dep")


def _png() -> bytes:
    buf = BytesIO()
    Image.new("RGB", (40, 30), (120, 40, 90)).save(buf, format="PNG")
    return buf.getvalue()


class _MemStorage:
    """Storage double — the same shape `test_media_bytes_present.py` uses."""

    def __init__(self) -> None:
        self.blobs: dict[str, bytes] = {}

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self.blobs[key] = fh.read()

    def exists(self, key: str) -> bool:
        return key in self.blobs

    def open(self, key: str) -> BytesIO:
        if key not in self.blobs:
            raise FileNotFoundError(key)
        return BytesIO(self.blobs[key])

    def delete(self, key: str) -> None:
        self.blobs.pop(key, None)

    def url_for(self, storage_key: str) -> str:
        return f"/api/media/{storage_key.removeprefix('media/')}"


@pytest.fixture
def mem_storage(monkeypatch: pytest.MonkeyPatch) -> _MemStorage:
    mem = _MemStorage()
    monkeypatch.setattr(media_router, "get_storage", lambda: mem)
    return mem


async def _upload(
    client: httpx.AsyncClient, page_id: uuid.UUID | str | None, name: str = "cover"
) -> httpx.Response:
    data = {"name": name}
    if page_id is not None:
        data["page_id"] = str(page_id)
    return await client.post(
        "/api/media", files={"file": ("tile.png", _png(), "image/png")}, data=data
    )


async def _page_id(client: httpx.AsyncClient, path: str) -> uuid.UUID:
    resp = await client.get(f"/api/pages/{path}?preview=1")
    assert resp.status_code == 200, resp.text
    return uuid.UUID(resp.json()["id"])


async def _media_rows(db_session: AsyncSession) -> int:
    return len((await db_session.execute(select(Media.id))).scalars().all())


async def _post_under_pillar(
    admin: httpx.AsyncClient, author: httpx.AsyncClient, slug: str
) -> uuid.UUID:
    """An editor makes the pillar (authors cannot); the author creates its own post under it —
    the pipeline's shape (a draft post under /blog)."""
    if (await admin.get("/api/pages/journal?preview=1")).status_code == 404:
        r = await admin.post("/api/pages", json={"slug": "journal", "title": "Journal"})
        assert r.status_code == 201, r.text
    r = await author.post(
        "/api/pages", json={"slug": slug, "title": slug.title(), "parent_slug": "journal"}
    )
    assert r.status_code == 201, r.text
    return await _page_id(author, f"journal/{slug}")


# ---- AC-1 + AC-9: the full author path ------------------------------------------------


@pytest.mark.asyncio
async def test_ac1_ac9_author_uploads_to_own_post_and_sets_the_cover(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
) -> None:
    author = await make_role_client(db_session, "author", "pipeline@example.test")
    async with admin_client as admin, author:
        post_id = await _post_under_pillar(admin, author, "episode-42")

        up = await _upload(author, post_id, name="episode 42 tile")
        assert up.status_code == 201, up.text
        media_id = up.json()["id"]
        assert len(mem_storage.blobs) == 1

        # Linked to the post it was uploaded onto, in the same step.
        # Stated element type: a Core column's .scalars() is Sequence[Never] under
        # SQLAlchemy 2.1's stubs (BACKLOG-0255).
        links: Sequence[uuid.UUID] = (
            (
                await db_session.execute(
                    select(page_media.c.page_id).where(page_media.c.media_id == uuid.UUID(media_id))
                )
            )
            .scalars()
            .all()
        )
        assert links == [post_id]

        # The author sets it as the post's Cover Image — the route it could already use.
        put = await author.put(
            "/api/pages/journal/episode-42",
            json={
                "title": "Episode 42",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
                "blocks": [{"type": "section"}],
                "thumbnail_media_id": media_id,
            },
        )
        assert put.status_code == 200, put.text

        # The draft now carries it as its card cover (the Cover Image the post card and, with
        # BACKLOG-0206, og:image resolve from), and the stored bytes are the tile's.
        read = (await author.get("/api/pages/journal/episode-42?preview=1")).json()
        assert read["thumbnail_media_id"] == media_id
        assert read["card_media_id"] == media_id
        assert list(mem_storage.blobs.values()) == [_png()]
        assert up.json()["url"].endswith(f"{media_id}.png")


# ---- AC-2..4: the author refusals write nothing ----------------------------------------


@pytest.mark.asyncio
async def test_ac2_author_cannot_upload_onto_another_authors_page(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
) -> None:
    owner = await make_role_client(db_session, "author", "owner@example.test")
    intruder = await make_role_client(db_session, "author", "intruder@example.test")
    async with admin_client as admin, owner, intruder:
        post_id = await _post_under_pillar(admin, owner, "owners-post")
        before = await _media_rows(db_session)

        resp = await _upload(intruder, post_id)

    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "FORBIDDEN"
    assert mem_storage.blobs == {}
    assert await _media_rows(db_session) == before


@pytest.mark.asyncio
async def test_ac2_author_cannot_upload_onto_an_editors_page(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
    seed_home: object,
) -> None:
    """The pillar and the home page belong to editors — an author's ownership is per row, so
    a post it owns does not make its PARENT uploadable."""
    author = await make_role_client(db_session, "author", "a@example.test")
    async with admin_client as admin, author:
        await _post_under_pillar(admin, author, "mine")
        pillar_id = await _page_id(admin, "journal")
        resp = await _upload(author, pillar_id)
    assert resp.status_code == 403
    assert mem_storage.blobs == {}


@pytest.mark.asyncio
async def test_ac3_author_without_page_id_is_refused(
    db_session: AsyncSession, mem_storage: _MemStorage
) -> None:
    author = await make_role_client(db_session, "author", "nopage@example.test")
    async with author:
        before = await _media_rows(db_session)
        resp = await _upload(author, None)
    assert resp.status_code == 403
    assert mem_storage.blobs == {}
    assert await _media_rows(db_session) == before


@pytest.mark.asyncio
async def test_ac4_author_with_unknown_page_id_is_404(
    db_session: AsyncSession, mem_storage: _MemStorage
) -> None:
    author = await make_role_client(db_session, "author", "ghost@example.test")
    async with author:
        resp = await _upload(author, uuid.uuid4())
    assert resp.status_code == 404
    assert mem_storage.blobs == {}


@pytest.mark.asyncio
async def test_anonymous_upload_is_401_and_writes_nothing(
    anon_client: httpx.AsyncClient, mem_storage: _MemStorage
) -> None:
    async with anon_client as client:
        resp = await _upload(client, None)
    assert resp.status_code == 401
    assert mem_storage.blobs == {}


@pytest.mark.asyncio
async def test_an_unknown_role_is_refused_fail_closed(
    db_session: AsyncSession, mem_storage: _MemStorage, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The route opened from `require_editor` to `require_user`. A role outside the four tiers
    (none exists today — the DB CHECK allows four) must not inherit the wider door."""
    author = await make_role_client(db_session, "author", "odd@example.test")

    async def _claims_with_odd_role() -> dict[str, object]:
        return {"sub": "odd@example.test", "role": "customer"}

    from core.auth import require_user
    from main import app

    app.dependency_overrides[require_user] = _claims_with_odd_role
    try:
        async with author:
            resp = await _upload(author, None)
    finally:
        app.dependency_overrides.pop(require_user, None)
    assert resp.status_code == 403
    assert mem_storage.blobs == {}


# ---- AC-5: editor tier unchanged --------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["editor", "admin", "agency"])
async def test_ac5_editor_tier_uploads_with_or_without_a_page(
    db_session: AsyncSession, mem_storage: _MemStorage, seed_home: object, role: str
) -> None:
    client = await make_role_client(db_session, role, f"{role}-up@example.test")
    async with client:
        loose = await _upload(client, None, name="library")
        home_id = await _page_id(client, "home")
        attached = await _upload(client, home_id, name="on home")
    assert loose.status_code == 201, loose.text
    assert attached.status_code == 201, attached.text
    assert len(mem_storage.blobs) == 2


# ---- AC-6: every other media write/admin read still refuses the author ------------------


@pytest.mark.asyncio
async def test_ac6_other_media_routes_still_refuse_the_author(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
) -> None:
    author = await make_role_client(db_session, "author", "narrow@example.test")
    async with admin_client as admin, author:
        post_id = await _post_under_pillar(admin, author, "own")
        up = await _upload(author, post_id)
        assert up.status_code == 201, up.text
        mid = up.json()["id"]

        attempts = {
            "list library": await author.get("/api/media"),
            "list by page": await author.get(f"/api/media/by-page/{post_id}"),
            "attach from library": await author.post(
                f"/api/media/by-page/{post_id}", json={"media_id": mid}
            ),
            "detach": await author.delete(f"/api/media/by-page/{post_id}/{mid}"),
            "in use": await author.get("/api/media/in-use"),
            "restore bytes": await author.put(
                f"/api/media/{mid}/bytes", files={"file": ("x.png", _png(), "image/png")}
            ),
            "delete": await author.delete(f"/api/media/{mid}"),
        }
    refused = {name: r.status_code for name, r in attempts.items() if r.status_code != 403}
    assert refused == {}, refused
    # The author's own upload is untouched by the refused delete / restore.
    assert len(mem_storage.blobs) == 1


# ---- Orly's condition: the per-account budget -------------------------------------------


@pytest.mark.asyncio
async def test_author_uploads_are_budgeted_per_account(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(author_upload_limiter, "_max_requests", 2)
    author = await make_role_client(db_session, "author", "busy@example.test")
    other = await make_role_client(db_session, "author", "calm@example.test")
    async with admin_client as admin, author, other:
        post_id = await _post_under_pillar(admin, author, "busy")
        # A refusal (someone else's page) spends nothing — probing can't drain an allowance.
        assert (await _upload(other, post_id)).status_code == 403
        assert (await _upload(author, post_id)).status_code == 201
        assert (await _upload(author, post_id)).status_code == 201
        third = await _upload(author, post_id)
        other_post = await _post_under_pillar(admin, other, "calm")
        other_ok = await _upload(other, other_post)
    assert third.status_code == 429
    assert third.json()["error"]["code"] == "RATE_LIMITED"
    assert len(mem_storage.blobs) == 3  # the 429 wrote nothing; the other account is unaffected
    assert other_ok.status_code == 201


# ---- Orly O-2: an author upload is attributable -----------------------------------------


@pytest.mark.asyncio
async def test_an_author_upload_writes_an_audit_row_naming_the_author(
    db_session: AsyncSession,
    admin_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
) -> None:
    from models.audit_log import AuditLog

    author = await make_role_client(db_session, "author", "who@example.test")
    async with admin_client as admin, author:
        post_id = await _post_under_pillar(admin, author, "attributed")
        up = await _upload(author, post_id)
        await _upload(admin, None, name="editor upload")  # editor tier: not audited here
    rows = (
        (await db_session.execute(select(AuditLog).where(AuditLog.action == "media.upload_author")))
        .scalars()
        .all()
    )
    assert [(r.actor, r.target_id, (r.detail or {}).get("page_id")) for r in rows] == [
        ("who@example.test", up.json()["id"], str(post_id))
    ]
