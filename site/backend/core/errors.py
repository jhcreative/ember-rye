"""Application error envelope — `{"error": {"code": str, "message": str}}`.

Every error response from the backend uses this single shape. The structured
envelope replaces FastAPI's default `{"detail": ...}` so the frontend has one
parser for every error mode, and so future fields (`field`, `request_id`,
etc.) can be added under `error` without a breaking change.

Two security properties are load-bearing in this module:

  1. Email-enumeration defense (T-I5). A bad-email login and a bad-password
     login MUST emit byte-identical bodies. The way we keep that true is the
     `_DEFAULT_MESSAGES` registry: both raise sites pass only the code; the
     message is read from one place. Pass NO `message` override at AUTH-min
     raise sites — that's how the enumeration channel reopens.

  2. Uniform 401 (T-S1 / T-E1). The four "not authenticated" failure modes
     (no cookie, expired, tampered, wrong-secret) collapse to the same
     `UNAUTHENTICATED` envelope. Same registry, same rationale.

Adding a new error code is two lines: append to `_DEFAULT_MESSAGES` and raise
`AppError("NEW_CODE", status=4XX)`. Adding a per-call `message` override is
intentional and rare — limited to cases where the call site knows something
the registry can't (e.g., a field name in a validation error). At AUTH-min
raise sites, never override.
"""

from __future__ import annotations

from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

# ---- Canonical messages ----------------------------------------------------
#
# One source of truth for every error code's user-facing message. Add a code
# here before raising `AppError("NEW_CODE", ...)` — the constructor reads this
# table when no explicit `message` override is given.

