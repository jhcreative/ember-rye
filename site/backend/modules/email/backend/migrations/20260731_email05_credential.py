"""Email-sync module — ESP credentials encrypted at rest (EMAIL-F2f).

Revision ID: 20260731_email05
Revises: 20260730_email04
Create Date: 2026-07-31

WHY. Until now an ESP key could only arrive as a deploy-time environment variable. That is the
safest posture — a stolen database held no key material — but changing a key meant ssh, a
hand-edit of the live `.env`, and a container recreate, and variables added to `.env.template`
after a site was built never reached it (the live `.env` is written once; nothing reconciles it).
This table lets the key be set from the editor, and pays for that with authenticated encryption.

WHAT IS STORED IS NOT A KEY. `ciphertext` is AES-256-GCM output, `nonce` its 96-bit nonce. The
key-encryption key is DERIVED from `JWT_SECRET` under a label and never stored anywhere, so this
table alone is inert: reading it requires the environment too. `fingerprint` is a truncated
SHA-256 — the non-secret label the editor shows so an operator can tell which key is installed
without being shown one.

The AEAD's additional data binds each ciphertext to its (tenant, provider, slot). Someone with
database WRITE access therefore cannot copy one row's ciphertext into another provider's row to
redirect a tenant's subscribers — a moved ciphertext fails to decrypt.

Reversibility: downgrade drops the table, which DESTROYS any editor-entered credential. That is
the honest behaviour — there is nowhere else to put them — and the environment variables, which
are untouched by this migration, remain the fallback. An operator rolling back should expect to
re-enter keys or set them in `.env`.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260731_email05"
down_revision = "20260730_email04"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "mod_email_credential",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("provider", sa.String(), nullable=False),
        sa.Column("slot", sa.String(), nullable=False),
        sa.Column("nonce", sa.LargeBinary(), nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("fingerprint", sa.String(), nullable=False),
        sa.Column(
            "rotated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        # The two-slot rotation pair, mirroring the environment variables. Value-domain CHECK in
        # the migration only (it does not round-trip through the SQLite create_all test path);
        # the service layer enforces the same set on both paths.
        sa.CheckConstraint("slot IN ('primary','secondary')", name="ck_mod_email_credential_slot"),
    )
    # Row identity, and the ONLY uniqueness here. Deliberately nothing unique over `ciphertext`
    # or `fingerprint`: an index over derived-from-secret material is a way to test a guess.
    op.create_index(
        "uq_mod_email_credential_slot",
        "mod_email_credential",
        ["tenant_id", "provider", "slot"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_mod_email_credential_slot", table_name="mod_email_credential")
    op.drop_table("mod_email_credential")
