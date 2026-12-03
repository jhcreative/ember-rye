"""Pydantic schemas for /api/tags* and tag embedding in pages (UPM-02).

  - TagBase    — fields shared by create/update inputs (name, optional color, description).
  - TagCreate  — POST /api/tags body. Adds the immutable slug.
  - TagUpdate  — PUT /api/tags/{slug} body. name + color only (slug is immutable
                 — it's the /tag/{slug} URL).
  - TagRead    — GET /api/tags item. Adds usage_count (pages carrying the tag) and the
                 feature_layout flag read as a plain bool (NULL → false, BACKLOG-0403).
  - TagBrief   — slim shape embedded in PageRead.tags (no usage_count/timestamps); carries
                 feature_layout so the post renderer and the editor read one fact.

Tag slugs use the same shape rule as page slugs (`core.pages.SLUG_REGEX`) but are
NOT checked against the page reserved-slug list: tags live in their own `/tag/...`
namespace and do not compete with top-level page routes.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from core.pages import SLUG_REGEX


class TagBase(BaseModel):
    name: str = Field(
        ...,
        min_length=1,
        max_length=255,
        description="Human-readable tag name. Rendered as the tag-hub heading and label.",
        examples=["Web Design"],
    )
    color: str | None = Field(
        default=None,
        max_length=32,
        description=(
            "Optional accent color (hex or token). No meaning enforced at storage; "
            "color discipline (WCAG AA) is applied where it is rendered."
        ),
        examples=["#3D2A6E"],
    )
    description: str | None = Field(
        default=None,
        max_length=300,
        description=(
            "Optional one-sentence description of the tag — what its collection view "
            "(e.g. /blog?tag={slug}) says about itself in its meta description. Omitted on "
            "an update → left unchanged; null → cleared."
        ),
        examples=["Every episode of the podcast, newest first, with its show notes."],
    )


# BACKLOG-0403 — the input half of the feature-layout flag. Optional on create and PATCH-like on
# update, exactly as `description` is: a client written before the field existed (a v1.0.8
# workbench, a script) PUTs name + color only and must not silently unflag the podcast tag.
_FEATURE_LAYOUT_INPUT = Field(
    default=None,
    description=(
        "Posts carrying this tag use the blog's feature template — the cover-and-summary fold "
        "and the lead listen row; every other post renders the core template (BACKLOG-0403). "
        "Omitted on an update → left unchanged; null → off."
    ),
    examples=[True],
)

# BACKLOG-0503 — the input half of the cover-lightbox setting, PATCH-like for the same reason.
_FEATURE_LIGHTBOX_INPUT = Field(
    default=None,
    description=(
        "A post shown in the feature layout under this tag opens its cover in the house "
        "lightbox (BACKLOG-0503). On by default: omitted on create or null → on; false → off. "
        "Omitted on an update → left unchanged."
    ),
    examples=[False],
)


# BACKLOG-0505 — the feature layout's composition. Input PATCH-like, as the two flags are.
FeatureVariant = Literal["text-led", "image-led"]
_FEATURE_VARIANT_INPUT = Field(
    default=None,
    description=(
        "The feature layout's composition (BACKLOG-0505): `text-led`, the title, byline and lead "
        "beside a 400px cover (the default), or `image-led`, the cover in the larger column with "
        "the title, byline and lead beside it. Omitted on an update → left unchanged; null → "
        "text-led."
    ),
    examples=["image-led"],
)


class TagCreate(TagBase):
    feature_layout: bool | None = _FEATURE_LAYOUT_INPUT
    feature_lightbox: bool | None = _FEATURE_LIGHTBOX_INPUT
    feature_variant: FeatureVariant | None = _FEATURE_VARIANT_INPUT
    slug: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=SLUG_REGEX,
        description=(
            "URL slug for /tag/{slug}. Globally unique and immutable once created "
            "(changing it would break the tag-hub URL). Lowercase alphanumerics + hyphens."
        ),
        examples=["web-design"],
    )


class TagUpdate(TagBase):
    """PUT /api/tags/{slug} — name + color (+ description when sent). Slug is immutable.

    `description` is PATCH-like on purpose (BACKLOG-0207): a client written before the field
    existed PUTs name + color only, and must not silently erase a description someone else
    wrote. So an OMITTED description is left as it is; an explicit null clears it.

    `feature_layout` follows the same rule for the same reason (BACKLOG-0403): omitted → left
    as it is; sent → set (null reads as off). `feature_lightbox` too (BACKLOG-0503), except
    that its null reads as on.
    """

    feature_layout: bool | None = _FEATURE_LAYOUT_INPUT
    feature_lightbox: bool | None = _FEATURE_LIGHTBOX_INPUT
    feature_variant: FeatureVariant | None = _FEATURE_VARIANT_INPUT


class TagRead(TagBase):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID = Field(..., description="Tag UUID.")
    slug: str = Field(..., description="Immutable URL slug.")
    usage_count: int = Field(
        ...,
        description=(
            "Number of pages carrying this tag (ALL statuses). The ≥3 gate (UPM-06) reads this."
        ),
    )
    published_count: int = Field(
        ...,
        description=(
            "Number of PUBLISHED pages carrying this tag — the public-reachable count. "
            "The Tags block chip shows this (BLOCKS-09) so the number is honest to what a "
            "visitor can actually reach via the tag hub (PQ-5). ≤ usage_count."
        ),
    )
    feature_layout: bool = Field(
        default=False,
        description=(
            "True when posts carrying this tag use the blog's feature template (the "
            "cover-and-summary fold + lead listen row); false — including a never-set tag "
            "(NULL in the row) — renders the core template (BACKLOG-0403)."
        ),
    )
    feature_lightbox: bool = Field(
        default=True,
        description=(
            "True when a post shown in the feature layout under this tag opens its cover in "
            "the house lightbox; on by default, including a never-set tag (BACKLOG-0503)."
        ),
    )
    feature_variant: FeatureVariant = Field(
        default="text-led",
        description=(
            "The feature layout's composition: `text-led` (the default, including a never-set "
            "tag) or `image-led` (BACKLOG-0505)."
        ),
    )
    created_at: datetime = Field(..., description="ISO-8601 timestamp.")
    updated_at: datetime = Field(..., description="ISO-8601 timestamp.")


class TagBrief(BaseModel):
    """Slim tag shape embedded in PageRead.tags."""

    model_config = ConfigDict(from_attributes=True)

    slug: str = Field(..., description="Tag slug.")
    name: str = Field(..., description="Tag name.")
    color: str | None = Field(default=None, description="Optional accent color.")
    feature_layout: bool = Field(
        default=False,
        description=(
            "True when posts carrying this tag use the blog's feature template "
            "(BACKLOG-0403). The renderer and the editor both read it from here."
        ),
    )
    feature_lightbox: bool = Field(
        default=True,
        description=(
            "True when a post shown in the feature layout under this tag opens its cover in "
            "the house lightbox; on by default, including a never-set tag (BACKLOG-0503)."
        ),
    )
    feature_variant: FeatureVariant = Field(
        default="text-led",
        description=(
            "The feature layout's composition: `text-led` (the default, including a never-set "
            "tag) or `image-led` (BACKLOG-0505)."
        ),
    )


class TagPageItem(BaseModel):
    """A page carrying a given tag, with its public hierarchical URL."""

    slug: str = Field(..., description="The page's slug.")
    title: str = Field(..., description="The page's title.")
    parent_slug: str | None = Field(
        default=None, description="Parent slug if this is a child page, else null."
    )
    parent_module_key: str | None = Field(
        default=None,
        description=(
            "The module_key of this page's parent when the parent is a module pillar "
            "(e.g. a blog post's parent mounts 'blog'); null for a top-level page or a "
            "child of an ordinary page. Lets the tag route find a module's own tag "
            "collection without core naming the module (BACKLOG-0203)."
        ),
    )
    url: str = Field(
        ..., description="Public hierarchical URL — /slug or /parent/child.",
        examples=["/services/web-design"],
    )


class TagPagesResponse(BaseModel):
    """GET /api/tags/{slug}/pages — the tag plus the pages tagged with it.

    Powers the tag-hub listing (the TaggedPages component) and the round-trip
    from the home-page tag list. Pages are ordered most-recently-updated first.
    """

    tag: TagBrief = Field(..., description="The tag being listed.")
    pages: list[TagPageItem] = Field(..., description="Pages carrying the tag.")


class TagErrorResponse(BaseModel):
    """Uniform error envelope for /api/tags* failures (shares core.errors shape)."""

    error: dict[str, str] = Field(
        ..., description="The `{code, message}` envelope shared across the API."
    )


def variant_of(tag: object) -> FeatureVariant:
    """BACKLOG-0505 — a tag row's composition as the API speaks it. NULL, or a value this
    release does not know (an import from a later Tailor), reads `text-led`: today's fold,
    never a guess at a layout the renderer cannot draw."""
    value = getattr(tag, "feature_variant", None)
    return "image-led" if value == "image-led" else "text-led"
