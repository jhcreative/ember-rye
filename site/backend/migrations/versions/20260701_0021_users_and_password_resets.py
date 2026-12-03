"""ADR-0026/0027 — multi-user auth: `users` (4-tier role), `password_resets`, rename `admin_sessions`.

Revision ID: 20260701_0021
Revises: 20260629_0020
Create Date: 2026-07-01

Pulls forward the "AUTH-full" slice `core/auth.py` and `models/admin_sessions.py`
had explicitly deferred: a real `users` table (replacing the single hardcoded
`.env` admin), and `password_resets` for self-serve reset. Rationale: the
Bluehost-to-Tailor WordPress migrations bring real client-role end users who are
not in JHC's Slack — self-serve reset is no longer deferrable. Full context in
`docs/adr/ADR-0026-multi-user-auth-and-password-reset.md`.

**Amended same-day (ADR-0027, before this ever ran against real infra — no
reason to stack a second migration for what's conceptually the same unshipped
feature):** the role set grew from a two-role (agency/client) split to a
four-tier hierarchy — `agency` (JHC operator, unchanged) → `admin` (client-side,
manages editor/author accounts) → `editor` (full content/shared-asset CRUD) →
`author` (CRUD on their own pages only). Also added: `first_name`, `last_name`,
and `status` (`inactive`/`active` — a client-created account starts `inactive`,
no password, and activates itself the first time its owner completes the
existing self-serve password-reset flow — no separate invite email). And:
`password_hash` is now NULLABLE — an `inactive` account has none yet.

Four changes, in dependency order:

  1. `users` — `id` (UUID PK, `gen_random_uuid()`), `email` (unique),
     `first_name`/`last_name` (nullable — the bootstrap admin has neither, and
     NULL honestly means "not set," not a placeholder), `password_hash`
     (nullable — see above), `role` (CHECK'd to 'agency'/'admin'/'editor'/
     'author', default 'agency'), `status` (CHECK'd to 'inactive'/'active',
     default 'active' — the bootstrap row already has a password and is
     immediately usable), timestamps. DB CHECKs pin both value sets at the
     database layer (Orly's standard — same pattern as `pages.status`/
     `pages.layout`).
  2. `password_resets` — `id` (UUID PK), `user_id` FK → `users.id` ON DELETE
     CASCADE (a deleted user's outstanding tokens are meaningless), `token_hash`
     (unique — the raw token is never stored, only sha256(token)), `expires_at`,
     `consumed_at` (nullable; set on use — single-use guarantee), `created_at`.
  3. Rename `admin_sessions` → `user_sessions` (table only — column shapes and
     the rotation guarantee they implement are unchanged; see
     `models/user_sessions.py` and `core/sessions.py`). "Admin" stopped being
     an accurate name the moment a non-agency user can also hold a session row.

Reversibility (DOD-1): downgrade renames `user_sessions` back to `admin_sessions`,
then drops `password_resets` and `users` in FK-safe order. Any non-agency users
created after upgrade are lost on downgrade — acceptable, since a downgrade to
AUTH-min has no concept of those roles to preserve them into.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260701_0021"
down_revision = "20260629_0020"
branch_labels = None
depends_on = None

_ROLE_CHECK = "users_role_valid"
_STATUS_CHECK = "users_status_valid"


def upgrade() -> None:
    # 1. users — pgcrypto's gen_random_uuid() is already ensured by migration 0001.
    op.create_table(
        "users",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("email", sa.String(), nullable=False, unique=True),
        sa.Column("first_name", sa.String(), nullable=True),
        sa.Column("last_name", sa.String(), nullable=True),
        # Nullable: an agency/admin-created account has no password until its
        # owner completes the self-serve reset flow (status='inactive' below).
        sa.Column("password_hash", sa.String(), nullable=True),
        sa.Column(
            "role", sa.String(), nullable=False, server_default=sa.text("'agency'")
        ),
        sa.Column(
            "status", sa.String(), nullable=False, server_default=sa.text("'active'")
        ),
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
    )
    op.create_check_constraint(
        _ROLE_CHECK,
        "users",
        "role IN ('agency', 'admin', 'editor', 'author')",
    )
    op.create_check_constraint(
        _STATUS_CHECK,
        "users",
        "status IN ('inactive', 'active')",
    )

    # 2. password_resets — depends on users existing (FK).
    op.create_table(
        "password_resets",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token_hash", sa.String(), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )

    # 3. Rename — same table shape, new name reflecting multi-user reality.
    op.rename_table("admin_sessions", "user_sessions")


def downgrade() -> None:
    op.rename_table("user_sessions", "admin_sessions")
    op.drop_table("password_resets")
    op.drop_constraint(_STATUS_CHECK, "users", type_="check")
    op.drop_constraint(_ROLE_CHECK, "users", type_="check")
    op.drop_table("users")
