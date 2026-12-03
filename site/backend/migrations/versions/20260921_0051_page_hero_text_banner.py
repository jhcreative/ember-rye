"""BACKLOG-0148 — a fourth `hero_layout`: `text_banner`.

The Text Hero's composition (eyebrow / h1 / standfirst / CTA / code slot) without the
arrival: no settle spacer, no docked lockup, no scroll cue, the site header stays. The
first custom-code client page (rockstarblends /speaker) could not use Tailor's hero at all
because the composition always came with the behaviour; it fell back to `simple_text` with
the site layer painting the h1 as a masthead — a different composition.

A fourth VALUE, not a flag on `text_hero` (Jony's read on the ticket): `hero_layout` is the
presentation template, and every reader that asks "does a hero render here" must keep
reading one field. The CHECK from migration 0016 is the storage backstop and is widened;
nothing else changes — `hero_text` and `hero_media_id` carry the banner's copy and ground
exactly as they carry the hero's.

Revision ID: 20260921_0051
Revises: 20260918_0050
"""

from __future__ import annotations

from alembic import op

revision = "20260921_0051"
down_revision = "20260918_0050"
branch_labels = None
depends_on = None

_HERO_LAYOUT_CHECK = "pages_hero_layout_valid"


def upgrade() -> None:
    op.drop_constraint(_HERO_LAYOUT_CHECK, "pages", type_="check")
    op.create_check_constraint(
        _HERO_LAYOUT_CHECK,
        "pages",
        "hero_layout IN ('image_hero', 'text_hero', 'text_banner', 'simple_text')",
    )


def downgrade() -> None:
    # A banner page cannot survive the narrower CHECK; it falls back to the layout the
    # site layer painted before 0148 existed, keeping its copy (hero_text is untouched).
    op.execute("UPDATE pages SET hero_layout = 'simple_text' WHERE hero_layout = 'text_banner'")
    op.drop_constraint(_HERO_LAYOUT_CHECK, "pages", type_="check")
    op.create_check_constraint(
        _HERO_LAYOUT_CHECK,
        "pages",
        "hero_layout IN ('image_hero', 'text_hero', 'simple_text')",
    )
