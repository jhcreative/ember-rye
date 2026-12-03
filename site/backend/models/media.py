"""SQLAlchemy ORM model for the `media` table + the page↔media join (ADR-0009).

One row per uploaded image — a standalone media **library**, not tied to a single
page, so an image uploads once and any number of pages reference it. The bytes
live in the storage backend (filesystem locally, Storage Box in prod); this table
holds only metadata + the server-generated `storage_key`.

`page_media` is the many-to-many join that records which images are "on" which
pages — multi-image-per-page and cross-page reuse fall straight out of it. It
mirrors `page_tags`: a plain Core Table, composite PK, both FKs CASCADE.

As with `pages`, the canonical DDL lives in the Alembic migration; these mirror
it for routers/tests. The client filename is stored for display only — it is
NEVER part of the storage key (path-traversal defense lives in the router +
core/storage.py).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Table,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class Media(Base):
    """An uploaded image's metadata.

      id           — uuid pk, server-default gen_random_uuid().
      filename     — original client filename, DISPLAY ONLY (never a path).
      content_type — the SNIFFED type (image/png|jpeg|webp|gif), not the client's.
      size_bytes   — actual stored size.
      storage_key  — server-generated `media/{uuid}.{ext}`; unique. The backend
                     key, not a URL — the public URL comes from Storage.url_for.
      created_at   — timestamptz; default now(). Listing orders by this desc.
      width/height — the stored image's INTRINSIC pixel dimensions, or NULL when
                     unknown. Nullable on purpose: rows uploaded before MEDIA-DIM
                     (2026-09-04) have no value until the backfill reaches them, and
                     a file whose bytes are missing or undecodable never gets one.
                     NULL means "we do not know" and the renderer emits no width/
                     height attributes for it — never a guessed default, which would
                     visibly squash a wordmark on first paint (PQ-5). Mirrors the
                     same nullable-Integer provenance pair site_settings already
                     carries as logo_source_width/logo_source_height.
    """

    __tablename__ = "media"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    filename: Mapped[str] = mapped_column(String, nullable=False)
    content_type: Mapped[str] = mapped_column(String, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    storage_key: Mapped[str] = mapped_column(String, nullable=False, unique=True)
    # No CHECK (width > 0): a row is either both-known or both-unknown, and the pair
    # is enforced by the one writer (core.images.probe_dimensions returns None rather
    # than a zero axis). A constraint here could only ever fire on a bug in that writer.
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # BACKLOG-0251/0227 — the picture's own description, written in the library (PATCH), used
    # wherever it appears without a placement alt of its own (cover, hero, og:image). NULL =
    # not written; never invented. Bounded 300 like every author alt (migration 0057 CHECK).
    alt: Mapped[str | None] = mapped_column(Text, nullable=True)
    # BACKLOG-0342 — the picture's caption and its credit (with an optional link), written in the
    # library and shown under a post's cover; the credit is also the cover ImageObject's
    # creditText. NULL = not written. Bounded by migration 0063's CHECKs (core/media_meta.py).
    caption: Mapped[str | None] = mapped_column(Text, nullable=True)
    credit: Mapped[str | None] = mapped_column(Text, nullable=True)
    credit_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # BACKLOG-0511 — the opt-in stable name `GET /api/media/named/{alias}` resolves. Set only by
    # an editor, never derived from the upload (no draft state: a guessable name would publish an
    # unpublished page's photograph). Unique; shape CHECKed by migration 0070 (core/media_meta.py).
    alias: Mapped[str | None] = mapped_column(String, nullable=True, unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<Media id={self.id} filename={self.filename!r} type={self.content_type}>"


# The page↔media join (multi-image per page + cross-page reuse). Core Table,
# mirrors page_tags: composite PK prevents a duplicate (page, media) pairing;
# both FKs CASCADE so neither side orphans. `sort_order` carries a future
# in-page ordering UI — today the editor lists by it then newest-first. Media is
# a SHARED library: detaching a row here unlinks it from THIS page only; the
# uploaded image stays and is reusable on other pages.
page_media = Table(
    "page_media",
    Base.metadata,
    Column(
        "page_id",
        UUID(as_uuid=True),
        ForeignKey("pages.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "media_id",
        UUID(as_uuid=True),
        ForeignKey("media.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column("sort_order", Integer, nullable=False, default=0, server_default="0"),
    Column(
        "created_at",
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    ),
)
