"""BACKLOG-0511 — media.alias, a stable name; site_settings.footer_image_media_id, the footer's photograph.

Revision ID: 20261124_0070
Revises: 20261124_0069
Create Date: 2026-11-24

A site layer (Alteration) can point at media only by URL, and a media URL carries the row's
uuid, which a cold rebuild and reseed changes. So a site that wanted a photograph behind its
footer inlined it as base64. The alias is a name the site owns: `GET /api/media/named/{alias}`
redirects to the current uuid URL.

THE ALIAS IS OPT-IN AND NEVER DERIVED (Orly, 2026-11-24). Media has no draft state: an image on
an unpublished page is unreachable only because its uuid cannot be guessed. A name taken from
the upload would make every named upload guessable by dictionary, so the column starts NULL for
every row and only an editor writes it. Naming an image publishes it.

UNIQUE, and NULL-distinct (Postgres treats NULLs as distinct under a plain UNIQUE), so any number
of rows carry none. The CHECK restates the API's shape (core/media_meta.py ALIAS_RE): lowercase
letters and digits in hyphen-joined runs, at most 60 characters, so a writer that skipped the
API still cannot store a name the route could not serve.

`footer_image_media_id` is the media row's id as a string, the shape of `pages.hero_media_id`:
the footer stores the id (Orly), not the alias, because site settings are admin-tier and the id
survives an alias rename. A delete of the row is refused while it is named
(core/media_referrers.py).

NULLABLE, no default, no data step (ADR-0109): no row has an alias and no site a footer image,
which is what every site shows today, so this changes no page (PP-8).

THE DOWNGRADE IS LOSSY of the two columns only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261124_0070"
down_revision = "20261124_0069"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("media", sa.Column("alias", sa.String(), nullable=True))
    op.create_unique_constraint("uq_media_alias", "media", ["alias"])
    op.create_check_constraint(
        "ck_media_alias_shape",
        "media",
        "char_length(alias) <= 60 AND alias ~ '^[a-z0-9]+(-[a-z0-9]+)*$'",
    )
    op.add_column("site_settings", sa.Column("footer_image_media_id", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "footer_image_media_id")
    op.drop_constraint("ck_media_alias_shape", "media", type_="check")
    op.drop_constraint("uq_media_alias", "media", type_="unique")
    op.drop_column("media", "alias")
