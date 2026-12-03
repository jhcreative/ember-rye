"""Pillar-cap coverage (UPM / MAX_PILLARS) — closes the 2026-06-09 testing-debt gap.

PR #4 shipped the pillar cap (`routers/pages.py:MAX_PILLARS = 5`) with no test. A
*pillar* is a non-home, top-level page; the cap bounds top-level nav breadth. The rule
is enforced at TWO sites and excludes two row kinds — one test per concern:

  AC-PILLAR.1  exactly 5 pillars create alongside home (home not counted); 6th → 422
               → test_create_sixth_pillar_rejected_with_pillar_limit
  AC-PILLAR.2  children (parent_slug set) do not count toward the cap
               → test_child_under_pillar_allowed_at_cap
  AC-PILLAR.3  reparenting a child to top-level at the cap is a new pillar → 422
               → test_reparent_child_to_toplevel_at_cap_rejected
  AC-PILLAR.4  a FOOTER top-level page does not consume a slot — the property blog's
               move depends on (BACKLOG-0045, ADR-0074)
               → test_footer_toplevel_page_does_not_consume_a_slot

The two 422 assertions also pin the message NAMING the occupants (BACKLOG-0045). That
is not cosmetic: the page holding the fifth slot is frequently one nobody placed, since
a module seeds its own pillar at boot.

Clean state per PQ-7: every test starts from the function-scoped `seed_home` + a fresh
test DB; no test depends on another's pages.
"""

from __future__ import annotations

import httpx
import pytest

from models import Page


def _assert_pillar_limit(resp: httpx.Response, expected_titles: list[str]) -> None:
    """PILLAR_LIMIT with a message that NAMES the pages holding the slots (BACKLOG-0045).

    The code stays the contract the frontend branches on; the message is a call-site
    override. Asserting the titles is the point of the change — a message that says only
    "at most 5" restates the rule the caller just broke and leaves them to go and count,
    and the occupant is frequently a page nobody placed (a module seeds its own pillar at
    boot). Asserting only the code would let the naming silently regress.
    """
    body = resp.json()
    assert body["error"]["code"] == "PILLAR_LIMIT", body
    message = body["error"]["message"]
    for title in expected_titles:
        assert title in message, f"message does not name {title!r}: {message}"
    assert "footer" in message, f"message does not offer the way out: {message}"


async def _create_pillar(client: httpx.AsyncClient, slug: str) -> httpx.Response:
    """Create a top-level page (a pillar): no parent_slug."""
    return await client.post("/api/pages", json={"slug": slug, "title": slug.title()})


