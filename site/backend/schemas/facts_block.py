"""The FACTS block (BACKLOG-0506): a thing's facts as label and value rows, rendered as a `<dl>`.

Portfolios, shops and events all list a thing's facts (metals, stones, size; date, place). A site
that styled a bulleted list to look like rows (HRH's `#facts`: an `em` label, `strong` values) gave
the workbench a plain list and search a list of bullets. This block states the structure: each row
is one `label` and one or more `values`, and a value may link (a tag, a collection).

Its own file because `schemas/blocks.py` sits past the source-length limit (BACKLOG-0233); blocks.py
only names it in the `PageBlock` union.

SECURITY POSTURE: the module docstring of `schemas/blocks.py` governs. Nothing here admits markup:
every label and value is escaped DOM text at render, and a value's `href` is a DESTINATION, so it
passes `core.href.safe_href` (https, `/…` or `#…`; no mailto, as a CTA). `extra="forbid"` and a
closed `type` 422 anything else at the edge. Not a raw-code surface, so an author may place it and
it is not registered with `core/content_privilege`.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from core.href import safe_href

# Bounds: finite, generous for a real plate. A piece lists three or four rows (metals, stones,
# tags); an event five or six. Forty rows is a spec sheet, still a bound on an abusive payload.
MAX_FACT_ROWS = 40
MAX_FACT_VALUES = 12
MAX_FACT_LABEL_LEN = 80
MAX_FACT_VALUE_LEN = 200


def _not_blank(value: str, what: str) -> str:
    """`min_length=1` alone admits "   ", which renders as an unnamed row."""
    if not value.strip():
        raise ValueError(f"{what} must not be blank")
    return value


class FactValue(BaseModel):
    """One value in a row: text, and an optional link."""

    model_config = ConfigDict(extra="forbid")

    text: str = Field(
        ...,
        min_length=1,
        max_length=MAX_FACT_VALUE_LEN,
        description="The value as shown. Escaped DOM text.",
        examples=["18k yellow gold"],
    )
    href: str | None = Field(
        default=None,
        # Absent, never null: an unlinked value stores only its text.
        exclude_if=lambda v: v is None,
        description=(
            "An optional link (https://, a site path or a #fragment), checked by the shared "
            "href allow-list. Empty means no link."
        ),
        examples=["/tags/gold"],
    )

    @field_validator("text")
    @classmethod
    def _text_not_blank(cls, v: str) -> str:
        return _not_blank(v, "fact value")

    @field_validator("href")
    @classmethod
    def _href_safe(cls, v: str | None) -> str | None:
        return safe_href(v)


class FactRow(BaseModel):
    """One row: a label (the `<dt>`) and its values (each a `<dd>`)."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(
        ...,
        min_length=1,
        max_length=MAX_FACT_LABEL_LEN,
        description="The row's label, shown small and light. Escaped DOM text.",
        examples=["Metals"],
    )
    values: list[FactValue] = Field(
        ...,
        min_length=1,
        max_length=MAX_FACT_VALUES,
        description="The row's values, in order; at least one.",
    )

    @field_validator("label")
    @classmethod
    def _label_not_blank(cls, v: str) -> str:
        return _not_blank(v, "fact label")


class FactsBlock(BaseModel):
    """Label and value rows (BACKLOG-0506). An empty block is legal at save and renders nothing."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["facts"]
    rows: list[FactRow] = Field(
        default_factory=list,
        max_length=MAX_FACT_ROWS,
        description="The rows, in order.",
    )
