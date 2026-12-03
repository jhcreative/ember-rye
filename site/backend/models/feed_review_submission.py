"""SQLAlchemy ORM model for `feed_review_submissions` — a visitor's review, pending until a
human approves it in the workbench (ECOM-REV-01).

CORE, NOT A MODULE: feeds are core's, and a review is a record in a reviews feed. The row
here is the SUBMISSION and its DECISION; the review the page renders is the `ReviewItem`
that approval appends to the feed in `site_settings.feeds`. Nothing public ever reads this
table — that is what keeps a pending review invisible without a filter in every reader.

The canonical DDL lives in the Alembic migration (Postgres `gen_random_uuid()`, `now()`,
check constraints); this mirrors it for the SQLite test path, exactly as `redirects` and
`analytics_events` do.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, SmallInteger, String, Text, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base

#: The three states a submission can be in. `pending` is the only state the public write
#: produces; the other two are a human's decision and are terminal.
SUBMISSION_STATUSES = ("pending", "approved", "rejected")


class FeedReviewSubmission(Base):
    """One submitted review and, once a human has looked at it, the decision.

    feed_name      — the reviews feed (a `site_settings.feeds` binding) the page places.
    page_id        — the page the review is OF (a sellable's page for the Product rich
                     result). Cascades with the page: a review of a page that no longer
                     exists has no target.
    author_name    — as typed; published as typed on approval (John's default).
    rating         — 1..5 (DB check constraint on Postgres).
    text           — 10..600 chars, bounded at the API edge; never rendered raw — on
                     approval it becomes a record the same `renderProse` path escapes.
    ip_hash        — sha256(secret ‖ ip); the 12-hour cap's key. Never the address.
    status         — pending | approved | rejected.
    decided_*      — who (editor `sub`), when, and the one-line reason on a reject.
    verified       — false in v1; the signed-receipt link (0178 §1) is v1.1.
    """

    __tablename__ = "feed_review_submissions"
    __table_args__ = (
        Index("ix_feed_review_submissions_status_submitted", "status", "submitted_at"),
        Index("ix_feed_review_submissions_ip_page_submitted", "ip_hash", "page_id", "submitted_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    feed_name: Mapped[str] = mapped_column(String, nullable=False)
    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("pages.id", ondelete="CASCADE"), nullable=False
    )
    author_name: Mapped[str] = mapped_column(String, nullable=False)
    rating: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    submitted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    ip_hash: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(
        String, nullable=False, default="pending", server_default="pending"
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decided_by: Mapped[str | None] = mapped_column(String, nullable=True)
    decision_note: Mapped[str | None] = mapped_column(String, nullable=True)
    verified: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<FeedReviewSubmission {self.feed_name!r} {self.status} {self.rating}★>"
