"""SQLAlchemy ORM model for `site_documents` — BACKLOG-0155.

A site document is a non-image file a page links to for download: a speaker kit, a menu, a
price list. Before this it had exactly one place to live — the instance tree's
`frontend/public/` — and the instance tree is what every rebuild (Path P) throws away, so the
first custom-code client page shipped a 404 on its own download link after one rebuild.

Why its own table and not a `media` kind: every consumer of `media` assumes an image — the
pickers, galleries, `?w=`/`?h=` renditions, the og:image and card-cover fallbacks, the
dimension backfill. A PDF there would be offered in every one of those places. Keeping the
library images-only keeps each of them correct without a guard.

PDF only, sniffed (`%PDF-`), never trusted from the client's content type. The public address
is `/api/documents/{name}.pdf` — `name` is a slug the editor chooses, unique, and it survives
export/import unchanged, so a link written once keeps working through every rebuild.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, String, Text, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class SiteDocument(Base):
    """One downloadable document.

    name         — the URL slug (`[a-z0-9]+(-[a-z0-9]+)*`, ≤ 80); unique; the public address
                   is `/api/documents/{name}.pdf` and the download's saved filename.
    title        — display label for the workbench list; optional.
    content_type — always `application/pdf` today, recorded so a second type is a data
                   change rather than a guess.
    size_bytes   — actual stored size.
    storage_key  — server-generated `documents/{id}.pdf`; never derived from client input.
    """

    __tablename__ = "site_documents"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False, unique=True)
    title: Mapped[str | None] = mapped_column(Text, nullable=True)
    content_type: Mapped[str] = mapped_column(String, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    storage_key: Mapped[str] = mapped_column(String, nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    )
