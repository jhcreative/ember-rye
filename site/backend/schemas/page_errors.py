"""The error envelope for /api/pages* failures (`PageErrorResponse`), shared by the pages and
integrations routers' OpenAPI `responses=`. `schemas.pages` re-exports it, so every import of
`schemas.pages.PageErrorResponse` is unchanged.

Moved verbatim out of `schemas/pages.py` (v0.9.98, the Workbench IA's source-length ratchet
payment; BACKLOG-0233); behaviour and the OpenAPI document unchanged."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field

# ---- Error envelope --------------------------------------------------------


class _PageErrorBody(BaseModel):
    """Inner `error` object — see `PageErrorResponse`."""

    code: str = Field(
        ...,
        description="Opaque error code. See PageErrorResponse for the enumerated set.",
        examples=["NOT_FOUND"],
    )
    message: str = Field(
        ...,
        description="Canonical user-facing message — sourced from core.errors._DEFAULT_MESSAGES.",
        examples=["Resource not found."],
    )


class PageErrorResponse(BaseModel):
    """Uniform error envelope for /api/pages* failures.

    Wraps `{code, message}` under an `error` key — the canonical envelope used
    by every backend error response. AUTH-min's 401 envelope shares the same
    shape (see `AuthErrorResponse`); AC-CMS01.09 requires the 401 emitted by
    `require_admin` to match AUTH-min exactly, which the shared `core.errors`
    module guarantees by sourcing both from the same registry.

    Codes used here:
      - VALIDATION_ERROR    — 422 on schema/business-rule rejection.
      - NOT_FOUND           — 404 on missing slug.
      - HOME_PAGE_PROTECTED — 409 on attempt to delete the home page.
    """

    error: _PageErrorBody = Field(
        ...,
        description="Structured error payload. Code is for branching; message is for display.",
    )


# ---- BACKLOG-0456 — 409 PAGE_CHANGED ----------------------------------------


class PageChangedDetails(BaseModel):
    """What a refused stale write needs to recover: the version it missed."""

    current_updated_at: datetime = Field(
        ...,
        description=(
            "The stored page's `updated_at`, serialised exactly as a GET of the page returns it. "
            "Reload the page to this version before writing again."
        ),
        examples=["2026-10-22T21:27:31.204518Z"],
    )


class _PageChangedBody(_PageErrorBody):
    details: PageChangedDetails


class PageChangedResponse(BaseModel):
    """409 PAGE_CHANGED (BACKLOG-0456): the PUT's `base_updated_at` is older than the stored
    page. Nothing was written. Same envelope as `PageErrorResponse`, plus `error.details`."""

    error: _PageChangedBody


# ---- BACKLOG-0456 — the version a page write is based on --------------------
#
# A mixin rather than a field written into `PageUpdate`: schemas/pages.py is past the
# source-length limit and may only shrink (BACKLOG-0233). It lives beside the 409 it causes.


class PageVersioned(BaseModel):
    """`base_updated_at` — the optimistic-concurrency half of a page PUT (BACKLOG-0456 AC-1).

    A BODY field, not an `If-Match` header, on purpose: (1) If-Match pairs with an opaque
    ETag the page GETs do not emit and with 412, while the story's answer is 409 PAGE_CHANGED
    carrying the current `updated_at`; (2) the body is the typed contract that reaches
    OpenAPI and types.gen.ts, so every script and the Workbench get it typed, where a header
    is invisible to that pipeline; (3) the Workbench PUT is relayed by a React Router action
    that already forwards the body and would have to learn to forward a header. Optional, so
    old scripts keep working (last write wins, with a server log line).
    """

    base_updated_at: datetime | None = Field(
        default=None,
        description=(
            "The page's `updated_at` as this client LOADED it (BACKLOG-0456). When present and "
            "the stored page has moved since, the PUT is refused **409 PAGE_CHANGED** with the "
            "current value in `error.details.current_updated_at`, and nothing is written. Send "
            "the value exactly as a GET or the previous PUT returned it. Omitted: the write is "
            "accepted unguarded (last write wins) and the server logs it."
        ),
        examples=["2026-10-22T21:27:31.204518Z"],
    )
