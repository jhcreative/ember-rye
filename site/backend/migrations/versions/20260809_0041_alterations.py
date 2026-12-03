"""Alterations — the record of how a site was customized, so a rebuild can carry it.

Revision ID: 20260809_0041
Revises: 20260803_0040
Create Date: 2026-08-09

Creates the `alterations` table (ALT-00, ALT-04). An *alteration* is a customer-specific
modification of the house cut — a font pair, a taste set, a site-wide CSS layer — recorded
so it survives export → rebuild → import the way content already does.

WHY A TABLE AND NOT A FILE, which is the obvious place to reach for and is where this
information already lives. The build configuration is written to `tailor.json` at the
INSTANCE ROOT. The backend image is built from `context: ./backend` with `COPY . .`, and
nothing mounts the root into the container — so `core.portability.export`, which runs inside
that container, **cannot read `tailor.json`**. A file-based build record is unreachable by
the one process that has to carry it. Rows are reachable, ride the existing export seam with
no new machinery, and are visible to the ledger and the verify step for free.

## The two timestamps, which are the reason this table exists at all

`authored_at` TRAVELS — the importer copies the source's value byte-exactly. `applied_at`
does NOT — the receiving instance stamps its own.

If import stamped `authored_at` fresh, every alteration on a rebuilt instance would read as
authored on the day of the rebuild, and the ledger could no longer answer *"is this the same
alteration?"*, only *"is there one here?"* **An instrument whose fields are rewritten by the
operation it verifies is not an instrument.** Same reasoning that made `modules_installed`
the key to ADR-0070's module-upgrade decision: the question is decidable only because the
source's own value survives.

## Why `applied_at` is NULLABLE, which ALT-04 originally got wrong

NULL means **carried but not applied** — the row arrived, the record is intact, and this
instance could not apply it (a typeface withdrawn from `definitions/fonts/` is the realistic
case). That state is what makes ADR-0075's warn-and-proceed honest: import warns rather than
refusing precisely BECAUSE nothing is lost, and that claim is only true if the row lands.

ALT-04 specified `NOT NULL`, which makes the outcome unrepresentable and leaves an
implementer two options that are both defects — stamp a time nothing happened at, or drop the
row and void the decision. A schema that cannot express an outcome will produce the wrong one.

Reversibility (DOD-1): downgrade drops the table. The data lost is the alteration RECORD, not
the alterations themselves — a dropped font pair is still emitted in the instance's SCSS. What
a downgrade costs is the ability to prove a rebuild carried them, which is the whole point, so
do not downgrade across a cutover.

CORE migration — ships in EVERY instance regardless of installed modules, and advances the
CORE head from 0040 to this rev. Under ADR-0038 a module migration does not chain onto the
core head, so this forces no module rebase.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260809_0041"
down_revision = "20260803_0040"
branch_labels = None
depends_on = None

# The three scopes of ALT-00. Enforced as a CHECK rather than trusted to the application:
# a scope the renderer does not understand is an alteration nobody applies and nobody notices.
_SCOPES = ("build", "site", "page")


def upgrade() -> None:
    op.create_table(
        "alterations",
        sa.Column(
            "id",
            sa.Uuid(),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        # The IDENTITY that survives a rebuild. `label` and `summary` may be reworded by an
        # operator; this may not, because the verify step matches on it.
        sa.Column("key", sa.Text(), nullable=False, unique=True),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("scope", sa.Text(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False, server_default=""),
        # Travels. See the module docstring — this is the field the instrument rests on.
        sa.Column("authored_at", sa.DateTime(timezone=True), nullable=False),
        # Does NOT travel. NULL = carried but not applied (ADR-0075).
        sa.Column("applied_at", sa.DateTime(timezone=True), nullable=True),
        # sha256 over the canonical payload. Two instances agreeing a key exists proves
        # little; agreeing on the fingerprint proves they carry the same alteration.
        sa.Column("fingerprint", sa.Text(), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False, server_default="{}"),
        # Free text on purpose — a story id, an operator, a rebuild. A foreign key here
        # would be a schema we do not yet know we need.
        sa.Column("origin", sa.Text(), nullable=False, server_default=""),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "scope IN ('build', 'site', 'page')",
            name="ck_alterations_scope",
        ),
    )
    # The ledger's default order (ALT-04 AC-5) and the manifest's (AC-6). Deterministic on
    # ties, because a manifest whose row order wobbles cannot be compared byte-for-byte.
    op.create_index(
        "ix_alterations_authored_at_key",
        "alterations",
        ["authored_at", "key"],
    )


def downgrade() -> None:
    op.drop_index("ix_alterations_authored_at_key", table_name="alterations")
    op.drop_table("alterations")
