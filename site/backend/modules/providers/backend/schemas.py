"""Pydantic schemas for the Providers module API (MOD-01, ADR-0029).

Shapes mirror the core convention (schemas/tags.py): a Base for shared input
fields, Create/Update inputs, and Read outputs with `from_attributes=True`.
Set-reconciled link arrays (`region_codes`, `service_slugs`) follow the exact
UPM-02 tag-assignment idiom — the array is the full desired set, the router diffs.

Slug shape reuses core `SLUG_REGEX` (the instance-root `core.pages` once vendored).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from core.pages import SLUG_REGEX

# ---- Regions (canonical vocab; the SITE picks which ones it serves) --------------


class RegionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    code: str = Field(..., description="2-letter region code, e.g. 'CA'.", examples=["CA"])
    name: str = Field(..., description="Region display name.", examples=["California"])
    served: bool = Field(
        default=False,
        description=(
            "Does this SITE serve here? The site's own answer, set through the +Location "
            "picker — distinct from provider_count, which says whether anyone works here "
            "yet. A site can serve a region before it has hired in it."
        ),
        examples=[True],
    )
    provider_count: int = Field(
        default=0,
        description=(
            "How many providers serve this region. Mirrors ServiceRead.provider_count. "
            "The endpoint still returns EVERY seeded region — a public filter shows only "
            "the populated ones, but the author form must be able to assign a region that "
            "nobody serves yet, or the first provider in a state could never be given it."
        ),
        examples=[3],
    )


class ServedRegionsUpdate(BaseModel):
    """The full desired set of served region codes — set-reconciled, like a provider's.

    A PUT of the whole set rather than POST/DELETE per region, and the shape is the one
    `ProviderWrite.region_codes` already uses. A region is canonical: it is never created
    or destroyed here, only claimed and released, so there is nothing for a POST to create
    and a DELETE would read as though it removed the region itself.
    """

    region_codes: list[str] = Field(
        default_factory=list,
        max_length=200,
        description=(
            "Every region this site serves, by code. Codes not present are un-served. "
            "An unknown code is a 422 — the vocabulary is canonical and this endpoint "
            "cannot grow it."
        ),
        examples=[["FL", "IN"]],
    )


# ---- Services (author vocab) ---------------------------------------------------


class ServiceBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=120, examples=["Estate Planning"])


class ServiceCreate(ServiceBase):
    slug: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=SLUG_REGEX,
        description="URL slug, unique within the module. Immutable once created.",
        examples=["estate-planning"],
    )


class ServiceUpdate(ServiceBase):
    """PUT — name only. Slug immutable (it addresses the service)."""


class ServiceLite(BaseModel):
    """Slim service shape embedded in ProviderRead.services."""

    model_config = ConfigDict(from_attributes=True)

    slug: str = Field(..., description="Service slug.")
    name: str = Field(..., description="Service name.")


class ServiceRead(ServiceLite):
    id: uuid.UUID = Field(..., description="Service UUID.")
    provider_count: int = Field(
        ..., description="Number of providers offering this service (aggregate, no N+1)."
    )
    created_at: datetime = Field(
        ...,
        description=(
            "When the service was added (ISO-8601). The author's Services list reads newest "
            "first by it (ADR-0105 canon rule 5); this endpoint stays ordered by name for the "
            "public directory's filter."
        ),
    )

    @classmethod
    def of(cls, svc: Any, provider_count: int) -> ServiceRead:
        """One service row as the API returns it (all three routes build it the same way)."""
        return cls(
            id=svc.id,
            slug=svc.slug,
            name=svc.name,
            provider_count=provider_count,
            created_at=svc.created_at,
        )


# ---- Placement (core Page Tag) reference ---------------------------------------


class TagRef(BaseModel):
    """A core Page Tag a provider is placed in (MOD-03, ADR-0034). Slim read
    projection of the core `tags` shape (id/slug/name) — the module reads core tags,
    it does not own a parallel tag entity. Mirrors the ServiceLite/RegionRead idiom
    (a local slim shape), not a new taxonomy."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID = Field(..., description="Core tag UUID.")
    slug: str = Field(..., description="Core tag slug (globally unique, immutable).")
    name: str = Field(..., description="Core tag display name.")


# ---- Media reference (portrait) -------------------------------------------------


