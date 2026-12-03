"""SQLAlchemy ORM model for `alterations` — how this site differs from the house cut.

An *alteration* is a customer-specific modification of the house cut (ALT-00): a font pair,
a taste set, a site-wide CSS layer. The table exists so those survive export → rebuild →
import the way content already does, and so a rebuild can be PROVEN to have carried them
rather than eyeballed.

WHY A TABLE AND NOT `tailor.json`, where the build configuration already lives. The backend
image is built from `context: ./backend` with `COPY . .`, and nothing mounts the instance
root into the container — so `core.portability.export`, which runs inside it, cannot read
that file. Rows are reachable by the process that has to carry them, ride the existing export
seam with no new machinery, and reach the ledger and the verify step for free.

THE TWO TIMESTAMPS ARE THE WHOLE POINT, and getting them wrong disables the feature while
every "the row is present" test keeps passing:

  `authored_at` TRAVELS — the importer copies the source's value byte-exactly.
  `applied_at`  does NOT — the receiving instance stamps its own.

If import stamped `authored_at` fresh, every alteration on a rebuilt instance would read as
authored on the day of the rebuild, and the ledger could answer only *"is there an alteration
here?"* instead of *"is it the same one?"* An instrument whose fields are rewritten by the
operation it verifies is not an instrument. Note the absence of a `default=` on that column
below: it is deliberate, and a `default=func.now()` added later "for convenience" is the
single most likely way to break this.

`applied_at` is NULLABLE, meaning **carried but not applied** — the row arrived and this
instance could not apply it (a typeface withdrawn from `definitions/fonts/`). ADR-0075 lets
import WARN rather than refuse precisely because nothing is lost, and that claim is only true
if this state can be represented and shown.

The canonical DDL lives in the Alembic migration (Postgres, where the scope CHECK is
enforced); this mirrors it for the routers + the SQLite test path, exactly as `redirects` and
`audit_log` do. Note that SQLite does NOT enforce the CHECK — a scope test that passes under
pytest proves nothing about the constraint (see `docs/runbooks/local-gate.md`, "the oracle is
weaker than the product").
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, CheckConstraint, DateTime, Index, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base

# The three scopes of ALT-00 — build (fonts, taste, mode, primary), site (a whole-site CSS/JS
# layer), page (authored html/scss/js, which already round-trips on `pages`).
ALTERATION_SCOPES = ("build", "site", "page")


class Alteration(Base):
    """One recorded modification of the house cut.

      id           — surrogate PK (uuid).
      key          — stable kebab-case IDENTITY, UNIQUE. What the verify step matches on,
                     and the reason `label` may be reworded freely while this may not.
      label        — plain words: "Cards have square corners".
      scope        — build | site | page. CHECK-constrained in Postgres.
      summary      — one or two sentences: what it changes and where it shows. Defaults to
                     '' rather than NULL — an intentionally empty summary is a real state,
                     the same distinction `pages.html/js/scss` draws.
      authored_at  — when the alteration was MADE. Immutable; travels through import
                     byte-exactly. No `default` here on purpose (see module docstring).
      applied_at   — when THIS instance applied it. NULL = carried but not applied.
      fingerprint  — sha256 over the canonical payload. What verification compares; two
                     instances agreeing a key exists proves little.
      payload      — the alteration itself, canonicalised. Its shape is per-scope and is
                     deliberately not modelled here: a `build` payload is resolved font/taste
                     values, a `site` payload is authored css/js. Constraining it now would
                     be guessing at ALT-02 and ALT-03 before either is written.
      origin       — free text: a story id, an operator, a rebuild.
    """

    __tablename__ = "alterations"
    __table_args__ = (
        CheckConstraint(
            "scope IN ('build', 'site', 'page')",
            name="ck_alterations_scope",
        ),
        Index("ix_alterations_authored_at_key", "authored_at", "key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    key: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    label: Mapped[str] = mapped_column(String, nullable=False)
    scope: Mapped[str] = mapped_column(String, nullable=False)
    summary: Mapped[str] = mapped_column(
        String, nullable=False, default="", server_default=""
    )
    # NO `default=`. The caller supplies it, and an import supplies the SOURCE's value.
    authored_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    applied_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    fingerprint: Mapped[str] = mapped_column(String, nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict, server_default="{}"
    )
    origin: Mapped[str] = mapped_column(
        String, nullable=False, default="", server_default=""
    )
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
        state = "applied" if self.applied_at else "carried"
        return f"<Alteration {self.key!r} {self.scope} {state}>"
