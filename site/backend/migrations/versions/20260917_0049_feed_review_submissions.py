"""feed_review_submissions — a visitor's review, pending until a human approves it (ECOM-REV-01).

Revision ID: 20260917_0049
Revises: 20260914_0048
Create Date: 2026-09-17

One small table, core (feeds are core's — the ecom module does not own reviews). A row is
what `POST /api/feeds/reviews` writes; it is NOT a review the page renders. The reviews feed
in `site_settings.feeds` is the store every reader already reads (the section, the card's
stars, the schema.org emitter) — an APPROVED row becomes one more `ReviewItem` record there,
through the feed's own save path, and this table keeps the decision (who, when, why).

Why a table and not a `status` on the record: a pending review must be invisible to every
reader of the feed without each reader learning a new filter (PQ-4 — nothing new reads
reviews), and a rejected one must be kept with its reason without living in the feed at all.

`ip_hash` is sha256(JWT_SECRET ‖ ip) — enough to count "the same visitor on the same page
inside 12 hours" (the 3-per-page cap), never reversible to the address. No raw IP is stored.

Reversibility (DOD-1): downgrade drops exactly the table it created.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260917_0049"
down_revision = "20260914_0048"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "feed_review_submissions",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("feed_name", sa.String(), nullable=False),
        sa.Column(
            "page_id",
            UUID(as_uuid=True),
            sa.ForeignKey("pages.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("author_name", sa.String(), nullable=False),
        sa.Column("rating", sa.SmallInteger(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column(
            "submitted_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("ip_hash", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False, server_default="pending"),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by", sa.String(), nullable=True),
        sa.Column("decision_note", sa.String(), nullable=True),
        sa.Column("verified", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.CheckConstraint("rating BETWEEN 1 AND 5", name="ck_feed_review_rating_1_5"),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')", name="ck_feed_review_status"
        ),
    )
    # The workbench list: pending, newest first.
    op.create_index(
        "ix_feed_review_submissions_status_submitted",
        "feed_review_submissions",
        ["status", "submitted_at"],
    )
    # The 12-hour per-visitor-per-page cap: one range scan on (who, where, when).
    op.create_index(
        "ix_feed_review_submissions_ip_page_submitted",
        "feed_review_submissions",
        ["ip_hash", "page_id", "submitted_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_feed_review_submissions_ip_page_submitted", "feed_review_submissions")
    op.drop_index("ix_feed_review_submissions_status_submitted", "feed_review_submissions")
    op.drop_table("feed_review_submissions")
