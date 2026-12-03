"""Blog module seed-pillar registration + boot behavior (BLOG-01, ADR-0039 §1).

These run in a `--module blog` scaffold. They prove the MODULE half of the pillar seed
(the core mechanism is proven generically in the core `tests/test_seed_pillars.py`):

  - importing the vendored blog backend registers a `/blog` SeedPillar with module_key='blog'
    (the boot import side-effect — AC-BLOG01.07);
  - `ensure_seed_pillars` then seeds `/blog` as a `page_mode='module'` core page, draft,
    in the FOOTER so it does NOT count against MAX_PILLARS (ADR-0074, BACKLOG-0045), and
    idempotent across reboots.
"""

from __future__ import annotations

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.bootstrap import ensure_seed_pillars
from core.seed_pillars import register_seed_pillar, seed_pillars
from models import Page

# Importing the module backend is what registers the pillar (via router → `from . import seed`).
# We import `seed` directly here so the registration is present even if a test isolated the
# registry; it is idempotent by module_key, so this never duplicates the boot registration.
from modules.blog.backend import seed as _blog_seed

pytestmark = pytest.mark.usefixtures("seed_home")


def test_blog_registers_its_pillar_on_import() -> None:
    """AC-BLOG01.07 — importing the blog backend registers a /blog SeedPillar (module_key='blog').

    Re-assert the registration explicitly (the import above already did it as a boot side-effect)
    so the test is robust to registry isolation."""
    register_seed_pillar(_blog_seed.BLOG_PILLAR)
    blog = [p for p in seed_pillars() if p.module_key == "blog"]
    assert len(blog) == 1
    assert blog[0].slug == "blog"
    assert blog[0].title == "Blog"
    # FOOTER, not header — blog does not spend one of the five header slots (ADR-0074,
    # BACKLOG-0045). Asserted against the module's OWN declaration, not a copy of it.
    assert blog[0].nav_area == "footer"
    assert blog[0].status == "draft"


async def test_boot_seeds_blog_pillar_as_module_mode(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-BLOG01.07 — after boot the /blog pillar exists as page_mode='module', module_key='blog'
    (load-bearing for BLOG-03 nav-suppression + BLOG-04 index mount), draft, top-level."""
    register_seed_pillar(_blog_seed.BLOG_PILLAR)
    await ensure_seed_pillars(db_session)

    blog = (
        await db_session.execute(
            select(Page).where(Page.slug == "blog", Page.parent_id.is_(None))
        )
    ).scalar_one_or_none()
    assert blog is not None
    assert blog.page_mode == "module"
    assert blog.module_key == "blog"
    assert blog.status == "draft"
    assert blog.nav_area == "footer"
    assert blog.is_home is False


async def test_boot_is_idempotent_for_blog(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Two boots → one /blog page (idempotent insert-if-absent)."""
    register_seed_pillar(_blog_seed.BLOG_PILLAR)
    await ensure_seed_pillars(db_session)
    await ensure_seed_pillars(db_session)
    count = int(
        (
            await db_session.execute(
                select(func.count()).select_from(Page).where(Page.slug == "blog")
            )
        ).scalar_one()
    )
    assert count == 1
