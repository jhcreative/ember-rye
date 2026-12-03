"""The published pages' film blocks, one read for the sitemap (BACKLOG-0447 AC-4).

`/sitemap.xml` states one `<video:video>` per complete film, and it must derive them from the same
blocks the page's own JSON-LD reads (one source, as BACKLOG-0396), so it needs each page's films.
The slim page list carries no blocks (BP-3), and a detail read per page would be one request per
page on every sitemap fetch. This is the one bounded read between them: only the two film block
types, only the pages a visitor can open.
"""

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, Field

from schemas.video_block import VideoBlock, VideoGalleryBlock

PageFilmBlock = Annotated[VideoBlock | VideoGalleryBlock, Field(discriminator="type")]


class PageVideos(BaseModel):
    """One published Blocks-mode page that carries a film, addressed as the page list does."""

    slug: str = Field(..., description="URL slug.")
    parent_slug: str | None = Field(
        default=None, description="The top-level parent's slug, or null for a top-level page."
    )
    is_home: bool = Field(..., description="True for the home row (served at '/').")
    blocks: list[PageFilmBlock] = Field(
        ...,
        description=(
            "The page's Video and Video gallery blocks, in page order, as stored. A stored block "
            "the edge would refuse is left out, never a 500."
        ),
    )
