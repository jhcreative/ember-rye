"""The pages router's OpenAPI error fragments: each error mode's response model and
description, documented once and named by every route's `responses=` in `routers/pages.py`.

Moved verbatim out of `routers/pages.py` (v0.9.98, the Workbench IA's source-length ratchet
payment; BACKLOG-0233); behaviour and the OpenAPI document unchanged."""

from __future__ import annotations

from schemas.page_errors import PageChangedResponse
from schemas.pages import PageErrorResponse

# Reusable OpenAPI fragments so each error mode is documented in one place.
_401_DOC = {
    "model": PageErrorResponse,
    "description": "Authentication required. Identical shape to AUTH-min's 401.",
}
_403_DOC = {
    "model": PageErrorResponse,
    "description": (
        "Authenticated, but not permitted. `FORBIDDEN` — an `author` targeting a page "
        "they do not own (ADR-0027). `CONTENT_PRIVILEGE` — the write presents raw code "
        "above the caller's tier: html/scss need editor, js needs agency, and a "
        "CodeBlock needs both per field (SEC-01)."
    ),
}
_404_DOC = {
    "model": PageErrorResponse,
    "description": "No page resolves at the given slug / hierarchical path.",
}
_409_HOME_DOC = {
    "model": PageErrorResponse,
    "description": "The home page is protected and cannot be deleted.",
}
_409_MODULE_MOUNTED = (
    "`MODULE_ALREADY_MOUNTED` (v1.1.6 review M-1): another top-level page already mounts "
    "this `module_key`. A module mounts on one top-level page, its pillar; the message names it."
)
_409_MODULE_MOUNTED_DOC = {"model": PageErrorResponse, "description": _409_MODULE_MOUNTED}
_409_PUT_DOC = {
    "model": PageChangedResponse | PageErrorResponse,
    "description": (
        "`PAGE_CHANGED` (BACKLOG-0456): `base_updated_at` was sent and the stored page has "
        "moved since (another tab, person or script saved in between). Nothing was "
        "written. `error.details.current_updated_at` is the stored version. "
        + _409_MODULE_MOUNTED
    ),
}
_409_CHILDREN_DOC = {
    "model": PageErrorResponse,
    "description": "The page has children (it is a pillar); move or delete them first.",
}
_409_REDIRECT_CONFLICT_DOC = {
    "model": PageErrorResponse,
    "description": (
        "RENAME-01: one of the redirects this rename must create would form a chain "
        "against an existing manual redirect rule. The rename was refused in full — "
        "nothing changed."
    ),
}
_409_RENAME_TOPLEVEL_DOC = {
    "model": PageErrorResponse,
    "description": (
        "RENAME-01: `HOME_PAGE_PROTECTED` — the home page's slug cannot be renamed "
        "(it isn't a public address; home renders at \"/\"). `REDIRECT_CONFLICT` — one "
        "of the redirects this rename must create would form a chain against an "
        "existing manual redirect rule; the rename is refused in full."
    ),
}
_422_DOC = {
    "model": PageErrorResponse,
    "description": (
        "Validation failure. `VALIDATION_ERROR` — schema rejection, reserved slug, "
        "duplicate slug on create, or a reorder-list rule violation. The reparent "
        "(child-placement) path names each cause specifically instead (DOD-5): "
        "`UNKNOWN_PARENT` (parent missing or not top-level), `PARENT_IS_SELF`, "
        "`ONE_LEVEL_VIOLATION` (a pillar with children cannot become a child), or "
        "`DUPLICATE_SLUG` (slug already used in the destination group). A module-mode "
        "parent (e.g. /blog) is a valid parent — none fire because it mounts a module."
    ),
}