@pytest.mark.asyncio
async def test_create_sixth_pillar_rejected_with_pillar_limit(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-PILLAR.1 — five pillars create with home present (proving home is excluded
    from the count); the sixth top-level create is rejected 422 PILLAR_LIMIT."""
    async with admin_client as client:
        for i in range(5):
            resp = await _create_pillar(client, f"pillar-{i}")
            # Home is already seeded; five still succeed → home is not counted.
            assert resp.status_code == 201, resp.text
        sixth = await _create_pillar(client, "pillar-5")
    assert sixth.status_code == 422
    _assert_pillar_limit(sixth, [f"Pillar-{i}" for i in range(5)])


@pytest.mark.asyncio
async def test_child_under_pillar_allowed_at_cap(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-PILLAR.2 — at the five-pillar cap, a CHILD (parent_slug set) still creates
    201: children never count toward the cap."""
    async with admin_client as client:
        for i in range(5):
            assert (await _create_pillar(client, f"pillar-{i}")).status_code == 201
        child = await client.post(
            "/api/pages",
            json={"slug": "child-1", "title": "Child 1", "parent_slug": "pillar-0"},
        )
    assert child.status_code == 201, child.text
    assert child.json()["parent_slug"] == "pillar-0"


@pytest.mark.asyncio
async def test_reparent_child_to_toplevel_at_cap_rejected(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-PILLAR.3 — promoting a child to top-level while already at the cap is a new
    pillar → 422 PILLAR_LIMIT (the second enforcement site, on PUT)."""
    async with admin_client as client:
        for i in range(5):
            assert (await _create_pillar(client, f"pillar-{i}")).status_code == 201
        assert (
            await client.post(
                "/api/pages",
                json={"slug": "child-1", "title": "Child 1", "parent_slug": "pillar-0"},
            )
        ).status_code == 201
        # A child is addressed by its nested route; promote = parent_slug explicitly
        # null (in model_fields_set), which runs the reparent branch so the cap bites.
        promote = await client.put(
            "/api/pages/pillar-0/child-1",
            json={"title": "Child 1", "html": "", "js": "", "scss": "", "parent_slug": None},
        )
    assert promote.status_code == 422, f"got {promote.status_code}: {promote.text}"
    _assert_pillar_limit(promote, [f"Pillar-{i}" for i in range(5)])


@pytest.mark.asyncio
async def test_footer_toplevel_page_does_not_consume_a_slot(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-PILLAR.4 — a top-level FOOTER page is not a pillar and does not spend a slot.

    This is the property ADR-0074 rests on: blog's mount moved to `nav_area='footer'`
    (BACKLOG-0045) specifically so it stops consuming one of the five. `_pillar_count`
    already scopes to `nav_area == 'header'`, but nothing asserted it, so the guarantee
    blog now depends on was load-bearing and untested — which is how a later
    "simplification" of that WHERE clause would silently re-break a client's sitemap.
    """
    async with admin_client as client:
        footer = await client.post(
            "/api/pages",
            json={"slug": "blog", "title": "Blog", "nav_area": "footer"},
        )
        assert footer.status_code == 201, footer.text

        # Five header pillars must STILL fit alongside it.
        for i in range(5):
            resp = await _create_pillar(client, f"pillar-{i}")
            assert resp.status_code == 201, f"footer page consumed a slot: {resp.text}"

        sixth = await _create_pillar(client, "pillar-5")

    assert sixth.status_code == 422
    # And the footer page is absent from the occupancy list, because it is not an occupant.
    assert "Blog" not in sixth.json()["error"]["message"]


@pytest.mark.asyncio
async def test_footer_page_can_take_the_fifth_slot(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """The cap is FIVE, not four — a footer page promoted to header with four pillars
    in place must succeed (John, 2026-09-11).

    THE BUG THIS PINS. The PUT handler assigns `page.nav_area = "header"` before asking
    how many pillars exist. The SELECT inside `_pillar_count` autoflushes that pending
    change, so the count included the candidate: four existing plus itself read as five,
    `5 >= 5` rejected, and the site was capped at FOUR.

    It announced itself in the error text, which named the page being moved among the
    five allegedly in use — "The 5 in use: About, Digital, Analog, Services, Tailor" on a
    site whose header nav showed four.

    Every other test in this file creates its way to the cap, so none of them exercise a
    TRANSITION into the pillar set from a page that already exists, which is the only
    path where autoflush can put the candidate in its own count.
    """
    async with admin_client as client:
        for i in range(4):
            assert (await _create_pillar(client, f"pillar-{i}")).status_code == 201
        made = await client.post(
            "/api/pages",
            json={
                "slug": "about",
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "nav_area": "footer",
            },
        )
        assert made.status_code == 201, made.text

        promoted = await client.put(
            "/api/pages/about",
            json={
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "nav_area": "header",
            },
        )
        assert promoted.status_code == 200, promoted.text
        assert promoted.json()["nav_area"] == "header"

        # …and the cap still bites at SIX.
        sixth = await _create_pillar(client, "pillar-5")
    assert sixth.status_code == 422


@pytest.mark.asyncio
async def test_child_under_footer_page_rejected(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """A child may only hang off a PILLAR — never a footer page (John, 2026-09-11).

    `_resolve_parent_id` proves TOP-LEVEL, and top-level is weaker than pillar: footer
    and private pages are top-level too. So `privacy` resolved as a valid parent and
    `privacy/about` existed — a page reachable at a path no navigation offers, gone from
    the footer it used to sit in, and 404 at the URL everything linked to. That is how
    johnhiemstra.com's About page vanished.
    """
    async with admin_client as client:
        made = await client.post(
            "/api/pages",
            json={
                "slug": "privacy",
                "title": "Privacy",
                "html": "",
                "js": "",
                "scss": "",
                "nav_area": "footer",
            },
        )
        assert made.status_code == 201, made.text

        under_footer = await client.post(
            "/api/pages",
            json={"slug": "about", "title": "About", "parent_slug": "privacy"},
        )
    assert under_footer.status_code == 422, under_footer.text
    assert under_footer.json()["error"]["code"] == "PARENT_NOT_PILLAR", under_footer.text


@pytest.mark.asyncio
async def test_reparent_onto_footer_page_rejected_and_escape_still_works(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """Moving an existing page UNDER a footer page is refused — and a page that is
    already stuck under one can still be moved back out.

    The second half is the point. A guard written as "this parent is invalid, full stop"
    would refuse every save of an already-misplaced page, including the save that rescues
    it. Guarding on an actual CHANGE of parent is what keeps the exit open.
    """
    async with admin_client as client:
        for slug, nav in (("privacy", "footer"), ("digital", "header")):
            r = await client.post(
                "/api/pages",
                json={
                    "slug": slug,
                    "title": slug.title(),
                    "html": "",
                    "js": "",
                    "scss": "",
                    "nav_area": nav,
                },
            )
            assert r.status_code == 201, r.text
        r = await client.post(
            "/api/pages",
            json={"slug": "about", "title": "About", "parent_slug": "digital"},
        )
        assert r.status_code == 201, r.text

        moved = await client.put(
            "/api/pages/digital/about",
            json={
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "parent_slug": "privacy",
            },
        )
        assert moved.status_code == 422, moved.text
        assert moved.json()["error"]["code"] == "PARENT_NOT_PILLAR"

        # …and back out to top-level is still allowed.
        out = await client.put(
            "/api/pages/digital/about",
            json={"title": "About", "html": "", "js": "", "scss": "", "parent_slug": None},
        )
    assert out.status_code == 200, out.text
    assert out.json()["parent_slug"] is None