_DEFAULT_MESSAGES: dict[str, str] = {
    # AUTH-min — uniform across bad-email AND bad-password (T-I5).
    "INVALID_CREDENTIALS": "Invalid email or password.",
    # AUTH-min — uniform across no-cookie / expired / tampered / wrong-secret.
    "UNAUTHENTICATED": "Authentication required.",
    # ADR-0026 — authenticated, but the caller's role doesn't permit this route
    # (require_agency). Not an enumeration concern: the caller already knows
    # who they are, so a distinct message is fine here (unlike the two above).
    "FORBIDDEN": "You do not have permission to perform this action.",
    # ADR-0026 — password-reset accept, uniform across bad/expired/consumed
    # token (T-I5-family: don't tell an attacker WHICH of the three is true).
    "RESET_TOKEN_INVALID": "This password reset link is invalid or has expired.",
    # ADR-0026 — password-reset request, tripped by core.rate_limit. Same
    # message regardless of IP/email so the caller can't distinguish "you're
    # rate limited" from any other reason a request might be throttled.
    "RATE_LIMITED": "Too many requests. Please try again in a few minutes.",
    # BACKLOG-0271 — this instance has no public origin to build a reset link on (neither
    # APP_BASE_URL nor ORIGIN). Raised BEFORE the account lookup, so it says nothing about
    # whether the email exists; a hostless link sent under a 200 was the defect it replaces.
    "RESET_UNAVAILABLE": (
        "Password reset isn't available on this site right now. "
        "Please contact the site's administrator."
    ),
    # ADR-0027 — POST /api/users duplicate email. NOT an enumeration concern
    # (unlike INVALID_CREDENTIALS/RESET_TOKEN_INVALID): the caller is an
    # authenticated account-manager (agency/admin) creating a row on purpose,
    # not an anonymous prober — a distinct, honest message is correct here.
    "EMAIL_TAKEN": "A user with that email already exists.",
    # SEC-01 (ADR-0005's deferred sign-off, paid) — the caller is authenticated and
    # may own the page, but the WRITE presents raw-code content above their tier:
    # html/scss are editor-tier, js is agency-only (it is handed our CSP nonce at
    # render — see core/content_privilege.py). Distinct from FORBIDDEN so the editor
    # UI can say WHICH surface is out of reach rather than a generic "no".
    # NOT an enumeration concern (same reasoning as FORBIDDEN): the caller already
    # knows their own role. The raise site overrides `message` with the offending
    # field + required tier — the sanctioned override case (see this module's
    # docstring), because only the call site knows which field tripped.
    "CONTENT_PRIVILEGE": ("Your role does not permit authoring raw code on a page."),
    # CMS-01 — slug-not-found, schema/business-rule rejection, home protect.
    # BACKLOG-0001 — the chosen password appears in a known breach corpus
    # (core/password_screening.py). NOT an enumeration concern: the caller holds a
    # valid single-use reset token, so they have already proven control of the
    # mailbox; nothing is leaked by telling them WHY the password was refused. The
    # message must say why — "invalid" would send the user back to try another
    # weak password with no idea what the rule is (PQ-5, DOD-5).
    "PASSWORD_BREACHED": (
        "That password has appeared in a known data breach, so it is not safe to use "
        "here even if it is new to you. Please choose a different one."
    ),
    # BACKLOG-0001 — bcrypt refuses a plaintext over 72 BYTES (core/auth.py
    # MAX_PASSWORD_BYTES), while the schema's soft DoS cap is 128 CHARACTERS. A long
    # passphrase — or a shorter one carrying multi-byte characters — lands between the
    # two and used to surface as a bare VALIDATION_ERROR ("did not pass validation"),
    # which told the user nothing actionable about a password they had every reason to
    # think was excellent. Bytes, not characters, is the honest unit here and the
    # message says so.
    # The composition rule (John, 2026-08-08). The message NAMES THE CLASSES rather than
    # saying "invalid": a rule the user cannot see is a rule they can only satisfy by
    # guessing, which is the same defect PASSWORD_TOO_LONG exists to fix. The reset form
    # shows all of them up front, so this message is the fallback for anyone who reaches
    # the API another way — it still has to stand on its own.
    "PASSWORD_TOO_SIMPLE": (
        "That password needs an uppercase letter, a lowercase letter, a number and a "
        "symbol. It can be anything else you like as well."
    ),
    "PASSWORD_TOO_LONG": (
        "That password is too long. The limit is 72 bytes — note that accented and "
        "non-Latin characters use more than one byte each."
    ),
    "NOT_FOUND": "Resource not found.",
    "MEDIA_IN_USE": "That image is still in use. Remove it from the places listed first.",
    # BACKLOG-0511 — the stable media name and the footer image.
    "MEDIA_ALIAS_TAKEN": "Another image already uses that name. Choose a different one.",
    "MEDIA_RENDITION_REQUIRED": "A named image is served only as a rendition: add a listed ?w=.",
    "FOOTER_IMAGE_NOT_FOUND": "That footer image is not in the media library.",
    "NOT_FOUND_IMAGE_NOT_FOUND": "That 404 picture is not in the media library.",  # BACKLOG-0559
    # BACKLOG-0155 — site documents.
    "DOCUMENT_IN_USE": "That document is still linked. Remove the links listed first.",
    "DOCUMENT_NAME_TAKEN": "Another document already uses that name. Choose a different one.",
    "INVALID_DOCUMENT_NAME": (
        "That name has no letters or numbers to make an address from. Use letters, numbers "
        "and hyphens."
    ),
    "UNSUPPORTED_DOCUMENT_TYPE": "Documents must be PDF files.",
    "VALIDATION_ERROR": "Request did not pass validation.",
    # Extended by RENAME-01 (was delete/reorder only): a rename is a write to
    # this same protected row, and home's slug isn't a public address anyone
    # links to (it renders at "/", not "/{slug}") — renaming it would write a
    # 301 that is never consulted while also un-reserving the literal string
    # "home" for a future page, exactly the shadow RESERVED_SLUGS exists to
    # prevent. Reused rather than a new code: it is the same "home is
    # protected" fact, now true of a third verb.
    "HOME_PAGE_PROTECTED": "The home page cannot be deleted, reordered, or renamed.",
    # UPM-01 reparent (BLOG-02b honest-error, DOD-5) — a page's placement change can
    # fail for FOUR distinct reasons. They used to collapse into the opaque generic
    # VALIDATION_ERROR, which hid a whole broken workflow (a child re-pointed off a
    # module pillar like /blog surfaced only as "did not pass validation"). Each now
    # names WHICH placement rule broke, so the editor can say something true and the
    # next debugger reads the cause off the code, not a stack trace. A module pillar
    # is a VALID parent — none of these fire merely because the parent is module-mode.
    "UNKNOWN_PARENT": "The chosen parent page does not exist or is not a top-level page.",
    "PARENT_IS_SELF": "A page cannot be placed under itself.",
    "ONE_LEVEL_VIOLATION": (
        "This page has child pages, so it cannot be placed under another page — "
        "the page hierarchy is only one level deep."
    ),
    "DUPLICATE_SLUG": "A page with this URL slug already exists in that location.",
    # ADR-0047 §1 — a module pillar (e.g. /shop, /blog) owns its child pages' admin
    # surface, so its children are created/managed in the module's own console, never
    # as plain pages in the global tree. A generic create/reparent naming a module
    # pillar as parent is refused (belt-and-braces behind the +Page picker exclusion).
    "MODULE_PILLAR_PARENT": (
        "This is a module page. Add and manage its items from the module's own tab, "
        "not as a page here."
    ),
    # ADR-0029 — a 'module'-mode page named a module not installed in this instance
    # (the scaffold did not vendor it in). A page cannot mount what was never installed.
    "UNKNOWN_MODULE": "That module is not installed in this site.",
    # v1.1.6 review M-1 — a module mounts on ONE top-level page: its pillar (0501). The raise
    # site names the page holding it; this is the fallback.
    "MODULE_ALREADY_MOUNTED": "This module is already on another top-level page.",
    # UPM-01 — a pillar (a page with children) cannot be deleted while children
    # remain; the operator moves or deletes them first (the FK is ON DELETE
    # RESTRICT, so the cascade is intentionally absent — PQ-5, no silent destruction).
    "HAS_CHILDREN": "This page has child pages. Move or delete them before deleting it.",
    # BACKLOG-0456 — a page PUT based on a version the page has since moved past (another
    # tab, another person, a script saved in between). Nothing was written. The current
    # `updated_at` rides `error.details` so the client can reload to it. Not an enumeration
    # concern: the caller already passed the read and ownership checks for this page.
    "PAGE_CHANGED": (
        "This page changed since you opened it. Nothing was saved. Reload to see the newer version."
    ),
    # A child may only hang off a PILLAR — a top-level HEADER page (John, 2026-09-11).
    # Top-level alone is not enough: footer and private pages are top-level too, so
    # `privacy/about` resolved happily and produced a page reachable at a path no
    # navigation offers, absent from the footer it used to sit in. Named separately from
    # VALIDATION_ERROR because the operator's next move differs — this one is "pick a
    # different parent", not "fix the field".
    "PARENT_NOT_PILLAR": (
        "A page can only sit under a pillar (a top-level page in the header). "
        "Choose a pillar as its parent, or leave it top-level."
    ),
    # UPM — a site is capped at 5 pillars (non-home top-level pages); add the page
    # under an existing pillar instead.
    "PILLAR_LIMIT": (
        "A site can have at most 5 pillars (top-level pages). Add this page under a pillar instead."
    ),
    # Media (ADR-0009) — upload rejections.
    "UNSUPPORTED_MEDIA_TYPE": "Unsupported file type. Allowed: PNG, JPEG, WebP, GIF.",
    "FILE_TOO_LARGE": "File exceeds the maximum upload size.",
    # BACKLOG-0144 — the restore path only fills a row whose bytes are GONE; it is not a
    # way to swap a published image under an unchanged id.
    "BYTES_PRESENT": "This image already has its bytes; upload a new image instead.",
    # The restore gate could not ASK storage whether the bytes are there. Unknown refuses —
    # treating it as "gone" would let the guard pass and overwrite a live image.
    "STORAGE_UNAVAILABLE": "Media storage could not be reached. Try again.",
    # Brand logo (SITE-LOGO-01) — honest, fixable rejections (PQ-5). Distinct
    # messages are correct here (no enumeration concern): the admin needs to know
    # WHICH rule the source broke.
    "LOGO_UNREADABLE": "Could not read that file as an image. Upload a PNG, JPEG, WebP, or GIF.",
    "LOGO_BAD_ASPECT": "Upload a roughly square logo (between 4:5 and 5:4).",
    "LOGO_TOO_SMALL": "Logo is too small. Upload an image at least 512px on its shorter side.",
    # Site icons (ICON-01) — mark + favicon-set upload rejections (PQ-5; honest, fixable).
    # SVG_* are the sanitiser gate (Orly, BP-6 — fail closed); ICON_*/FAVICON_* the generator.
    "SVG_TOO_LARGE": "That SVG is too large. Icons should be small, simple files.",
    "SVG_MALFORMED": "Could not read that file as an SVG.",
    "SVG_UNSAFE": (
        "That SVG contains script, external references, or other unsafe content and was refused."
    ),
    "ICON_UNREADABLE": "Could not read that file as an image. Upload an SVG or a PNG.",
    "ICON_TOO_SMALL": (
        "Image is too small. Upload a PNG at least 300px on its shorter side, or an SVG."
    ),
    "ICON_BAD_ASPECT": (
        "That image is too long and narrow for an icon. Upload a PNG no wider than 8:1 either way,"
        " or an SVG."
    ),
    "ICON_SVG_UNRENDERABLE": "That SVG could not be rendered to a favicon.",
    "FAVICON_BAD": "Could not use that favicon. Upload an SVG or an .ico file.",
    # Brand palette (HERO-01, AC-2) — the governing body-text-on-background pair
    # must clear AA 4.5:1 or the PUT is rejected. An accessibility invariant, not
    # a preference: text below the floor is hard to read for low-vision users.
    "BRAND_TEXT_CONTRAST": (
        "Body text and background must have a contrast ratio of at least 4.5:1 (WCAG AA)."
    ),
    # Feeds (Plan 1) — feed-binding resolution + fetch.
    "UNKNOWN_FEED": "No feed binding by that name exists on this page.",
    "FEED_UNAVAILABLE": "The feed source could not be reached.",
    # Feed import (FEEDS-03b) — static-feed data upload (CSV / Google JSON).
    "FEED_IMPORT_TOO_LARGE": "The import file exceeds the maximum size.",
    "FEED_IMPORT_INVALID": "The import file could not be parsed.",
    # BACKLOG-0533: a header wider than FEED_IMPORT_MAX_COLUMNS, refused before a row is read.
    "FEED_IMPORT_TOO_WIDE": "The import file has more columns than an import reads.",
    # On-site reviews (ECOM-REV-01) — the public write and the editor's decision.
    "UNKNOWN_PAGE": "No published page by that id.",
    "NOT_A_REVIEWS_FEED": "That feed cannot take a review.",
    "FEED_NOT_PLACED": "That page does not place the named reviews feed.",
    "ALREADY_DECIDED": "This submission has already been decided.",
    # Module feeds (FEEDS-03d, ADR-0033 §5) — a 'module' binding named a feed no
    # installed module declares here (defense in depth, mirrors UNKNOWN_MODULE).
    "UNKNOWN_MODULE_FEED": "That module feed is not available in this site.",
    # Blocks (BLOCKS-01 / ADR-0023 OQ-3, AC-8) — the publish-gate Section contract.
    # The registry message is the generic fallback; the publish-gate raise site
    # overrides `message` with the offending block index (the call site knows which
    # block failed — the sanctioned per-call override case in this module's docstring).
    # BACKLOG-0454 AC-4 — a post's Published date is a record of when it went out, never a
    # schedule. The Workbench field says the same words before the request is sent.
    "PUBLISHED_AT_IN_FUTURE": "A post can't be dated after today.",
    "SECTION_INCOMPLETE": (
        "A Section must have at least one heading and one non-empty paragraph before publishing."
    ),
    # RENAME-01 — a page rename cascades a 301 for itself and every child (their
    # full path changes with the parent's slug). If any one of those redirects
    # cannot be honestly written — it would form a chain against an existing
    # manual redirect rule (core.redirects.apply_redirect_rules) — the WHOLE
    # rename is refused rather than landing with a slug changed and a link
    # silently missing its redirect (PQ-5). The raise site overrides `message`
    # with which path pair conflicted and why (the sanctioned per-call override
    # case, this module's docstring) — the registry text is the fallback.
    "REDIRECT_CONFLICT": (
        "Renaming this page would require a redirect that conflicts with an "
        "existing one. Resolve the conflicting redirect rule first."
    ),
    # GA-06 — the analytics write endpoint's oversized-field rejection. Same shape as
    # FILE_TOO_LARGE/FEED_IMPORT_TOO_LARGE (a genuine size cap, not a shape/type
    # failure), reused across whichever field breached (path or session_id) — the raise
    # site overrides `message` to name which one and its limit (the sanctioned per-call
    # override case, this module's docstring).
    "PAYLOAD_TOO_LARGE": "That request exceeds the maximum allowed size.",
    # BACKLOG-0265 — the Traffic Ledger. The 503 must never name a filesystem path (Orly A.1):
    # it says what is missing, not where the operator keeps it.
    "TRAFFIC_LOG_UNAVAILABLE": "The server access log is not readable on this box.",
    "STATEMENT_NOT_FOUND": "There is no traffic statement for that month.",
    "STATEMENT_NOT_CLOSED": "This month is still open. Its statement is issued after it closes.",
}


