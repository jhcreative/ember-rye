"""Pydantic schemas for /api/media (ADR-0009).

Only a read/response shape is needed — uploads come in as multipart/form-data
(an `UploadFile`), not a JSON body, so there is no request model. `url` is
computed by the router from `Storage.url_for`, not stored on the row.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from core.href import safe_href
from core.media_meta import ALIAS_RE, MEDIA_TEXT_MAX


class MediaRead(BaseModel):
    """A media item as returned by upload and list."""

    id: uuid.UUID = Field(..., description="Media UUID.")
    url: str = Field(
        ...,
        description=(
            "Public URL to fetch the image (backend-served locally; signed Storage Box "
            "URL in production)."
        ),
    )
    filename: str = Field(..., description="Original filename, for display only.")
    content_type: str = Field(..., description="Sniffed MIME type (image/png|jpeg|webp|gif).")
    size_bytes: int = Field(..., description="Stored size in bytes.")
    width: int | None = Field(
        default=None,
        description=(
            "Intrinsic pixel width of the stored image. Null when unknown — uploaded "
            "before dimensions were recorded and not yet backfilled, bytes missing, or "
            "undecodable. Null is honest: a renderer must emit no width/height rather "
            "than guess a default."
        ),
    )
    height: int | None = Field(
        default=None,
        description=(
            "Intrinsic pixel height of the stored image. Null under the same conditions "
            "as `width`; the pair is always both-known or both-null."
        ),
    )
    alt: str | None = Field(
        default=None,
        description=(
            "The picture's own description, written in the library (BACKLOG-0251). Used "
            "wherever the picture appears without a placement alt of its own — a post's "
            "cover, a hero, the page's og:image (BACKLOG-0227). Null = not written; nothing "
            "is ever invented in its place."
        ),
        examples=["Heather speaking at a private event in Tampa, FL"],
    )
    caption: str | None = Field(
        default=None, description="The picture's caption (BACKLOG-0342); null = not written."
    )
    credit: str | None = Field(
        default=None,
        description="Who made or licenses the picture (0342): shown under a post's cover and "
        "sent as the cover ImageObject's creditText. Null = not written.",
        examples=["Photo: Jane Doe, CC BY 4.0"],
    )
    credit_url: str | None = Field(
        default=None, description="Where the credit links (0342): https:// or site-relative."
    )
    alias: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0511 — the image's stable name, set by an editor: "
            "`/api/media/named/{alias}?w=` redirects to its current rendition. Null = unnamed, "
            "reachable by its uuid alone. Naming an image publishes it."
        ),
        examples=["footer-bangles"],
    )
    created_at: datetime = Field(..., description="ISO-8601 upload timestamp.")
    bytes_present: bool | None = Field(
        default=None,
        description=(
            "Whether the bytes this row names are actually in storage. Reported by the "
            "per-page listing (one `exists()` per row — a page holds a handful) and by "
            "upload/restore, which put them there. Null everywhere else means NOT CHECKED, "
            "never 'present': a row whose bytes were wiped by a `down -v` looks complete on "
            "every other field, and that is exactly how a reference sandbox served 404 for "
            "every image for six days (BACKLOG-0144)."
        ),
    )


class MediaUpdate(BaseModel):
    """PATCH /api/media/{id} — the library's editable words (BACKLOG-0251, 0342).

    PATCH-shaped: only the fields SENT are written, so the alt field and the credit field each
    save on their own without clearing the other. Blank or whitespace clears a field (null,
    never an empty string), so "remove it" is expressible and a stored value is always real.
    """

    model_config = ConfigDict(extra="forbid")

    alt: str | None = Field(
        default=None,
        max_length=MEDIA_TEXT_MAX["alt"],
        description="The picture's description; blank or null clears it. ≤ 300 chars (ADR-0021).",
    )
    caption: str | None = Field(default=None, max_length=MEDIA_TEXT_MAX["caption"])
    credit: str | None = Field(default=None, max_length=MEDIA_TEXT_MAX["credit"])
    credit_url: str | None = Field(
        default=None,
        max_length=MEDIA_TEXT_MAX["credit_url"],
        description="https:// or a site-relative path (the safe_href allow-list); blank clears.",
    )

    alias: str | None = Field(
        default=None,
        max_length=MEDIA_TEXT_MAX["alias"],
        description=(
            "BACKLOG-0511 — a stable name for the image, so a site layer can point at it by URL "
            "(`/api/media/named/{alias}?w=1600`). Lowercase letters, digits and single hyphens, "
            "≤ 60; unique (409 if another image holds it); blank or null clears it. Naming an "
            "image PUBLISHES it: anyone who knows or guesses the name can fetch it."
        ),
    )

    @field_validator("credit_url")
    @classmethod
    def _credit_url(cls, v: str | None) -> str | None:
        return safe_href(v)

    @field_validator("alias")
    @classmethod
    def _alias(cls, v: str | None) -> str | None:
        """Slug-shaped or blank, never normalised: `Footer` is refused, not lowercased, so the
        name an editor typed is the name the URL carries."""
        if v is None or not v.strip():
            return v
        if not ALIAS_RE.fullmatch(v.strip()):
            raise ValueError("an alias is lowercase letters, digits and single hyphens")
        return v

    @model_validator(mode="after")
    def _something_sent(self) -> MediaUpdate:
        """An empty body is a 422, as it was while `alt` was required: a PATCH that names no
        field changes nothing and must not write an empty audit event (0342 cold review N1,
        Orly F4)."""
        if not self.model_fields_set:
            raise ValueError("Send at least one of alt, caption, credit, credit_url, alias.")
        return self


class MediaAttach(BaseModel):
    """Request to attach an existing library image to a page (reuse)."""

    media_id: uuid.UUID = Field(
        ..., description="UUID of an already-uploaded media item to attach to the page."
    )


class MediaReferrerRead(BaseModel):
    """One thing that names a media row (BACKLOG-0198) — the wire shape of
    `core.media_referrers.MediaReferrer`. `href` is where to go to unpick it, when there is
    such a place."""

    model_config = ConfigDict(extra="forbid")

    kind: str
    label: str
    href: str | None = None
