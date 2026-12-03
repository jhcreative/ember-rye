"""Providers module — a provider's FEATURED SERVICE (John, 2026-08-12).

Revision ID: 20260812_0031
Revises: 20260810_0030
Create Date: 2026-08-12

MODULE-OWNED migration (ADR-0029 §2, ADR-0038), the module's FIFTH, chaining onto the
image-rename (0030) and staying on the `providers` branch. It touches only its own
tables, so it declares no `depends_on`; the module head advances to this revision.

WHY. `contact_website` is a provider's PROFILE link — it opens their booking page and
leaves the visitor to find the right appointment among as many as 27. A page about one
service wants the calendar for THAT appointment. So a provider gains one featured
service: a service they offer, plus a deep link straight to it.

    contact_website        -> .../staff_member/36                 (their whole menu)
    featured_service_url   -> .../staff_member/36/treatment/20     (one appointment)

The rule this exists for (FEEDS-04): when a feed is scoped to a specific service and a
provider's featured service MATCHES that service, the record links to the featured URL;
otherwise it falls back to the profile link. The match is what keeps a Music Therapy feed
from handing out an Initial Consultation link — a correct-looking URL to the wrong
appointment.

WHY ONE FEATURED SERVICE AND NOT A URL PER (PROVIDER, SERVICE). The honest cardinality is
provider x service, and a column on `mod_providers_provider_service` would model it
exactly. It is also a lot of schema and a lot of editor for a practice where one service
is the front door and the rest are booked after a conversation. The join-table version
stays available if a second service ever needs its own link; this migration does not
block it, because moving to it is an additive column there plus a backfill from here.

TWO COLUMNS, NOT ONE, AND BOTH NULLABLE. The slug alone would let an author feature a
service with no link (a promise with nothing behind it); the URL alone would not say
which service it belongs to, so nothing could decide when to use it. Either half without
the other is inert, and the API edge is where that is refused — a partial pair here is a
state the DB tolerates and the schema rejects, which is the right split: storage stays
honest about what it holds, validation stays the one place that decides what is coherent.

ON DELETE SET NULL, NOT CASCADE — the load-bearing choice in this file. `featured_service_id`
references `mod_providers_service`, and a CASCADE there would DELETE THE PROVIDER when an
author tidied up a service vocabulary. Deleting a service must cost that service and
nothing else. It matches `image_media_id`'s posture (a deleted portrait leaves the person)
and the module's existing rule that a service delete detaches rather than destroys.

Note the URL is NOT dropped when the service is: SET NULL clears the id and leaves the
string. That is deliberate — the pair is then incoherent, the API refuses to return it as
a featured service, and the author sees a URL waiting for a service rather than silently
losing a link they pasted. A cleanup pass can null it; nothing reads it meanwhile.

REVERSIBILITY is exact: downgrade drops both columns. No data moves in either direction.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260812_0031"
down_revision = "20260810_0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mod_providers_provider",
        sa.Column("featured_service_id", sa.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "mod_providers_provider",
        sa.Column("featured_service_url", sa.Text(), nullable=True),
    )
    op.create_foreign_key(
        "mod_providers_provider_featured_service_id_fkey",
        "mod_providers_provider",
        "mod_providers_service",
        ["featured_service_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(
        "mod_providers_provider_featured_service_id_fkey",
        "mod_providers_provider",
        type_="foreignkey",
    )
    op.drop_column("mod_providers_provider", "featured_service_url")
    op.drop_column("mod_providers_provider", "featured_service_id")
