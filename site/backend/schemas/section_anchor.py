"""BACKLOG-0416 — an author-set Section anchor, split out of schemas/blocks.py (BACKLOG-0233).

A letter, then lowercase letters, digits and hyphens, 60 at most (the auto-id cap, slugify).
`tlr-` is reserved for chrome ids such as the skip link's target. The prefix check is a
validator because pydantic's Rust regex has no look-ahead.
"""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import AfterValidator, Field, StringConstraints

SECTION_ANCHOR_PATTERN = r"^[a-z][a-z0-9-]{0,59}$"
SECTION_ANCHOR_RESERVED_PREFIX = "tlr-"
SECTION_ANCHOR_DESCRIPTION = (
    "BACKLOG-0416 — an author-set, stable fragment id. When set it is the h2's id (or the "
    "<section>'s when the headline is empty) and it never changes with the heading text, so a "
    "deep link already sent elsewhere keeps working. Lowercase letters, digits and hyphens, "
    "starting with a letter, at most 60; `tlr-` is reserved for chrome ids (the skip link's "
    "target). Unset = today's auto id."
)


def _not_reserved(v: str) -> str:
    if v.startswith(SECTION_ANCHOR_RESERVED_PREFIX):
        raise ValueError(
            f"an anchor may not start with '{SECTION_ANCHOR_RESERVED_PREFIX}' (reserved for "
            "the page's own ids)"
        )
    return v


SectionAnchor = Annotated[
    str, StringConstraints(pattern=SECTION_ANCHOR_PATTERN), AfterValidator(_not_reserved)
]

# The field itself, so schemas/blocks.py spends one line on it (BACKLOG-0233). Absent, never
# null, while unset (T-1): a Section without one stores the bytes v1.0.91 stored.
SECTION_ANCHOR_FIELD: Any = Field(
    default=None, exclude_if=lambda v: v is None, description=SECTION_ANCHOR_DESCRIPTION
)
