"""Generic list envelope — the response shape for paginated/sortable lists.

A list endpoint that supports server-side pagination returns `ListEnvelope[T]`
instead of a bare `list[T]` so the client has the one extra fact a pager needs:
`total`, the count of rows matching the active filter BEFORE the page window is
applied. Without it the frontend cannot know how many pages exist.

Mirrors the frontend `table-core.ts::ListEnvelope<T>` exactly — same four fields,
same meaning — so the generated OpenAPI types line up with the hand-written core
type the bindings consume.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


class ListEnvelope[T](BaseModel):
    """A page of `items` plus the totals a pager needs.

    Used as `response_model=ListEnvelope[TagRead]` etc. FastAPI emits a concrete
    schema per instantiation, so `openapi-typescript` generates a real typed
    shape on the frontend (no `any`).
    """

    items: list[T] = Field(..., description="The rows on the current page.")
    total: int = Field(
        ...,
        ge=0,
        description=(
            "Total rows matching the active filter, BEFORE pagination — the pager's denominator."
        ),
    )
    limit: int = Field(..., ge=1, description="Page size that produced `items`.")
    offset: int = Field(
        ..., ge=0, description="Row offset of `items` within the full filtered result."
    )
