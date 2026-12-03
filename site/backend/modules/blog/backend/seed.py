"""Blog seed-pillar registration (BLOG-01, ADR-0039 §1).

Registers the module's `/blog` pillar on the CORE seed-pillar registry as a boot-time
import side-effect — the exact idiom the Providers module uses for its feed provider
(`providers/backend/feeds.py` registers on import; `router.py` imports it). The blog
`router.py` imports THIS module (`from . import seed`), so importing the vendored blog
backend registers the pillar; `core.bootstrap.ensure_seed_pillars` then inserts it at
startup if absent.

No table, no migration (ADR-0040 `no-table`): the `/blog` pillar is a normal CORE `pages`
row (ADR-0010's one-page model), seeded at boot. This module contributes only the
DECLARATION that it should exist.

`page_mode='module'`, `module_key='blog'` is load-bearing downstream: BLOG-03 suppresses
the nav-child flood by keying on module-mode pillars, and BLOG-04 mounts the blog index
through the standard module page-mount. `status='draft'` is the SeedPillar default — a
brand-new blog with no posts is born draft (published by the operator when there is
something to show); a draft `/blog` parent also keeps every child out of syndication and
the tag hubs until then (ADR-0039's draft-parent obligation — the safe default).
"""

from __future__ import annotations

from core.seed_pillars import SeedPillar, register_seed_pillar

# The module key MUST match module.json's `name` ("blog") and the mount.page_key — it is
# what `page_mode='module'` pages carry as `module_key`, and what BLOG-03/04 key on.
MODULE_KEY = "blog"

# Boot-time registration (side-effect of importing the vendored blog backend). Idempotent
# by module_key, so a re-import is harmless. `status` takes the SeedPillar default ('draft'
# — see the module docstring).
#
# `nav_area='footer'` is EXPLICIT and reverses ADR-0039 §1's "modules take a header pillar
# spot" for this module (ADR-0074, John 2026-08-08). A header pillar is a scarce resource —
# MAX_PILLARS is five — and blog is a utility destination on most sites rather than one of
# the five things a business leads with. Spending a slot on it made the Journal tier's own
# shape unbuildable: four content pillars + providers + blog is six, and Bloom's ACCEPTED
# sitemap lost its fourth pillar and all five of its children at seed time (BACKLOG-0045).
#
# Footer is also the reversible direction. A site that genuinely leads with its blog moves
# the pillar to the header with one PUT and spends the slot deliberately; a site that did
# not want to spend one cannot get it back after the seeder has already refused the pages
# it was for.
#
# Exported as a NAMED constant rather than built inline so tests can re-register THIS
# declaration under registry isolation instead of a hand-built copy of it. The copies were
# how BACKLOG-0045 survived a green suite: three tests asserted `nav_area == "header"` on a
# SeedPillar they had just constructed with the dataclass default, so they would have passed
# whatever this module actually declared.
BLOG_PILLAR = SeedPillar(
    module_key=MODULE_KEY,
    slug="blog",
    title="Blog",
    nav_area="footer",
)

register_seed_pillar(BLOG_PILLAR)
