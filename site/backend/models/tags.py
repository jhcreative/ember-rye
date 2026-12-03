"""SQLAlchemy ORM for tags and the page↔tag join (UPM-02 / ADR-0010 §4).

Two objects:

  - `Tag` — a flat, globally-unique-slug taxonomy term. Unlike `Page.slug`
    (which became composite/partial in UPM-01), a tag slug IS globally unique
    and immutable: tags are addressed directly at `/tag/{slug}` (UPM-06), and a
    mutable or non-unique slug would break those URLs. So `unique=True` here is
    correct and round-trips honestly to the SQLite test path.

  - `page_tags` — the many-to-many join. A plain Core `Table` (no extra columns
    beyond the two FKs), composite PK `(page_id, tag_id)`. Both FKs are
    ON DELETE CASCADE so deleting a page or a tag removes the join rows and never
    orphans. (The router also clears join rows explicitly before a delete — the
    CASCADE is the production backstop; SQLite does not enforce FKs by default,
    so the explicit cleanup is what keeps the test path honest.)

No ORM `relationship()` is declared: the routers query the join explicitly
(same choice as the page-children fetch in UPM-01) to keep async loading
predictable and avoid lazy-load-in-async surprises.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, String, Table, Text, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class Tag(Base):
    """A taxonomy term. Globally-unique, immutable slug; mutable name + color."""

    __tablename__ = "tags"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    # Globally unique (flat namespace) — see module docstring. Immutability is an
    # API rule (no slug field on TagUpdate), not a DB constraint.
    slug: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    # Optional accent color (hex/token). No rendering meaning enforced here;
    # color discipline (WCAG AA) is enforced where it is *rendered* (UPM-06/workbench).
    color: Mapped[str | None] = mapped_column(String, nullable=True)
    # BACKLOG-0207 — the sentence a tag's collection view (`/blog?tag=x`) describes itself
    # with. Optional: with none, the view states a generated fact (count + site), never an
    # invented summary. Migration 0053.
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # BACKLOG-0403 — a post carrying ANY tag with this set renders the blog's feature
    # template (the cover-and-summary fold + the lead listen row); every other post renders
    # core's template with no blog overrides. John, 2026-10-08: podcast and botanicals "get
    # the one template, the rest get core template with no overrides", and the flag lives on
    # the site-level tag so it cascades to the blog. NULL = off (ADR-0109: nullable, no
    # default, no data step) — the API reads NULL as false. Migration 0064.
    feature_layout: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # BACKLOG-0503 — a feature post's cover opens in the house lightbox. NULL = ON (the
    # ticket's default; ADR-0109: nullable, no default, no data step), only false turns it off.
    # The API reads it `is not False`. Migration 0065.
    feature_lightbox: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # BACKLOG-0505 — the feature layout's composition: "text-led" (today's fold) or "image-led"
    # (the cover takes the larger column). NULL = "text-led" (ADR-0109). Migration 0068.
    feature_variant: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<Tag id={self.id} slug={self.slug!r}>"


# The page↔tag join. Core Table (no payload columns). Composite PK prevents a
# duplicate (page, tag) pairing; both FKs CASCADE so neither side orphans.
page_tags = Table(
    "page_tags",
    Base.metadata,
    Column(
        "page_id",
        UUID(as_uuid=True),
        ForeignKey("pages.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "tag_id",
        UUID(as_uuid=True),
        ForeignKey("tags.id", ondelete="CASCADE"),
        primary_key=True,
    ),
)
