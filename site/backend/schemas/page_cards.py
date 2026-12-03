"""The shape a pillar's child cards take: `card_aspect` (BACKLOG-0499).

Kept out of `schemas/pages.py`, which sits past its BACKLOG-0233 ceiling. `PageRead` gets it
through `PageReadExtras` and `PageUpdate` inherits it directly, so it is a plain field on both.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from schemas.galleries import GalleryAspect

# One vocabulary with the gallery's `aspect`: a site that sets its portfolio grid to 4:5 sets
# its portfolio pillar's cards the same way, with the same four words.
CardAspect = GalleryAspect


class CardAspectField(BaseModel):
    card_aspect: CardAspect | None = Field(
        default=None,
        description=(
            "The crop a pillar's child cards take: '4:3', '4:5', '1:1' or '16:9'. Null reads "
            "as '4:3', the look every pillar had before BACKLOG-0499. A PUT applies it only "
            "when sent; an explicit null returns the cards to 4:3."
        ),
        examples=["16:9"],
    )
