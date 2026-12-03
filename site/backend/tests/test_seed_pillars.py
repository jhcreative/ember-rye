"""Core seed-pillar mechanism (BLOG-01, ADR-0039 §1) — the GENERIC boot-seed seam.

These test `core.seed_pillars` + `core.bootstrap.ensure_seed_pillars` with a STUB pillar —
core names nothing blog-specific (Cesar's requirement), so the mechanism is proven here with
a fabricated module, and the Blog module's own registration is proven in
`modules/blog/backend/tests/` (a scaffolded-instance test, like Providers').

AC map (BLOG-01, AC-BLOG01.07 + Angela's test asks):
  - idempotency (two boots → one page)          → test_seed_is_idempotent_two_boots_one_page
  - never overwrites an author's edits           → test_reboot_never_overwrites_operator_edits
  - page_mode='module' + module_key              → test_seeded_pillar_is_module_mode
  - counts against MAX_PILLARS                    → test_seeded_pillar_counts_against_max_pillars
  - published/draft default (draft, justified)   → test_seeded_pillar_defaults_to_draft
  - byte-clean when no module registered a pillar → test_empty_registry_seeds_nothing
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.bootstrap import ensure_seed_pillars
from core.seed_pillars import (
    SeedPillar,
    register_seed_pillar,
    seed_pillars,
    set_seed_pillars_for_test,
    snapshot_seed_pillars,
)
from models import Page

pytestmark = pytest.mark.usefixtures("seed_home")


@pytest.fixture(autouse=True)
def _isolate_registry() -> Iterator[None]:
    """PQ-7 clean state: the seed-pillar registry is a module-global. Snapshot it before each
    test and restore after, so a stub registration never leaks into another test (and the
    empty-registry test sees a genuinely empty map). Same seam as tag_syndication's."""
    saved = snapshot_seed_pillars()
    set_seed_pillars_for_test({})
    try:
        yield
    finally:
        set_seed_pillars_for_test(saved)


_STUB = SeedPillar(module_key="stubmod", slug="stubpillar", title="Stub Pillar")


async def _page(session: AsyncSession, slug: str) -> Page | None:
    return (
        await session.execute(
            select(Page).where(Page.slug == slug, Page.parent_id.is_(None))
        )
    ).scalar_one_or_none()


async def _header_pillar_count(session: AsyncSession) -> int:
    """Mirror routers/pages._pillar_count — non-home, top-level, header pages."""
    return int(
        (
            await session.execute(
                select(func.count())
                .select_from(Page)
                .where(
                    Page.parent_id.is_(None),
                    Page.is_home.is_(False),
                    Page.nav_area == "header",
                )
            )
        ).scalar_one()
    )


# ---- Registry unit behavior ------------------------------------------------


def test_register_and_list_round_trip() -> None:
    register_seed_pillar(_STUB)
    assert _STUB in seed_pillars()


def test_registration_is_idempotent_by_module_key() -> None:
    """Re-registering the same module_key replaces, never duplicates (import-safe)."""
    register_seed_pillar(_STUB)
    register_seed_pillar(SeedPillar(module_key="stubmod", slug="stubpillar", title="Renamed"))
    pillars = [p for p in seed_pillars() if p.module_key == "stubmod"]
    assert len(pillars) == 1
    assert pillars[0].title == "Renamed"


def test_seed_pillar_defaults() -> None:
    """A module pillar is a header pillar (counts against the cap) and born draft."""
    assert _STUB.nav_area == "header"
    assert _STUB.status == "draft"


# ---- ensure_seed_pillars behavior ------------------------------------------


async def test_seeded_pillar_is_module_mode(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-BLOG01.07 — the seeded pillar is page_mode='module' with the module's key. This is
    load-bearing: BLOG-03 keys nav-suppression on module-mode, BLOG-04 mounts via it."""
    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)

    page = await _page(db_session, "stubpillar")
    assert page is not None
    assert page.page_mode == "module"
    assert page.module_key == "stubmod"
    assert page.title == "Stub Pillar"
    assert page.parent_id is None
    assert page.is_home is False
    # System seed — no operator authored it (honest NULL, not a fake email).
    assert page.author is None
    assert page.last_edited_by is None


async def test_seeded_pillar_defaults_to_draft(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """The published-vs-draft decision: DRAFT. A brand-new module pillar with no content is
    born draft like every other new page (only `home` is special-cased published); the
    operator publishes it when there's something to show, and while draft it is out of the
    public nav AND a draft parent keeps its children out of syndication/hubs (ADR-0039)."""
    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)
    page = await _page(db_session, "stubpillar")
    assert page is not None
    assert page.status == "draft"


async def test_seed_is_idempotent_two_boots_one_page(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC — idempotency: two boots seed exactly ONE pillar page, never a duplicate."""
    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)
    await ensure_seed_pillars(db_session)  # second boot

    count = int(
        (
            await db_session.execute(
                select(func.count()).select_from(Page).where(Page.slug == "stubpillar")
            )
        ).scalar_one()
    )
    assert count == 1


