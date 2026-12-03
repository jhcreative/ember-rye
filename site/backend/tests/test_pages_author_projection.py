"""BLOG-07 — the public author-name projection (`PageRead.author_display_name`).

`Page.author` stores the operator's LOGIN EMAIL. BLOG-07 adds an email-free
projection — the author's `{first_name, last_name}`, resolved server-side — that the
frontend byline / `BlogPosting.author` read INSTEAD of the email. These tests pin the
contract at the backend edge:

  - AC-07.01  a resolvable author → display-name parts, and NO email anywhere in the
              projection (the author's email is otherwise reachable — they own the page).
  - AC-07.02  an author with no name → null (the frontend then falls back to the site /
              Organization name — never an id, never an email).
  - AC-07.04  draft-safe — a draft 404s for anon (no author data leaks); the field is
              gated by that 404, not by suppression (an authenticated preview still sees it).

The JSON-LD half (a resolved author → `BlogPosting.author` as a `Person`, else the site
`Organization`) is pinned in the frontend `blog-post-jsonld.test.ts`; here we prove the
backend hands the frontend an email-free name to resolve.
"""

from __future__ import annotations

import json

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import make_role_client

# The publish is done by an agency account (it may write any page AND raw code); the
# page's `author` is stamped once at create and never rewritten, so it stays the
# ORIGINAL author's email — which is exactly what the projection must resolve.
_PUBLISH_BODY: dict[str, object] = {
    "title": "T",
    "html": "<p>x</p>",
    "js": "",
    "scss": "",
    "content_mode": "code",
    "status": "published",
}

# Matches any real email; the schema.org keys / display names do not.
_EMAIL_RE = "@"


async def _publish(db_session: AsyncSession, slug: str) -> None:
    """Publish `slug` as agency (author is untouched — set once at create)."""
    agency = await make_role_client(
        db_session, "agency", f"publisher-{slug}@example.test"
    )
    async with agency as client:
        resp = await client.put(f"/api/pages/{slug}", json=_PUBLISH_BODY)
        assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_resolvable_author_projects_display_name_and_no_email(
    db_session: AsyncSession,
    anon_client: httpx.AsyncClient,
    _override_get_session_dep: None,
) -> None:
    """AC-07.01 — a named author resolves to display-name parts, email-free."""
    author = await make_role_client(
        db_session,
        "author",
        "dana.okafor@example.test",
        first_name="Dana",
        last_name="Okafor",
    )
    async with author as client:
        create = await client.post(
            "/api/pages", json={"slug": "winter-tips", "title": "Winter Tips"}
        )
        assert create.status_code == 201
        # SEC-04 — the login email is NO LONGER on any response (it leaked on the public
        # GET). It survives only as the server-side ownership key; the wire carries the
        # display-name projection instead. (BLOG-07's version of this line asserted the
        # email WAS present — SEC-04 reverses that premise.)
        assert "author" not in create.json()

    await _publish(db_session, "winter-tips")

    async with anon_client as client:
        resp = await client.get("/api/pages/winter-tips")
    assert resp.status_code == 200
    body = resp.json()

    # The projection is the display-name parts, resolved from the User row.
    assert body["author_display_name"] == {"first_name": "Dana", "last_name": "Okafor"}
    # AC-07.01 — the projection carries NO email, even though the author has one.
    assert _EMAIL_RE not in json.dumps(body["author_display_name"])


@pytest.mark.asyncio
async def test_author_without_a_name_projects_null_for_org_fallback(
    db_session: AsyncSession,
    anon_client: httpx.AsyncClient,
    _override_get_session_dep: None,
) -> None:
    """AC-07.02 — no name → null; the frontend byline falls back to the site/Org name."""
    author = await make_role_client(
        db_session,
        "author",
        "no.name@example.test",
        first_name=None,
        last_name=None,
    )
    async with author as client:
        create = await client.post(
            "/api/pages", json={"slug": "no-name-post", "title": "No Name Post"}
        )
        assert create.status_code == 201

    await _publish(db_session, "no-name-post")

    async with anon_client as client:
        resp = await client.get("/api/pages/no-name-post")
    assert resp.status_code == 200
    # Null — the honest "no name" signal (never the email, never an id). blogPostingNode
    # turns this into the site Organization author downstream.
    assert resp.json()["author_display_name"] is None


@pytest.mark.asyncio
async def test_draft_never_leaks_author_data_to_anon(
    db_session: AsyncSession,
    anon_client: httpx.AsyncClient,
    _override_get_session_dep: None,
) -> None:
    """AC-07.04 — a draft 404s for anon (no author data); the field is gated by the 404.

    An authenticated preview still receives the projection, proving the draft-safety
    comes from the existing draft-visibility 404 (D-03), not from suppressing the field.
    """
    author = await make_role_client(
        db_session,
        "author",
        "drew.kaye@example.test",
        first_name="Drew",
        last_name="Kaye",
    )
    async with author as client:
        create = await client.post(
            "/api/pages", json={"slug": "draft-post", "title": "Draft Post"}
        )
        assert create.status_code == 201  # new pages are draft by default

    # Anonymous: the draft is invisible — a 404, carrying no author data at all.
    async with anon_client as client:
        anon = await client.get("/api/pages/draft-post")
    assert anon.status_code == 404
    assert "drew" not in anon.text.lower()

    # Authenticated preview: the projection IS present (gated by the 404, not suppressed).
    previewer = await make_role_client(
        db_session, "agency", "preview-agency@example.test"
    )
    async with previewer as client:
        prev = await client.get("/api/pages/draft-post?preview=1")
    assert prev.status_code == 200
    assert prev.json()["author_display_name"] == {
        "first_name": "Drew",
        "last_name": "Kaye",
    }
