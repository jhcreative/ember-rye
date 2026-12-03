"""Pydantic schemas for /api/redirects — the data-driven 301 map (REDIRECTS-01).

One of the security-relevant backend files; per the pedagogical-comments standard the
why/threat is spelled out.

THE VALIDATION HERE IS THE OPEN-REDIRECT DEFENSE (AC-R1.05, Orly's surface). A redirect
row's `new_path` lands verbatim in a `Location` header served under OUR domain. If an
attacker (or an honest mistake) could store an absolute or protocol-relative target,
every visitor hitting the old path would be sent off-site with our domain's implicit
trust — the classic open-redirect primitive phishing rides on. So `new_path` (and
`old_path`, same rules — one vocabulary, no second code path) must be a RELATIVE SITE
PATH, and the checks below reject every known escape shape:

  - no leading `/`            → not a site path at all (also catches `https://…`,
                                `javascript:…`, `mailto:…` — any scheme form fails
                                the leading-`/` requirement before we even look at it).
  - leading `//`              → protocol-relative URL (`//evil.example` = "same scheme,
                                THAT host"). Looks like a path, is a cross-origin URL.
  - any backslash             → browsers normalize `\\` to `/` in URLs, so `/\\evil.example`
                                becomes `//evil.example` — the protocol-relative escape
                                wearing a slash costume. Rejected anywhere in the path.
  - control chars / CR / LF   → would land in the `Location` header verbatim; CRLF in a
                                header value is response-splitting/header-injection.
                                Whitespace has no business in a site path either.

Normalization (AC-R1.04): both paths store with a leading `/` and WITHOUT a trailing
slash (`/foo/` → `/foo`), because the real BigCommerce corpus mixes both forms and a
request can arrive either way. Normalize once at write, once at lookup — one row serves
both forms. The root path `/` is not a valid old_path (the home page always exists) nor
required as a new_path spelling issue (it stays `/`).

Chain/self/live-collision rejections need DB state, so they live in the router
(routers/redirects.py) — the schema layer owns everything decidable from the value alone.
"""

from __future__ import annotations

import re

from pydantic import BaseModel, Field, field_validator

# One compiled vocabulary for "characters that must never reach a Location header".
# \x00-\x1f covers CR/LF and every other C0 control; \x7f is DEL; a literal space is
# not path-legal either (a real space arrives percent-encoded).
_FORBIDDEN_CHARS = re.compile(r"[\x00-\x1f\x7f ]")


def normalize_path(raw: str) -> str:
    """Normalize a site path: strip surrounding whitespace, drop the trailing slash.

    `/rockstar-face-body-original/` and `/rockstar-face-body-original` are the SAME
    address (AC-R1.04) — the map stores and looks up the slashless form. `/` alone is
    preserved (stripping it would yield the empty string, which is not a path).
    """
    path = raw.strip()
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/")
    return path


def validate_site_path(path: str) -> str:
    """Reject every non-relative-site-path shape. Returns the normalized path.

    Raises ValueError with a stable, reportable reason string — the bulk upsert's
    honest manifest (AC-R1.06) surfaces these verbatim, so each reason names the
    rejection precisely rather than a generic "invalid".
    """
    path = normalize_path(path)
    if not path:
        raise ValueError("empty path")
    if _FORBIDDEN_CHARS.search(path):
        # Header-injection guard — see module docstring.
        raise ValueError("path contains whitespace or control characters")
    if "\\" in path:
        # Backslash → slash normalization in browsers makes /\evil.example
        # protocol-relative. No legitimate site path contains a backslash.
        raise ValueError("path contains a backslash")
    if path.startswith("//"):
        # Protocol-relative URL, not a site path.
        raise ValueError("protocol-relative URL is not a site path")
    if not path.startswith("/"):
        # Catches absolute URLs and every scheme form (https:, javascript:, …)
        # as well as bare relative fragments.
        raise ValueError("path must start with '/'")
    return path


class RedirectRule(BaseModel):
    """One old→new rule as submitted to the bulk upsert.

    Both paths run the full site-path validation at parse time — a rule that fails
    HERE never reaches the router (Pydantic 422s the envelope). The router's own
    per-rule skip path (chains, live-page collisions) handles what the schema
    cannot decide from the value alone.
    """

    old_path: str = Field(
        ...,
        description="The retired public path (leading '/', no trailing slash). Upsert key.",
        examples=["/rockstar-face-body-original"],
    )
    new_path: str = Field(
        ...,
        description="The live destination — a relative site path only, same normalization.",
        examples=["/shop/rockstar-face-body-original"],
    )

    @field_validator("old_path", "new_path")
    @classmethod
    def _site_path(cls, v: str) -> str:
        return validate_site_path(v)


class RedirectBulkUpsert(BaseModel):
    """The bulk write envelope (AC-R1.06) — the importer's write contract.

    Idempotent by construction: rules key on `old_path`, a re-run updates in place.
    """

    rules: list[RedirectRule] = Field(
        ...,
        min_length=1,
        description="Rules to upsert, keyed on old_path. Order is irrelevant.",
    )


class RedirectSkipped(BaseModel):
    """One rejected rule in the honest manifest (PQ-5) — reported, never coerced."""

    old_path: str = Field(..., description="The submitted rule's old_path (as given).")
    reason: str = Field(
        ...,
        description="Why the rule was skipped.",
        examples=["old_path collides with a live page"],
    )


class RedirectBulkResult(BaseModel):
    """The bulk upsert's honest manifest: N upserted, M skipped with reasons (AC-R1.06)."""

    upserted: int = Field(..., description="Rules written (created or updated in place).")
    skipped: list[RedirectSkipped] = Field(
        ..., description="Rules rejected, each with its reason. Empty on a clean run."
    )


class RedirectResolveResponse(BaseModel):
    """The resolve hit: where the old path now lives. A miss is a plain 404."""

    new_path: str = Field(
        ...,
        description="The live destination for the queried path (relative site path).",
        examples=["/shop/rockstar-face-body-original"],
    )


class _RedirectErrorBody(BaseModel):
    code: str = Field(..., examples=["NOT_FOUND"])
    message: str = Field(..., examples=["Resource not found."])


class RedirectErrorResponse(BaseModel):
    """Uniform error envelope for /api/redirects* failures — the canonical
    `{error: {code, message}}` shape every backend surface shares.

    Codes used here:
      - NOT_FOUND        — 404 on a resolve miss (no rule for the queried path).
      - UNAUTHENTICATED  — 401 on an anonymous bulk upsert.
      - VALIDATION_ERROR — 422 on a malformed envelope.
    """

    error: _RedirectErrorBody