class MediaRef(BaseModel):
    """Resolved portrait reference — the subset of the core media record the card needs."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID = Field(..., description="Media UUID.")
    url: str = Field(..., description="Served URL of the image.")
    alt: str | None = Field(default=None, description="Alt text, if the media has it.")


# ---- Providers -----------------------------------------------------------------


class ProviderContact(BaseModel):
    # Plain str, NOT pydantic EmailStr — the core backend does not depend on
    # `email-validator`, and a module must not drag a new dependency in for one
    # field (dependency discipline / hand-rolled-over-hacked). Light shape only.
    email: str | None = Field(default=None, max_length=254, examples=["hello@acme.example"])
    phone: str | None = Field(
        default=None,
        max_length=64,
        description="Stored as given; not normalised to E.164 in D1.",
        examples=["+1 555 010 0100"],
    )
    website: str | None = Field(
        default=None, max_length=2048, examples=["https://acme.example"]
    )


class FeaturedService(BaseModel):
    """A provider's ONE deep-linked service (FEEDS-04).

    `ProviderContact.website` is the PROFILE link — it opens the provider's whole booking
    menu. This pairs one service with a link straight to booking THAT appointment.

    Consumed by the feed record builder: when a binding is scoped to a service and this
    `service_slug` MATCHES it, the record links here; otherwise it falls back to the
    profile link. The match is the point — without it a Music Therapy feed would hand out
    an Initial Consultation link, which is a correct-looking URL to the wrong appointment.

    BOTH HALVES REQUIRED, which is why this is a model and not two optional columns'
    worth of fields on ProviderWrite. The storage layer tolerates a half-set pair (a
    service delete SET NULLs the id and leaves the url); this edge is the one place that
    refuses one, so an incoherent pair can be stored by a cascade but never *authored*.
    """

    model_config = ConfigDict(extra="forbid")

    service_slug: str = Field(
        ...,
        min_length=1,
        max_length=64,
        description="Must be one of the provider's own service_slugs — 422 otherwise.",
        examples=["initial-consult"],
    )
    url: str = Field(
        ...,
        min_length=1,
        max_length=2048,
        description="Deep link to booking this one service.",
        examples=["https://example.janeapp.com/book#/staff_member/36/treatment/20"],
    )


class ProviderWrite(BaseModel):
    """Shared create/update body. Region/service arrays are the FULL desired set."""

    name: str = Field(..., min_length=1, max_length=200, examples=["Acme Advisors"])
    description: str | None = Field(default=None, examples=["Fee-only fiduciary advice."])
    contact: ProviderContact = Field(default_factory=ProviderContact)
    slug: str | None = Field(
        default=None,
        max_length=64,
        pattern=SLUG_REGEX,
        description="Optional; auto-derived from name if omitted. Unique within module.",
        examples=["acme-advisors"],
    )
    image_media_id: uuid.UUID | None = Field(
        default=None,
        description="Media UUID for the provider's portrait (ADR-0009); validated to exist.",
    )
    region_codes: list[str] = Field(
        default_factory=list,
        description="States served — the full desired set. Unknown code → 422.",
        examples=[["CA", "TX"]],
    )
    service_slugs: list[str] = Field(
        default_factory=list,
        description="Services offered — the full desired set. Unknown slug → 422.",
        examples=[["estate-planning"]],
    )
    tag_ids: list[uuid.UUID] = Field(
        default_factory=list,
        description=(
            "Placements — the core Page Tags this provider appears in (MOD-03, ADR-0034). "
            "The full desired set (set-reconciled like region/service); an unknown tag id "
            "fails the whole write → 422. A placement is where the provider PUBLISHES "
            "(which tag's syndication feed it joins), distinct from its service/region facets."
        ),
    )
    featured_service: FeaturedService | None = Field(
        default=None,
        description=(
            "One deep-linked service (FEEDS-04). Its service_slug must appear in "
            "service_slugs — 422 otherwise. Null clears any existing featured service."
        ),
    )

    @model_validator(mode="after")
    def _featured_service_is_offered(self) -> ProviderWrite:
        # A featured service the provider does not offer could NEVER fire: the link is used
        # only when a feed scoped to that service lists this provider, and a provider is
        # only listed under services they are assigned to. So the value would sit there
        # looking configured and doing nothing — indistinguishable, six months later, from
        # a link that has quietly broken. Refuse it here instead (PQ-5).
        if self.featured_service is None:
            return self
        if self.featured_service.service_slug not in self.service_slugs:
            raise ValueError(
                f"featured_service.service_slug "
                f"{self.featured_service.service_slug!r} is not in service_slugs"
            )
        return self


class ProviderRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    slug: str
    name: str
    description: str | None = None
    contact: ProviderContact
    image: MediaRef | None = None
    regions: list[RegionRead] = Field(default_factory=list)
    services: list[ServiceLite] = Field(default_factory=list)
    featured_service: FeaturedService | None = Field(
        default=None,
        description=(
            "The provider's one deep-linked service (FEEDS-04), or null. Present only "
            "when BOTH halves are set — a service delete SET NULLs the id and leaves the "
            "url, and a half-set pair is not a featured service."
        ),
    )
    placements: list[TagRef] = Field(
        default_factory=list,
        description="Core Page Tags this provider is placed in (MOD-03).",
    )
    created_at: datetime
    updated_at: datetime


# ---- CSV import ----------------------------------------------------------------


class ImportRowResult(BaseModel):
    row: int = Field(..., description="1-based source row (header=1, first data row=2).")
    status: str = Field(..., description="'created' | 'skipped'.", examples=["created"])
    slug: str | None = Field(default=None, description="Created provider's slug, if created.")
    reason: str | None = Field(default=None, description="Why skipped, when status='skipped'.")


class ImportResult(BaseModel):
    total_rows: int = Field(..., description="Data rows seen (excludes header).")
    created: int
    skipped: int
    results: list[ImportRowResult] = Field(
        ..., description="Every source row accounted for — no silent drop (PQ-5)."
    )


# ---- Error envelope (shared core.errors shape) ---------------------------------


class ProviderErrorResponse(BaseModel):
    error: dict[str, str] = Field(..., description="The {code, message} envelope.")
