"""Ecom module — the product gallery becomes an explicit choice instead of an inference.

Revision ID: 20260806_ecom07
Revises: 20260804_ecom06
Create Date: 2026-08-06

Until now nothing stored WHICH gallery a product page shows above the fold, because
nothing chose one: the renderer took the page's first UNPLACED gallery binding — the first
one the author had NOT placed as an Image block in the body, in blocks mode, with at least
one item. Four invisible rules, and the second one punishes the correct instinct: an author
who wants product images above the fold and PLACES the gallery in the body silently loses
the fold gallery. The system accepted the action, reported success, and rendered the
opposite of the intent (PQ-5) — on the revenue surface of a paid product.

John's ruling (2026-08-06): kill the implicit logic. The gallery config must be explicit
and available in the Commerce context of the product page config, not part of the common
Content tab. This column is where that choice lands.

WHY A NAME AND NOT A MEDIA ID OR AN INDEX. `gallery_name` holds the NAME of one of the
page's `pages.galleries` bindings. The name is the stable handle: it is what the author
typed, what `{{gallery.NAME}}` references, and what core's `renderGallery(name)` resolves.
An index would break the moment a gallery is reordered; a media id would duplicate the
binding's contents into a second place that could then disagree with it.

NULLABLE, AND NULL IS THE DEFAULT FOR EVERY EXISTING ROW. That is a DELIBERATE ONE-TIME
BEHAVIOUR CHANGE, not a silent data change: an instance that relied on the old inference
loses its fold gallery until an author opens Commerce and chooses one. Nothing is written
here by guessing what the old rule would have returned — a guess would be indistinguishable
from an author's decision the moment it was stored, and the whole point of this migration is
that the decision is the author's.

WHY THE CHECK IS SHAPE-ONLY. The constraint mirrors core's `GalleryBinding.name`
(SLUG_REGEX, max 40) and stops there. The DB cannot know whether a name matches a binding
in this page's `galleries` jsonb — that is a cross-row question, so it is enforced at the
API edge (`upsert_sellable` 422s a name that does not resolve, PQ-21) and re-checked
honestly at render (an unknown binding renders nothing rather than a broken slot).

NOT a facet column. Every facet can have pictures, so this sits with the Offer spine and
is excluded from the router's conditional-column NULLing — switching a product from a
physical good to a service keeps its gallery, which is what an author would expect.

Reversibility (DOD-1): downgrade drops the column and the constraint. What is lost is
every author's gallery choice; the galleries themselves live in `pages.galleries` and are
untouched, so the loss is the pointer, not the pictures.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260806_ecom07"
down_revision = "20260804_ecom06"
branch_labels = None
depends_on = None

# Core's gallery-binding name shape (schemas/galleries.GalleryBinding.name → core.pages
# SLUG_REGEX, max_length 40), restated as a SQL check. Duplicated deliberately rather than
# imported: a migration must keep meaning the same thing years after the Python constant it
# was copied from has moved on.
_NAME_SHAPE = "~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'"
_NAME_MAX = 40


def upgrade() -> None:
    op.add_column("sellable_ext", sa.Column("gallery_name", sa.String(), nullable=True))
    op.create_check_constraint(
        "sellable_ext_gallery_name_check",
        "sellable_ext",
        f"gallery_name IS NULL OR (gallery_name {_NAME_SHAPE} AND length(gallery_name) <= {_NAME_MAX})",
    )


def downgrade() -> None:
    op.drop_constraint("sellable_ext_gallery_name_check", "sellable_ext", type_="check")
    op.drop_column("sellable_ext", "gallery_name")