class AppError(Exception):
    """Application-level error with a stable envelope.

    Raise from any router or dependency; the registered handler turns it into
    a `{"error": {"code", "message"}}` JSON response with the given status.

    Args:
        code: One of the keys in `_DEFAULT_MESSAGES`. The handler emits this
            verbatim as `error.code` so the frontend can branch on it.
        status: HTTP status to emit. Defaults to 400 for raises that forget
            to specify; production raise sites always pass an explicit status.
        message: Optional override for the user-facing message. Leave as
            `None` (the default) on AUTH-min raise sites — the registry's
            canonical text is the security-correct choice. Override only when
            the call site has context the registry can't carry.
    """

    def __init__(
        self,
        code: str,
        status: int = 400,
        message: str | None = None,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.code = code
        self.status = status
        # Response headers the envelope must carry — `Retry-After` on a 429 (BACKLOG-0239).
        self.headers = headers
        # Structured facts a client can act on beside the message — the referrers a media
        # delete was refused for (BACKLOG-0198). Emitted only when present, so every
        # existing envelope is byte-identical.
        self.details = details
        # Fall through to registry on no override. KeyError here is the right
        # failure mode: a code not in the registry is a programming error,
        # caught at the first raise — better than silently returning an empty
        # message to a real user.
        self.message = message if message is not None else _DEFAULT_MESSAGES[code]
        # Pass a useful repr to Python tooling — `str(exc)` reads naturally.
        super().__init__(f"{code}: {self.message}")


async def app_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """FastAPI handler — wire via `app.add_exception_handler(AppError, ...)`.

    Returns a `JSONResponse` with the envelope. `request` is unused (FastAPI's
    handler signature requires it). The signature uses `Exception` rather than
    `AppError` so it satisfies starlette's exception-handler typing; the cast
    inside is safe because the handler is registered against `AppError` only.
    """
    assert isinstance(exc, AppError)  # registered handler invariant
    error: dict[str, Any] = {"code": exc.code, "message": exc.message}
    if exc.details is not None:
        error["details"] = exc.details
    return JSONResponse(status_code=exc.status, content={"error": error}, headers=exc.headers)


# ---- Framework HTTPException → envelope (0.9.9 review, Orly L-4) -------------
#
# The app never raises HTTPException itself — every application error is an
# AppError, funnelled through the handler above. The ONLY HTTPExceptions that
# reach a client are framework-generated: an unmatched route (404) and a wrong
# method on a real route (405). Starlette's default handler answers those with
# `{"detail": "Not Found"}` — the one response shape that escapes our envelope.
# A probe of `/api/<anything>` returned exactly that while every real error is
# `{"error": {"code", "message"}}`, so the frontend needed a second parser and
# the framework was disclosed for free. This maps those framework errors onto
# the same envelope. It is NOT routed through AppError's registry — these codes
# are generic by nature (no call site with context to carry a better message).

_HTTP_STATUS_ERRORS: dict[int, tuple[str, str]] = {
    404: ("NOT_FOUND", _DEFAULT_MESSAGES["NOT_FOUND"]),
    405: ("METHOD_NOT_ALLOWED", "That method is not allowed on this URL."),
}


async def http_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Reshape a framework HTTPException onto the app error envelope.

    Wire via `app.add_exception_handler(StarletteHTTPException, ...)`. Covers the
    404/405 an unmatched route or wrong method produces; any other status falls
    back to a generic code so the envelope shape still holds for the frontend's
    single parser. `request` is unused (handler signature). The app itself raises
    AppError, never HTTPException, so this only ever fires on framework errors.
    """
    assert isinstance(exc, StarletteHTTPException)  # registered handler invariant
    code, message = _HTTP_STATUS_ERRORS.get(
        exc.status_code, ("HTTP_ERROR", "The request could not be completed.")
    )
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": {"code": code, "message": message}},
    )
