"""FOOTERNAV — `pages.nav_area` placement + seeded footer pages (privacy, about).

Revision ID: 20260709_0025
Revises: 20260704_0024
Create Date: 2026-07-09

Adds the footer-navigation placement discriminator, CORE — it ships in EVERY
instance. Purely additive to the existing pillar/child machinery: the create/edit
"Parent" select already offers 'Pillar' (a top-level header page) and each pillar
(a child under it); `nav_area` lets that same select also offer 'Footer' and
'Private' WITHOUT changing how pillars or children behave.

One column + one CHECK + two seed rows:

  1. `nav_area` — TEXT NOT NULL, server_default 'header', CHECK ∈
     ('header','footer','private'). Added NOT NULL with a server_default, so
     Postgres backfills every existing row to 'header' — nothing changes on
     upgrade (every current page is a header pillar / child exactly as before).
       - 'header'  = a header pillar (the default; the pre-FOOTERNAV behaviour).
       - 'footer'  = a secondary landing page listed in the FOOTER nav and
                     EXCLUDED from the header (privacy, about, …).
       - 'private' = published-capable but in NO navigation — a deliberate,
                     non-default escape hatch for an unlisted page.
     nav_area is only meaningful for TOP-LEVEL pages; a child renders under its
     header parent regardless. The 5-pillar cap counts only nav_area='header'
     top-level pages, so footer/private pages neither consume nor are limited by
     it (routers/pages.py _pillar_count).

  2. `pages_nav_area_valid` — CHECK nav_area ∈ ('header','footer','private').
     Postgres-only (does not round-trip to the SQLite test path, which uses
     Base.metadata.create_all) — same pattern as pages.status / pages.layout /
     pages.page_mode. The test path exercises the values through the Pydantic
     schema + router, not the DB CHECK.

  3. Seed `about` + `privacy` (footer) and `thank-you` (private) — top-level,
     PUBLISHED, with light starter copy (content_mode='code' so the seeded HTML
     renders). Every generated instance ships a two-item footer menu plus one
     Unlisted example, so all three Pages-list sections (Header/Footer/Unlisted) are
     represented — the same "seed a real, editable starter, not lorem" idiom as the
     home row (migration 0001). Seed runs only on the migration (Postgres/Docker)
     path, not the SQLite create_all test DB — tests that need these pages create them.

Reversibility (DOD-1): downgrade deletes the three seed rows, drops the CHECK, then
drops the column. Those seeded pages are the only rows removed; no core page content
authored after seeding is touched by the column drop beyond nav_area itself (a
pre-0025 schema has no concept of footer placement).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260709_0025"
down_revision = "20260704_0024"
branch_labels = None
depends_on = None

_NAV_AREA_CHECK = "pages_nav_area_valid"

# Starter copy for the two seeded footer pages. Real, editable skeletons (not
# lorem) with an explicit placeholder marker and an "edit through /workbench" hint —
# the same honest-placeholder discipline as the seeded home composition (0001).
_PRIVACY_HTML = (
    "<!-- placeholder privacy page — seeded by FOOTERNAV (migration 0025). "
    "Replace with your real privacy statement through /workbench. -->\n"
    "<section>\n"
    "  <h1>Privacy</h1>\n"
    "  <p>This page describes how this site handles your information. Edit it "
    "through /workbench to state what you collect, why, and how to reach you.</p>\n"
    "</section>\n"
)
_ABOUT_HTML = (
    "<!-- placeholder about page — seeded by FOOTERNAV (migration 0025). "
    "Replace with your real story through /workbench. -->\n"
    "<section>\n"
    "  <h1>About</h1>\n"
    "  <p>Tell visitors who you are and what you do. Edit this page through "
    "/workbench to make it your own.</p>\n"
    "</section>\n"
)

# One INSERT per seed row. Columns not named take their server_default
# (layout='child', page_mode='navigation', hero_layout='simple_text', …). We set
# content_mode='code' explicitly so the seeded HTML renders (the default 'blocks'
# would render an empty page), status='published' so the footer links resolve,
# and nav_area='footer' to place them in the footer menu (and out of the header).
_SEED_SQL = sa.text(
    "INSERT INTO pages "
    "(slug, title, html, js, scss, sort_order, is_home, status, nav_area, content_mode) "
    "VALUES (:slug, :title, :html, '', '', :sort_order, FALSE, 'published', 'footer', 'code')"
)

# One UNLISTED example (nav_area='private'): published + reachable at its URL, but in
# NO menu — the deliberate escape hatch. Seeding one lets a fresh instance show all
# three Pages-list sections (Header / Footer / Unlisted) and demonstrates a real use
# (a form's thank-you page). Same INSERT shape as the footer seed, nav_area='private'.
_THANKYOU_HTML = (
    "<!-- placeholder thank-you page — seeded by FOOTERNAV (migration 0025). An "
    "UNLISTED example: published and reachable at /thank-you, but in no menu. -->\n"
    "<section>\n"
    "  <h1>Thank you</h1>\n"
    "  <p>Your message is on its way — we'll be in touch soon. Point a form's "
    "confirmation here, or edit this page through /workbench.</p>\n"
    "</section>\n"
)
_UNLISTED_SQL = sa.text(
    "INSERT INTO pages "
    "(slug, title, html, js, scss, sort_order, is_home, status, nav_area, content_mode) "
    "VALUES (:slug, :title, :html, '', '', :sort_order, FALSE, 'published', 'private', 'code')"
)


def upgrade() -> None:
    op.add_column(
        "pages",
        sa.Column(
            "nav_area",
            sa.String(),
            nullable=False,
            server_default=sa.text("'header'"),
        ),
    )
    op.create_check_constraint(
        _NAV_AREA_CHECK,
        "pages",
        "nav_area IN ('header', 'footer', 'private')",
    )
    # Seed the default footer menu: About first, then Privacy (footer convention;
    # the client reorders in /workbench). sort_order lives in the shared top-level
    # group but the header/footer menus filter by nav_area, so these never affect
    # pillar ordering.
    op.execute(_SEED_SQL.bindparams(slug="about", title="About", html=_ABOUT_HTML, sort_order=0))
    op.execute(_SEED_SQL.bindparams(slug="privacy", title="Privacy", html=_PRIVACY_HTML, sort_order=1))
    # One Unlisted (private) example so all three Pages-list sections are represented.
    op.execute(
        _UNLISTED_SQL.bindparams(slug="thank-you", title="Thank You", html=_THANKYOU_HTML, sort_order=0)
    )


def downgrade() -> None:
    op.execute("DELETE FROM pages WHERE slug IN ('about', 'privacy') AND nav_area = 'footer'")
    op.execute("DELETE FROM pages WHERE slug = 'thank-you' AND nav_area = 'private'")
    op.drop_constraint(_NAV_AREA_CHECK, "pages", type_="check")
    op.drop_column("pages", "nav_area")
