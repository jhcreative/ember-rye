"""FOOTERNAV — seed an example Services pillar with three child pages.

Revision ID: 20260710_0027
Revises: 20260709_0026
Create Date: 2026-07-10

Seeds a realistic HEADER pillar that HAS children, so a fresh instance ships a
worked example of the two-level nav (pillar → child → `site.com/services/web-design`)
— the structure the Pages list and the header dropdown are built around. Content is
starter/example (JHC creative-services theme), published with a light placeholder
body the client edits or deletes. Same "seed a real, editable starter, not lorem"
idiom as the home / about / privacy rows (migrations 0001, 0025).

  - `services` — top-level, nav_area='header', published (a header pillar).
  - `web-design`, `brand-identity`, `seo-content` — children of `services`
    (parent_id → services), published, sort_order 0..2.

Seed runs only on the migration (Postgres/Docker) path, not the SQLite create_all
test DB — tests that need these pages create them.

Reversibility (DOD-1): downgrade deletes the three children then the parent (FK-safe
order). These four rows are the only thing removed.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260710_0027"
down_revision = "20260709_0026"
branch_labels = None
depends_on = None


def _body(title: str, blurb: str) -> str:
    return (
        f"<!-- placeholder {title} page — seeded by FOOTERNAV (migration 0027). "
        "Replace or delete it through /workbench. -->\n"
        "<section>\n"
        f"  <h1>{title}</h1>\n"
        f"  <p>{blurb}</p>\n"
        "</section>\n"
    )


# One INSERT for the pillar; unnamed columns take their server_default (layout
# 'child', page_mode 'navigation', hero_layout 'simple_text', …). content_mode
# 'code' so the seeded HTML renders; status 'published'; nav_area 'header'.
_PILLAR_SQL = sa.text(
    "INSERT INTO pages "
    "(slug, title, html, js, scss, sort_order, is_home, status, nav_area, content_mode) "
    "VALUES ('services', :title, :html, '', '', 1, FALSE, 'published', 'header', 'code')"
)

# Children reference the pillar by id (resolved from the just-inserted 'services'
# top-level row). parent_id is what nests them under Services (the /services/<slug>
# URL + the header dropdown); their own nav_area is inert (they ride the pillar).
_CHILD_SQL = sa.text(
    "INSERT INTO pages "
    "(slug, title, html, js, scss, sort_order, is_home, status, content_mode, parent_id) "
    "VALUES (:slug, :title, :html, '', '', :sort_order, FALSE, 'published', 'code', "
    "(SELECT id FROM pages WHERE slug = 'services' AND parent_id IS NULL))"
)

_CHILDREN = [
    ("web-design", "Web Design", "Sites built by hand, tuned to load fast and read clearly."),
    ("brand-identity", "Brand Identity", "Marks, type, and colour that make the work unmistakably yours."),
    ("seo-content", "SEO & Content", "Words and structure that help people — and assistants — find you."),
]


def upgrade() -> None:
    op.execute(_PILLAR_SQL.bindparams(title="Services", html=_body("Services", "What we do, and how we do it.")))
    for i, (slug, title, blurb) in enumerate(_CHILDREN):
        op.execute(
            _CHILD_SQL.bindparams(slug=slug, title=title, html=_body(title, blurb), sort_order=i)
        )


def downgrade() -> None:
    op.execute(
        "DELETE FROM pages WHERE parent_id = "
        "(SELECT id FROM pages WHERE slug = 'services' AND parent_id IS NULL)"
    )
    op.execute("DELETE FROM pages WHERE slug = 'services' AND parent_id IS NULL")
