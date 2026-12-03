"""The words of the picture a page shares (og:image and the JSON-LD `image`): its alt and credit.

Split out of `schemas/pages.py`, which sits at its BACKLOG-0233 ceiling, when BACKLOG-0342 added
the credit. `PageRead` inherits these, so the wire shape and the OpenAPI field names are unchanged.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


class ShareImageWords(BaseModel):
    share_image_alt: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0227 — the description of the picture this page shares as og:image (the "
            "hero, else the effective cover): the library's own alt for that picture, else "
            "the alt the author wrote where it is placed on the page, else null (the meta "
            "builder then uses the title). Populated on a page's own read only."
        ),
        examples=["Heather speaking at a private event in Tampa, FL"],
    )
    share_image_credit: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0342 — that same picture's credit, from the library (null when not written): "
            "the `creditText` of the page's JSON-LD `ImageObject`. Populated on a page's own read."
        ),
        examples=["Photo: Jane Doe, CC BY 4.0"],
    )
