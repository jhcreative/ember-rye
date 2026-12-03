"""SQLAlchemy ORM model for `redirects` — the data-driven 301 map (REDIRECTS-01, B-4).

One of the security-relevant backend files; per the pedagogical-comments standard the
why/threat is spelled out.

WHAT THIS IS: an exact-path old→new map consulted ONLY where a public request would
otherwise 404 (live pages always win — AC-R1.03). The first consumer is the ECOM-M1
BigCommerce migration: every migrated product's flat BigCommerce URL
(`/rockstar-face-body-original`) 301s to its Tailor home (`/shop/<slug>`), preserving
the old URL's search equity (Madi, AC-R1.02 — 301 permanent, never 302).

WHY PATHS ARE STORED NORMALIZED (leading `/`, no trailing slash): the real BigCommerce
corpus mixes trailing-slash forms (`/rockstar-face-body-original/` vs `/admit-one`), and
a request can arrive either way. Normalizing ONCE at the write boundary and again at
lookup means one row serves both request forms (AC-R1.04) without a LIKE scan or a
double-row hack.

WHAT THE WRITE PATH DEFENDS AGAINST (enforced in schemas/redirects.py + the router,
recorded here because the column is where the risk lives):
  - OPEN REDIRECT — `new_path` is a RELATIVE SITE PATH only. An absolute URL
    (`https://evil.example`), a protocol-relative form (`//evil.example`), a scheme
    (`javascript:`), or a backslash variant (`/\\evil.example` — browsers treat `\\`
    as `/`, turning it protocol-relative) would let a redirect row send visitors
    off-site under our domain's trust. Rejected at write; the handler never emits an
    off-site Location (AC-R1.05, Orly's surface).
  - HEADER INJECTION — control characters/CR/LF in a path would land verbatim in the
    `Location` header. Rejected at write.
  - CHAINS — a `new_path` that is itself an `old_path` (or vice versa) would make a
    visitor hop 301→301. Every hop is exactly one 301 (AC-R1.05); chain-creating rows
    are rejected at write, both directions.

The canonical DDL lives in the Alembic migration (Postgres); this mirrors it for the
routers + the SQLite test path (Base.metadata.create_all), exactly as `audit_log` does.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class Redirect(Base):
    """One exact-path 301 rule.

      id          — surrogate PK (uuid).
      old_path    — the retired public path, normalized (leading `/`, no trailing
                    slash). UNIQUE — the upsert key (AC-R1.06).
      new_path    — the live destination, same normalization, relative-only (see
                    module docstring for what the write path rejects).
      created_at  — when the rule first appeared.
      updated_at  — last upsert touch (an idempotent re-run refreshes this, which is
                    how a migration re-run is visible without duplicating rows).
    """

    __tablename__ = "redirects"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    old_path: Mapped[str] = mapped_column(
        String, nullable=False, unique=True, index=True
    )
    new_path: Mapped[str] = mapped_column(String, nullable=False, index=True)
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
        server_default=func.now(),
        onupdate=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<Redirect {self.old_path!r} -> {self.new_path!r}>"
