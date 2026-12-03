"""A client instance starts with Home, About, Privacy — nothing else, all Panels.

Revision ID: 20260726_0035
Revises: 20260724_0034
Create Date: 2026-07-26

John, 2026-07-26: "client site should start with Home, About, Privacy — that's it —
all of them config as simple text pattern using Panels. no example fluff to delete."

WHAT WAS WRONG. A generated client site booted with EIGHT pages, and most of them were
JHC's material rather than the client's:

  - `services` + `web-design` + `brand-identity` + `seo-content` (migration 0027) — an
    agency service list, PUBLISHED, in the client's header nav. A jazz club shipped with
    "Web Design" and "SEO & Content" in its menu until someone deleted them.
  - `thank-you` (migration 0025) — described in its own seed as "an UNLISTED example".
    Nothing in the codebase references it; it is a demonstration, not a dependency.
  - `home`'s demo stack (migrations 0028/0029/0030) — a reviews feed, a video, and a
    blockquote reading "The best websites feel inevitable" attributed to *JHC / John
    Hiemstra*. Another company's marketing copy, on the client's home page.
  - `about` and `privacy` were `content_mode='code'` — raw HTML buffers, not Panels, so
    the first thing a client did in the editor was meet a code surface.

Every one of these was a reasonable "seed a real, editable starter, not lorem" decision
in isolation. Together they made the default state something the client has to clean up
before it is theirs, which is the opposite of a starter.

WHAT SHIPS NOW: three pages — Home (header), About and Privacy (footer) — each in Panels
mode with one plain Section the client edits. No pillar, no children, no unlisted example,
no agency copy.

WHERE THE DEMO CONTENT WENT: it is not deleted from the product, it is RELOCATED to the
reference build. `core.bootstrap.ensure_seed_media` recreates the services pillar, its
children, and their cover photographs when (and only when) an instance was scaffolded
`--seed-media` — a JHC reference/demo instance. Feature demonstration still lives in seed
data, as it should; it just no longer lives in client work.

DESTRUCTIVE, DELIBERATELY, AND SAFE HERE. This deletes seeded rows an operator could in
principle have edited. Every instance today is a disposable dev scaffold or a JHC
reference build — no client instance is deployed — and a fresh scaffold runs this chain
from empty, which is the case that matters. Downgrade restores the rows' STRUCTURE, not
any edits made to them; that is the honest limit of reversibility for a content seed.
"""

from __future__ import annotations

import json

from alembic import op
from sqlalchemy import text

revision = "20260726_0035"
down_revision = "20260724_0034"
branch_labels = None
depends_on = None


def _section(heading: str, body: str) -> str:
    """One Panels Section — an h2 headline over a paragraph. The shape the editor emits."""
    return json.dumps(
        [
            {
                "type": "section",
                "headline": {"type": "h2", "inlines": [{"text": heading}]},
                "content": [{"type": "p", "inlines": [{"text": body}]}],
            }
        ]
    )


_HOME_BODY = (
    "This is your home page. Edit it in the workbench — add sections, images, "
    "galleries, and video as you need them."
)
_ABOUT_BODY = (
    "Tell visitors who you are and what you do. Edit this page through /workbench "
    "to make it your own."
)
_PRIVACY_BODY = (
    "This page describes how this site handles your information. Edit it through "
    "/workbench to state what you collect, why, and how to reach you."
)

# Panels mode + a single Section, and html cleared. The API enforces one source of
# content: in Blocks mode a non-empty `html` is a 422, so leaving the old buffer behind
# would make these rows unsaveable through the editor.
_TO_PANELS = text(
    "UPDATE pages SET content_mode = 'blocks', blocks = CAST(:blocks AS jsonb), "
    "html = '', js = '', scss = '' WHERE slug = :slug"
)


def upgrade() -> None:
    # 1. The agency service example (migration 0027). Children first — parent_id is FK.
    op.execute(
        "DELETE FROM pages WHERE parent_id = "
        "(SELECT id FROM pages WHERE slug = 'services' AND parent_id IS NULL)"
    )
    op.execute("DELETE FROM pages WHERE slug = 'services' AND parent_id IS NULL")

    # 2. The unlisted-page example (migration 0025). An example, not a dependency —
    #    nothing in the codebase links to it.
    op.execute("DELETE FROM pages WHERE slug = 'thank-you' AND nav_area = 'private'")

    # 3. The three that stay, each a plain Section in Panels mode. Home keeps its
    #    Panels mode and loses the demo stack appended by 0028/0029/0030.
    op.execute(_TO_PANELS.bindparams(slug="home", blocks=_section("Welcome", _HOME_BODY)))
    op.execute(_TO_PANELS.bindparams(slug="about", blocks=_section("About", _ABOUT_BODY)))
    op.execute(_TO_PANELS.bindparams(slug="privacy", blocks=_section("Privacy", _PRIVACY_BODY)))


def downgrade() -> None:
    """Restore the example STRUCTURE. Edits made to those rows are not recoverable —
    a content seed cannot un-delete what an operator wrote after it ran."""
    body = (
        "<!-- placeholder page — restored by migration 0035's downgrade. -->\n"
        "<section>\n  <h1>{title}</h1>\n  <p>{blurb}</p>\n</section>\n"
    )
    op.execute(
        text(
            "INSERT INTO pages (slug, title, html, js, scss, sort_order, is_home, status, "
            "nav_area, content_mode) VALUES ('services', 'Services', :html, '', '', 1, FALSE, "
            "'published', 'header', 'code')"
        ).bindparams(html=body.format(title="Services", blurb="What we do, and how we do it."))
    )
    for i, (slug, title, blurb) in enumerate(
        [
            ("web-design", "Web Design", "Sites built by hand, tuned to load fast and read clearly."),
            ("brand-identity", "Brand Identity", "Marks, type, and colour that make the work unmistakably yours."),
            ("seo-content", "SEO & Content", "Words and structure that help people — and assistants — find you."),
        ]
    ):
        op.execute(
            text(
                "INSERT INTO pages (slug, title, html, js, scss, sort_order, is_home, status, "
                "content_mode, parent_id) VALUES (:slug, :title, :html, '', '', :sort_order, FALSE, "
                "'published', 'code', (SELECT id FROM pages WHERE slug = 'services' AND "
                "parent_id IS NULL))"
            ).bindparams(slug=slug, title=title, html=body.format(title=title, blurb=blurb), sort_order=i)
        )
    op.execute(
        text(
            "INSERT INTO pages (slug, title, html, js, scss, sort_order, is_home, status, "
            "nav_area, content_mode) VALUES ('thank-you', 'Thank You', :html, '', '', 0, FALSE, "
            "'published', 'private', 'code')"
        ).bindparams(html=body.format(title="Thank You", blurb="Thanks — we'll be in touch."))
    )
