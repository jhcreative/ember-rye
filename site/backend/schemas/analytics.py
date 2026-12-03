"""Pydantic schemas for /api/analytics* — the cookieless visitor counter (GA-06).

Two endpoints, both specified in the GA-00 epic (GA-06, Pete's review — this contract
was entirely missing before that review and blocks RTS-2 without it):

  POST /api/analytics/events   — public, unauthenticated write. `event_type` is one the
                                 server declares: `pageview`, `page_leave` {seconds}, or a
                                 module's own (`ecom.cart_add` {slug}); see
                                 core/analytics_events.py and ADR-0107. `session_id`
                                 is optional on the way in (omit/null on the first call
                                 of a visit); the server always mints or echoes one back.
  GET  /api/analytics/summary  — editor-tier read, feeds the Commerce tab's visitor
                                 count (same auth tier as `GET`-gated admin surfaces;
                                 see routers/analytics.py for why this one is NOT public
                                 the way `GET /api/site-settings` is).

LENGTH BOUNDS (Pete's GA-00 review): rate limiting bounds request *count*, not request
*size* — an unbounded string on an unauthenticated write is unbounded storage growth no
limiter catches. `path` and `session_id` are capped generously above any real value
(a URL path, a UUID4) and checked explicitly in the router (routers/analytics.py) rather
than via a Pydantic `Field(max_length=...)`, because the GA-06 acceptance criteria call
for a plain 413 (this codebase's existing "oversized payload" status — see
`FILE_TOO_LARGE`/`FEED_IMPORT_TOO_LARGE` in core/errors.py) rather than a generic 422
"failed validation" — the failure here is honestly "too large," not "malformed."
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr

# A real site path is nowhere near this long; anything over it is either abuse or a bug
# upstream (e.g. a query-string-laden SPA route). Rejected with 413, not truncated (PQ-5
# — silent truncation would store a path that doesn't match what actually happened).
MAX_PATH_LEN = 512

# A server-minted id is a UUID4 (36 chars). This leaves generous room for a future id
# shape change without needing a schema bump, while still refusing an attempt to stash
# an arbitrarily large blob in a column that is supposed to hold a short opaque token.
MAX_SESSION_ID_LEN = 128


class AnalyticsEventCreate(BaseModel):
    """The write contract for one pageview beacon.

    `session_id` omitted or `null` means "first call of this visit" — the router mints
    a fresh UUID and returns it (`AnalyticsEventCreateResponse.session_id`) for the
    client to echo back on later calls in the same visit. The server does NOT verify
    that an echoed id was actually one it minted (GA-00 epic: accepted soft-metric
    limitation, bounded only by rate limiting — see routers/analytics.py).
    """

    model_config = ConfigDict(extra="forbid")

    event_type: str = Field(
        ...,
        min_length=1,
        max_length=64,
        description=(
            "The event kind: 'pageview', 'page_leave', or a module-declared '<module>.<name>' "
            "(core/analytics_events.py, ADR-0107). Anything else is a 422."
        ),
        examples=["pageview", "page_leave", "ecom.cart_add"],
    )
    meta: dict[str, StrictInt | StrictStr] | None = Field(
        default=None,
        max_length=4,
        description=(
            "Exactly the keys the event declares, bounded by kind: 'page_leave' carries "
            "{seconds: 0..1800}; 'ecom.cart_add' {slug}; 'pageview' none (BACKLOG-0283b)."
        ),
    )
    path: str = Field(
        ...,
        min_length=1,
        description=f"The visited path, e.g. '/about'. Rejected (413) above {MAX_PATH_LEN} chars.",
        examples=["/about"],
    )
    session_id: str | None = Field(
        default=None,
        description=(
            "The id echoed back from a prior call this visit, or omitted/null to start "
            "a new visit (the server mints a fresh id and returns it)."
        ),
    )


class AnalyticsEventCreateResponse(BaseModel):
    """The session id to hold in memory (never persisted client-side) and echo back on
    the next pageview beacon of the same visit."""

    session_id: str = Field(..., description="This visit's session id — echo it back verbatim.")


class AnalyticsSummary(BaseModel):
    """The Commerce tab's read-only visitor-count line.

    Deliberately just the one honest number (GA-00 epic, AC-GA-06.07): a "distinct
    sessions" figure is gameable by any client that simply never echoes its session id
    back, so its only real defense is the same rate limit that bounds pageview volume —
    showing it at all risks being read as a real unique-visitor count by a non-technical
    site owner (PQ-5, no metric that flatters by measuring the wrong thing). Total
    pageviews alone is simpler and equally honest.
    """

    total_pageviews: int = Field(..., description="Total 'pageview' events ever recorded.")


class _AnalyticsErrorBody(BaseModel):
    code: str = Field(..., examples=["PAYLOAD_TOO_LARGE"])
    message: str = Field(..., examples=["That request exceeds the maximum allowed size."])


class AnalyticsErrorResponse(BaseModel):
    """Uniform error envelope for /api/analytics* failures — the canonical
    `{error: {code, message}}` shape every backend surface shares.

    Codes used here:
      - PAYLOAD_TOO_LARGE — 413 on an oversized `path`/`session_id`.
      - RATE_LIMITED      — 429 past the dedicated write-endpoint budget.
      - UNAUTHENTICATED   — 401 on an anonymous summary read.
      - VALIDATION_ERROR  — 422 on a malformed envelope, an undeclared `event_type`, or
                            meta that isn't exactly the event's (ADR-0107).
    """

    error: _AnalyticsErrorBody
