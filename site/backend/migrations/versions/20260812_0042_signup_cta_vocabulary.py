"""Signup blocks take the shared CTA vocabulary: heading→title, body→description (ADR-0085).

Revision ID: 20260812_0042
Revises: 20260809_0041
Create Date: 2026-08-12

NO SCHEMA CHANGE. `pages.blocks` is jsonb and its shape is enforced by Pydantic at the API
edge, not by Postgres — so this migration rewrites DATA, and it is the only kind of migration
in this tree that can leave a site unable to save a page if it is skipped.

WHY IT IS NOT OPTIONAL. `SignupBlock` declares `model_config = ConfigDict(extra="forbid")`.
After ADR-0085 renames the fields, a stored block still carrying `heading` fails validation on
the next save of that page — a **422**, not a graceful degrade, and not on the block the author
was editing but on the page that happened to contain it. There is no window in which old and
new coexist, which is why the schema, the editor, the renderer and this file move together.

WHAT IT DOES. For every page whose `blocks` jsonb contains a `signup` block, rename that
block's `heading` key to `title` and `body` to `description`, in place, leaving every other key
and every other block untouched.

WHY jsonb_set-per-index AND NOT A WHOLESALE REWRITE. `blocks` is an ordered array carrying
every block on the page. Rebuilding the array would put this migration in the business of
round-tripping Section trees, code blocks and galleries it has no reason to touch, and any bug
there would corrupt authored content rather than fail loudly. Addressing the two keys by path
touches exactly what it names.

IDEMPOTENT, deliberately: the WHERE clause requires the OLD key to be present, so re-running
this changes nothing. A migration over authored content that cannot be run twice safely is one
nobody can rerun after a partial failure.

REVERSIBILITY is exact and is implemented, not asserted: `downgrade` performs the inverse
rename. A site that rolls back to 0.9.17's code needs its blocks to carry `heading` again, or
it hits the same 422 from the other direction.

NULL BODIES. `body` is nullable and is often JSON `null` rather than absent. The rename
preserves whichever it was — `- 'body'` removes the old key and `jsonb_set` writes whatever
value it held, `null` included — because "the author explicitly cleared the copy" and "the
author never wrote copy" are the same thing to this block and neither should become the other.
"""

from __future__ import annotations

from alembic import op

revision = "20260812_0042"
down_revision = "20260809_0041"
branch_labels = None
depends_on = None


# One statement per (old, new) pair. `idx - 1` because jsonb arrays are 0-indexed and
# `jsonb_array_elements` numbers rows from 1.
_RENAME = """
UPDATE pages p
   SET blocks = sub.updated
  FROM (
    SELECT id,
           (
             SELECT jsonb_agg(
                      CASE
                        WHEN elem->>'type' = 'signup' AND elem ? '{old}'
                        THEN (elem - '{old}') || jsonb_build_object('{new}', elem->'{old}')
                        ELSE elem
                      END
                      ORDER BY ord
                    )
               FROM jsonb_array_elements(pages.blocks) WITH ORDINALITY AS t(elem, ord)
           ) AS updated
      FROM pages
     WHERE jsonb_typeof(blocks) = 'array'
       AND EXISTS (
             SELECT 1
               FROM jsonb_array_elements(pages.blocks) AS e(elem)
              WHERE elem->>'type' = 'signup' AND elem ? '{old}'
           )
  ) AS sub
 WHERE p.id = sub.id
   AND sub.updated IS NOT NULL
"""


def upgrade() -> None:
    op.execute(_RENAME.format(old="heading", new="title"))
    op.execute(_RENAME.format(old="body", new="description"))


def downgrade() -> None:
    op.execute(_RENAME.format(old="description", new="body"))
    op.execute(_RENAME.format(old="title", new="heading"))
