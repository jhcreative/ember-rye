"""What a child page's parent MOUNTS: `parent_module_key` (BACKLOG-0501).

Split out of `schemas/pages.py`, which sits past its BACKLOG-0233 ceiling, the way
`page_share.py` was. `PageRead` inherits `PageReadExtras` (this plus `ShareImageWords`, one import
so `pages.py` does not grow), so the wire fields are plain `PageRead` fields.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from schemas.hero_preview import HeroPreviewField
from schemas.page_cards import CardAspectField
from schemas.page_share import ShareImageWords

__all__ = ["CardAspectField", "PageReadExtras", "ParentModuleKey"]


class ParentModuleKey(BaseModel):
    parent_module_key: str | None = Field(
        default=None,
        description=(
            "The module_key of this page's parent when the parent is a module pillar (a blog "
            "post's parent mounts 'blog'); null for a top-level page or a child of an ordinary "
            "page. A module claims its items by this, never by the pillar's slug, which the "
            "author may rename (BACKLOG-0501; the tag items' field of the same name, 0203)."
        ),
    )


class PageReadExtras(ShareImageWords, ParentModuleKey, CardAspectField, HeroPreviewField):
    """The `PageRead` fields kept outside `schemas/pages.py` (BACKLOG-0233's ceiling)."""