async def test_reboot_never_overwrites_operator_edits(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC — the never-overwrite guarantee (mirrors ensure_bootstrap_user). An operator's
    later edits to the pillar (title, published status) SURVIVE a reboot — the seed is
    insert-if-absent, never a resync."""
    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)

    # Operator edits: renames it and publishes it.
    page = await _page(db_session, "stubpillar")
    assert page is not None
    page.title = "My Renamed Blog"
    page.status = "published"
    await db_session.commit()

    # Reboot.
    await ensure_seed_pillars(db_session)

    page = await _page(db_session, "stubpillar")
    assert page is not None
    assert page.title == "My Renamed Blog"  # not reset to "Stub Pillar"
    assert page.status == "published"  # not reset to draft


async def test_empty_registry_seeds_nothing(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC — byte-clean boot when no module registered a pillar (the Blog-absent case). The
    registry is empty → ensure_seed_pillars is a no-op → no extra page beyond seeded home."""
    assert seed_pillars() == []
    await ensure_seed_pillars(db_session)

    non_home = int(
        (
            await db_session.execute(
                select(func.count()).select_from(Page).where(Page.is_home.is_(False))
            )
        ).scalar_one()
    )
    assert non_home == 0  # only the seed_home row exists


async def test_seed_appends_after_existing_pillars(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """sort_order = max(top-level, non-home) + 1 — the pillar lands LAST in the header, the
    same next-sort rule the create route uses."""
    db_session.add(
        Page(slug="existing", title="Existing", nav_area="header", sort_order=3, status="published")
    )
    await db_session.commit()

    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)
    page = await _page(db_session, "stubpillar")
    assert page is not None
    assert page.sort_order == 4


# ---- MAX_PILLARS interaction (Angela's explicit ask) -----------------------


async def test_seeded_pillar_counts_against_max_pillars(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC — the seeded pillar COUNTS against MAX_PILLARS. On a fresh instance (0 pillars) the
    seed produces exactly 1 header pillar, which _pillar_count includes — so it consumes one
    of the MAX_PILLARS slots for subsequent interactive pillar creation."""
    assert await _header_pillar_count(db_session) == 0  # only home
    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)
    assert await _header_pillar_count(db_session) == 1


async def test_seeded_pillar_consumes_a_slot_in_the_route_cap(
    db_session: AsyncSession,
    admin_client: object,
    _override_get_session_dep: None,
) -> None:
    """AC (the interaction asserted end-to-end): after the seed, the create route's cap gate
    counts the blog pillar. With MAX_PILLARS=5 and 1 seeded, an operator may create 4 more
    header pillars (total 5) and the 5th more (the 6th) is rejected PILLAR_LIMIT — proving the
    seeded pillar is one of the five, not free."""
    import httpx

    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)  # 1 pillar

    assert isinstance(admin_client, httpx.AsyncClient)
    async with admin_client as client:
        # 4 more → total 5 (the cap). All succeed.
        for i in range(4):
            r = await client.post("/api/pages", json={"slug": f"p{i}", "title": f"P{i}"})
            assert r.status_code == 201, r.json()
        # The 6th header pillar is rejected — the seeded blog pillar consumed slot 1.
        over = await client.post("/api/pages", json={"slug": "p5", "title": "P5"})
    assert over.status_code == 422
    assert over.json()["error"]["code"] == "PILLAR_LIMIT"


async def test_seed_is_guaranteed_even_at_cap_the_unreachable_edge(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """The MAX_PILLARS edge, asserted and documented (Angela: "flag it, don't paper over").

    The seed does NOT enforce the cap — the pillar is the module's install contract
    (BLOG-02/03/04 REQUIRE /blog to exist), so it is GUARANTEED. If a site somehow already
    had MAX_PILLARS header pillars when the module first booted, the seed still creates the
    pillar (a 6th) rather than silently leaving the module half-installed with no pillar
    (which would be the worse failure — AC-BLOG01.04's "no half-configured module").

    This state is UNREACHABLE via the deterministic scaffold: Blog is chosen at build time
    and seeded on FIRST boot, before any operator page exists (0 pillars then). The test
    proves the guarantee holds regardless, and documents that the tension is theoretical."""
    for i in range(5):  # a hand-built at-cap site (cannot arise before first boot)
        db_session.add(
            Page(
                slug=f"pre{i}",
                title=f"Pre{i}",
                nav_area="header",
                sort_order=i,
                status="published",
            )
        )
    await db_session.commit()
    assert await _header_pillar_count(db_session) == 5

    register_seed_pillar(_STUB)
    await ensure_seed_pillars(db_session)

    # The pillar is guaranteed — created even over the cap (the module must have its pillar).
    page = await _page(db_session, "stubpillar")
    assert page is not None
    assert await _header_pillar_count(db_session) == 6


# ---- B-1 (v1.1.6 cold review): a renamed pillar is still the pillar ---------


async def test_renamed_pillar_is_never_reseeded(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """B-1: the operator renames the seeded `/blog` to `/portfolio` (0501). The next boot must
    see the module already mounted and seed nothing, or two top-level pages mount the module
    and every one-pillar lookup raises MultipleResultsFound. Presence is the mount, not the slug."""
    blog = SeedPillar(module_key="blog", slug="blog", title="Blog")
    register_seed_pillar(blog)
    await ensure_seed_pillars(db_session)

    page = await _page(db_session, "blog")
    assert page is not None
    page.slug = "portfolio"  # the rename
    await db_session.commit()

    await ensure_seed_pillars(db_session)  # the next boot

    mounts = (
        await db_session.execute(
            select(Page.slug).where(
                Page.parent_id.is_(None),
                Page.page_mode == "module",
                Page.module_key == "blog",
            )
        )
    ).scalars().all()
    assert mounts == ["portfolio"]
    assert await _page(db_session, "blog") is None  # nothing sits on the rename's redirect
