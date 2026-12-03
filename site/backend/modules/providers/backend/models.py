"""Providers module ORM — the two-join directory model (ADR-0029 §4, MOD-01).

Five tables, all `mod_providers_`-prefixed (module namespace isolation, ADR-0029):

  - `Provider`  — the person listed in the directory (mod_providers_provider)
  - `Region`    — canonical vocab, US states + DC, seeded by the module migration
                  (mod_providers_region). Read-only in D1 (no CRUD); geo-ready
                  (lat/lng + sub-state land in a later child table, not here).
  - `Service`   — author-maintained vocabulary (mod_providers_service)
  - `provider_regions`  — Provider >—< Region join ("serves"), composite PK, both
                  FKs ON DELETE CASCADE
  - `provider_services` — Provider >—< Service join ("offers"), composite PK, both
                  FKs ON DELETE CASCADE

Two joins, NOT three: services attach at the PROVIDER level (a provider offers its
service set across every state it serves) — per-region granularity is deliberately
out (ADR-0029 §4), and the schema does not block adding it later.

Mirrors the core `models/tags.py` idiom exactly: ORM classes for the entities,
plain Core `Table`s for the joins (no payload columns), NO `relationship()` — the
router queries joins explicitly to keep async loading predictable (the same choice
UPM-01/UPM-02 made). `image_media_id` is a pointer into the core `media` table
(ADR-0009 reuse), a reference not duplicated bytes — ON DELETE SET NULL so deleting
a media row leaves the provider intact, just image-less.

`from models import Base` resolves against the instance `app/` root once vendored —
this module's tables register on the SAME Base.metadata as core, so Alembic
autogenerate and the SQLite test path (Base.metadata.create_all) both see them.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    String,
    Table,
    Text,
    false,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class Provider(Base):
    """A provider — a person listed in the directory.

    Was "a business or practitioner" until 2026-08-10. The module now models a
    PEOPLE directory: one portrait, one name, one bio, one place to book them
    (amends ADR-0029). Nothing about the schema forbids listing an organisation,
    but the card is designed around a face and says so.
    """

    __tablename__ = "mod_providers_provider"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    # slug — unique within the module namespace (not global); the public
    # /api/modules/providers/{slug} address. Immutable by API rule (no slug on the
    # update path), same one-way-door logic as tag/page slugs.
    slug: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Contact fields — flat columns (a value object at the API edge, ProviderContact,
    # but plain columns in storage; no separate contact table earns its place yet).
    contact_email: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_phone: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_website: Mapped[str | None] = mapped_column(String, nullable=True)
    # image — the provider's PORTRAIT, a pointer into the core media library (ADR-0009),
    # NOT duplicated bytes. ON DELETE SET NULL (migration) so a deleted media row leaves
    # the provider.
    #
    # Named `logo_media_id` until 2026-08-10, when the directory was redefined from
    # businesses to people (amends ADR-0029). The old name survived one release and was
    # renamed rather than left to lie, because "logo" is what an author reads in the admin
    # label and what a developer reads in the payload — both were wrong.
    image_media_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("media.id", ondelete="SET NULL"),
        nullable=True,
    )
    # The FEATURED SERVICE (FEEDS-04) — one service the provider offers, plus a deep link
    # straight to booking THAT appointment. `contact_website` above is the PROFILE link and
    # opens their whole menu; this opens one item on it.
    #
    # Used only when a feed is scoped to a service and this is that same service (the match
    # is what stops a Music Therapy feed serving an Initial Consultation link). Otherwise
    # the profile link is used, and a provider with neither gets no CTA at all.
    #
    # ON DELETE SET NULL, never CASCADE: deleting a service must cost that service and not
    # the person who offered it. Same posture as image_media_id — a deleted portrait leaves
    # the provider standing.
    #
    # BOTH NULLABLE, AND A HALF-SET PAIR IS TOLERATED HERE. A slug with no URL is a promise
    # with nothing behind it; a URL with no service belongs to nothing that can decide when
    # to use it. Storage stays honest about what it holds; the API edge (schemas.py) is the
    # ONE place that refuses an incoherent pair. Note SET NULL clears the id and leaves the
    # url — deliberate, so an author sees a link waiting for a service rather than silently
    # losing one they pasted.
    featured_service_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("mod_providers_service.id", ondelete="SET NULL"),
        nullable=True,
    )
    featured_service_url: Mapped[str | None] = mapped_column(Text, nullable=True)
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
        return f"<Provider id={self.id} slug={self.slug!r}>"


class Region(Base):
    """A region — a US state, DC, or a Canadian province. Canonical vocab, SEEDED.

    The row itself stays read-only to authors (no create, no delete, no rename): the code
    is a natural key the CSV import and the portability seam both address regions by, and
    hand-authored codes would widen the `UNIQUE(code)` surface that has already cost this
    module a round trip (BACKLOG-0035). What an author CAN set is `served`.
    """

    __tablename__ = "mod_providers_region"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    # code — the natural key (e.g. 'CA'). Unique; what the filter query and CSV
    # import address regions by.
    code: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    # Does THIS SITE serve here? Three different questions live near each other and only
    # this one is the site's own answer:
    #   served                       we work here — a statement of intent, settable
    #   provider_regions link        this PERSON works here
    #   that link's count            how many people we have here today
    # A site can serve Florida before it has hired anyone in Florida, which is why the
    # count could not stand in for it (migration 0032).
    served: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<Region {self.code} served={self.served}>"


class Service(Base):
    """An author-maintained service vocabulary term."""

    __tablename__ = "mod_providers_service"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    slug: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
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
        return f"<Service id={self.id} slug={self.slug!r}>"


# Provider >—< Region ("serves"). Core Table, composite PK, both FKs CASCADE so
# neither side orphans a join row. Region deletes don't happen in D1 (read-only
# vocab), but the CASCADE is the honest backstop if that ever changes.
provider_regions = Table(
    "mod_providers_provider_region",
    Base.metadata,
    Column(
        "provider_id",
        UUID(as_uuid=True),
        ForeignKey("mod_providers_provider.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "region_id",
        UUID(as_uuid=True),
        ForeignKey("mod_providers_region.id", ondelete="CASCADE"),
        primary_key=True,
    ),
)

# Provider >—< Service ("offers"). Same shape; deleting a service detaches it from
# every provider (the service CRUD delete relies on this CASCADE + an explicit
# clear in the router, matching the tags pattern).
provider_services = Table(
    "mod_providers_provider_service",
    Base.metadata,
    Column(
        "provider_id",
        UUID(as_uuid=True),
        ForeignKey("mod_providers_provider.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "service_id",
        UUID(as_uuid=True),
        ForeignKey("mod_providers_service.id", ondelete="CASCADE"),
        primary_key=True,
    ),
)

# Provider >—< core Tag ("placement" — MOD-03, ADR-0034). This is the module's
# ONE permitted cross-reference OUT to a core table: tag_id FKs into core `tags`
# (the same sanctioned pattern as image_media_id → media, ADR-0029). It stays a
# MODULE-owned join (mod_providers_* prefix, drops with the module) and adds no
# column to `tags` and no revision to the core chain. Both FKs ON DELETE CASCADE:
# deleting a provider OR a core tag removes the binding and orphans neither side —
# the core tag itself is untouched by a provider delete, and a provider survives a
# tag delete (it just loses that placement). Distinct from a FACET (service/region,
# what the provider IS): a placement is where the provider PUBLISHES — which tag's
# syndication feed it appears in.
provider_tags = Table(
    "mod_providers_provider_tag",
    Base.metadata,
    Column(
        "provider_id",
        UUID(as_uuid=True),
        ForeignKey("mod_providers_provider.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "tag_id",
        UUID(as_uuid=True),
        ForeignKey("tags.id", ondelete="CASCADE"),
        primary_key=True,
    ),
)
