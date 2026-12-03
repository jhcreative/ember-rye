"""Pydantic schema for /api/search (UPM-05).

A single result shape. The endpoint returns `list[SearchResult]` ordered by
rank — no wrapper envelope: pagination is expressed via the `limit`/`offset`
query params (request side), and a flat list is the tightest honest response
(Tufte / BP-3). A total-count field is deliberately omitted — counting every
match is a second full scan for a number the brochure-scale UI does not need
(YAGNI); add it behind a real need.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


class SearchResult(BaseModel):
    slug: str = Field(..., description="The matched page's slug.")
    title: str = Field(..., description="The matched page's title.")
    parent_slug: str | None = Field(
        default=None, description="Parent slug if the match is a child page, else null."
    )
    url: str = Field(
        ...,
        description="The page's public hierarchical URL — /slug or /parent/child.",
        examples=["/services/web-design"],
    )
    headline: str = Field(
        ...,
        description="A ts_headline snippet of the match with the term(s) highlighted.",
    )
    rank: float = Field(..., description="ts_rank_cd relevance score (higher = better).")
