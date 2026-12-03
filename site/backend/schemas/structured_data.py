"""Page-level structured data — a page declares a schema.org entity of its own (BACKLOG-0149).

Tailor already emits `Organization` (site-wide, root), `WebPage` (every page with a
description), a sellable's `Offer`, a Section's `FAQPage`, a gallery's `ImageGallery`, a
feed's `ItemList`. What a page could NOT do was say "this page is about a *person*" — the
speaker page on rockstarblends.com, Heather's, had no honest way to carry a `Person` node.
Raw `<script type="application/ld+json">` in the Code-mode html buffer would work, and is
exactly what the buffer's trust posture should not be asked to carry: JSON-LD is emitted by
core, through the ONE serializer with the `<`-escape (ADR-0041), never by author markup.

This module is the seam. It is deliberately a SMALL ALLOW-LIST, not a JSON-LD passthrough:

  - `type` is a closed enum. Today: `Person`, `ProfilePage`, `Service` (BACKLOG-0500). `Event`
    and `Article` are the named next
    members; each arrives as its own model with its own bounded fields, never as "any
    schema.org type with any properties" — Madi defines the vocabulary per type, Orly reads
    the allow-list, Pete writes the field.
  - Every string is length-capped and rendered as JSON (escaped at the serializer), never as
    markup.
  - `same_as` is `https://` only, a bounded count. A `javascript:` or `data:` URL in
    `sameAs` would not execute from JSON-LD, but the allow-list is the posture, not the
    exploit: a page's structured data must not be the one place on the site where an
    arbitrary scheme is accepted.
  - `image_media_id` is a POINTER into the media library (the same pattern as
    `hero_media_id`); the emitter resolves it to the served URL. No foreign image URLs.

Stored as one nullable jsonb column on `pages`, revalidated at the API edge on every
read and write — the same shape and the same trust posture as `hero_text`.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator

MAX_NAME = 200
MAX_JOB_TITLE = 200
MAX_SAME_AS = 10
MAX_URL = 500

_HTTPS_URL = re.compile(r"^https://[^\s<>\"']+$")
_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


class _PersonFields(BaseModel):
    """What a Person is described by: shared by `Person` and `ProfilePage` (BACKLOG-0500)."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=MAX_NAME, description="`Person.name`.")
    job_title: str | None = Field(
        default=None, max_length=MAX_JOB_TITLE, description="`Person.jobTitle`, optional."
    )
    same_as: list[str] = Field(
        default_factory=list,
        max_length=MAX_SAME_AS,
        description=(
            "`Person.sameAs` — the person's profiles elsewhere (Instagram, a podcast, a "
            "publisher page). `https://` URLs only, at most 10."
        ),
    )
    image_media_id: str | None = Field(
        default=None,
        description=(
            "`Person.image` as a media-library UUID (a pointer, like `hero_media_id`); the "
            "renderer resolves it to the served URL. Null for no image."
        ),
    )

    @field_validator("name", "job_title")
    @classmethod
    def _strip(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v:
            raise ValueError("must not be blank")
        return v

    @field_validator("same_as")
    @classmethod
    def _https_only(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for i, url in enumerate(v):
            url = url.strip()
            if len(url) > MAX_URL or not _HTTPS_URL.match(url):
                raise ValueError(
                    f"same_as[{i}]: must be an https:// URL of at most {MAX_URL} chars"
                )
            out.append(url)
        return out

    @field_validator("image_media_id")
    @classmethod
    def _uuid_shape(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if not _UUID.match(v):
            raise ValueError("image_media_id must be a media UUID")
        return v.lower()


class PersonStructuredData(_PersonFields):
    """A `schema.org/Person` the page is about (a speaker page, a founder bio, an author)."""

    type: Literal["Person"] = Field(..., description="Closed enum; `Person` is the first member.")


class ProfilePageStructuredData(_PersonFields):
    """A `schema.org/ProfilePage`: the page IS about one person (an About page, a founder's bio).

    BACKLOG-0500. It holds exactly what `Person` holds, because its whole content is that Person:
    the emitter writes `ProfilePage` with the Person as its `mainEntity`. A page that merely
    MENTIONS a person stays `Person`; this is the stronger claim, the one an answer engine reads
    as "this page is the profile of".
    """

    type: Literal["ProfilePage"] = Field(
        ..., description="`ProfilePage`, whose `mainEntity` is the Person these fields describe."
    )


MAX_SERVICE_DESCRIPTION = 1000
MAX_AREA_SERVED = 200

# Who provides the service: the SITE, said as the kind of entity it is. Not a free name: the
# emitter fills the site's own name and URL, so a page cannot assert a provider the site isn't.
ServiceProvider = Literal["Organization", "Person"]


class ServiceStructuredData(BaseModel):
    """A `schema.org/Service` the page sells with no Product (custom work, a repair, a session).

    BACKLOG-0500. `provider` is the site itself (its name and URL, filled by the emitter) as an
    Organization (a business) or a Person (a one-person practice). Every field states what the
    page states: Madi's rule, structured data says only what the page shows.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["Service"] = Field(..., description="`Service`.")
    name: str = Field(..., min_length=1, max_length=MAX_NAME, description="`Service.name`.")
    description: str | None = Field(
        default=None,
        max_length=MAX_SERVICE_DESCRIPTION,
        description="`Service.description`, optional: the page's own sentence about it.",
    )
    area_served: str | None = Field(
        default=None,
        max_length=MAX_AREA_SERVED,
        description="`Service.areaServed` as a place name, optional (e.g. 'Worldwide').",
    )
    provider: ServiceProvider = Field(
        default="Organization",
        description="The site as the provider: an `Organization` (default) or a `Person`.",
    )

    @field_validator("name", "description", "area_served")
    @classmethod
    def _strip(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v:
            raise ValueError("must not be blank")
        return v


# The discriminated seam (BACKLOG-0500 made it a real union). `Event` / `Article` join the same
# way, a `Literal` model each, and nothing else changes: the column, the router, the exporter
# and the frontend emitter all read `type` first. Parse it with `structured_data_adapter`.
StructuredData = Annotated[
    PersonStructuredData | ProfilePageStructuredData | ServiceStructuredData,
    Field(discriminator="type"),
]
structured_data_adapter: TypeAdapter[StructuredData] = TypeAdapter(StructuredData)
