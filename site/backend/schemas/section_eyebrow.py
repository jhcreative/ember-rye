"""BACKLOG-0421 — a per-Section eyebrow, the short context line above the headline.

Kept out of schemas/blocks.py (BACKLOG-0233), beside 0416's anchor. Plain text, 80 at most,
stripped; a blank line is no eyebrow. Absent, never null, while unset (T-1, 0416's rule): a
Section without one stores the bytes v1.1.0 stored, so a rollback box (`extra="forbid"`)
still reads the page. A Section that HAS one is a one-way door: v1.1.0 refuses the key.
"""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import BeforeValidator, Field, StringConstraints

MAX_SECTION_EYEBROW_LEN = 80


def _blank_is_none(v: object) -> object:
    # An emptied editor field means "no eyebrow", the same as never set.
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


SectionEyebrow = Annotated[
    Annotated[str, StringConstraints(max_length=MAX_SECTION_EYEBROW_LEN)] | None,
    BeforeValidator(_blank_is_none),
]

SECTION_EYEBROW_FIELD: Any = Field(
    default=None,
    exclude_if=lambda v: v is None,
    description=(
        'BACKLOG-0421 — an optional context line above the headline ("Case study · 2024"). '
        "Plain text, at most 80 characters, stripped; blank = none. Rendered as escaped DOM "
        'text in a <div class="tlr-section-eyebrow"> immediately before the h2 — not a heading, '
        "so the outline stays skip-proof. Absent when unset."
    ),
    examples=["Case study · Rockstar Blends"],
)
