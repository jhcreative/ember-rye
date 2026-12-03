"""Environment-driven settings, validated at startup.

Per AC-04.04 (S1-04): the four required env vars must be present at boot or
the process fails to start. Pydantic groups missing-field errors into a single
ValidationError, so the operator sees every missing var at once instead of
fixing them one-at-a-time.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# The edge's request-body cap: Caddyfile.template `request_body max_size 12MB` (ADR-0067).
# Caddy reads "MB" as 10^6 bytes, not 2^20 — measured 2026-09-24 against caddy:2-alpine with a
# body-reading upstream: 12,000,000 bytes pass, 12,000,001 get Caddy's own 413. BACKLOG-0030:
# the app's upload cap must stay far enough BELOW it that an upload one byte over the app's cap
# still reaches the app (its 413 carries the standard error envelope; Caddy's is an empty body).
# scaffold/tests pins this number to the template, so neither side can move alone.
EDGE_REQUEST_BODY_MAX_BYTES = 12_000_000
# Multipart framing around the file (boundary, part headers, the other form fields) — generous.
UPLOAD_ENVELOPE_HEADROOM_BYTES = 64 * 1024


class Settings(BaseSettings):
    """All runtime configuration for one Tailor instance.

    Required fields have no default — Pydantic raises ValidationError if any
    are missing from the environment, listing every offender. That is the
    fail-fast behavior AC-04.04 mandates.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # --- Required at startup ---------------------------------------------------
    DATABASE_URL: str = Field(
        ...,
        description=(
            "Async Postgres DSN (postgresql+asyncpg://...) the running app connects with. Since "
            "v0.9.96 it names the least-privilege APP role (BACKLOG-0237, core.db_roles)."
        ),
    )
    MIGRATION_DATABASE_URL: str = Field(
        default="",
        description=(
            "The OWNER's DSN, used by Alembic and core.db_roles only (BACKLOG-0237). Empty on a "
            "one-role .env, where migrations fall back to DATABASE_URL. Compose blanks it for "
            "the backend and frontend containers, so the running app never holds it."
        ),
    )
    JWT_SECRET: str = Field(
        ...,
        min_length=32,
        description="HMAC secret for JWT signing. Min 32 chars.",
    )
    ADMIN_EMAIL: str = Field(
        ...,
        description=(
            "Bootstrap agency admin email. Seeds the first `users` row on startup "
            "(ADR-0026) — after that, login reads the users table, not this value "
            "directly. Kept required so a fresh instance always has one working "
            "agency login without a separate manual seed step."
        ),
    )
    ADMIN_PASSWORD_HASH: str = Field(
        ...,
        description=(
            "bcrypt hash of the bootstrap admin's password. Plaintext is never "
            "stored. Only consulted at startup to seed/refresh the bootstrap "
            "user's row (core.bootstrap) — routine login goes through the users "
            "table like any other account."
        ),
    )
    # Optional — the bootstrap row's Name column falls back to the bare email
    # (models/users.py's displayName pattern) when these are unset, which is a
    # correct, honest default for a fresh instance whose operator hasn't been
    # asked their name yet. NOT scaffold-CLI-wired (no `{{ADMIN_FIRST_NAME}}`
    # placeholder) — hand-fill in .env if you want the bootstrap row to show a
    # real name from day one; this is a nicety, not part of the required
    # provisioning flow.
    ADMIN_FIRST_NAME: str = Field(
        default="", description="Bootstrap admin's first name (optional)."
    )
    ADMIN_LAST_NAME: str = Field(default="", description="Bootstrap admin's last name (optional).")

    # Session cookie Secure flag. Default True (production is HTTPS-only, T-S1).
    # The local-dev stack serves plain HTTP on localhost, where a Secure cookie is
    # silently dropped by the browser — so docker-compose.local sets this False.
    # NEVER set False on a public/production instance: it would leak the session on
    # any HTTP downgrade (round-trip with Orly before touching this in prod).
    SESSION_COOKIE_SECURE: bool = Field(
        default=True,
        description="Set the session cookie's Secure flag. False only for local HTTP dev.",
    )

    # --- Session rotation (ADR-0018) ---
    SESSION_RENEW_GRACE_SECONDS: int = Field(
        default=10,
        ge=0,
        description=(
            "Grace window in which the immediately-previous session jti is still "
            "accepted after a rotation — absorbs the multi-tab / in-flight race "
            "(ADR-0018). Seconds-wide; do not widen without Orly."
        ),
    )
    SESSION_ABSOLUTE_MAX_SECONDS: int = Field(
        default=12 * 60 * 60,
        gt=0,
        description=(
            "Hard ceiling on a session's total life, measured from LOGIN and unaffected "
            "by renewal. The sliding session (ADR-0018) extends `exp` on activity, so "
            "without this a session has no upper bound at all — and neither does a "
            "STOLEN one, since renew only requires a currently-valid cookie (Orly, "
            "merge gate 2026-08-04). Past this, every request 401s and the user logs in "
            "again. 12h covers a working day in one sitting; lowering it is free, "
            "raising it is a decision for Orly."
        ),
    )

    # --- Password screening (BACKLOG-0001, NIST SP 800-63B §5.1.1.2) ---
    # The 8-char floor cites 800-63B, and that standard drops composition rules
    # only BECAUSE it assumes the verifier screens against known-breached
    # secrets. core/password_screening.py is that screening. All three settings
    # have working defaults — a scaffolded instance screens without being
    # configured, which is the point (an operator must opt OUT, never opt in).
    PASSWORD_SCREENING_ENABLED: bool = Field(
        default=True,
        description=(
            "Screen newly-chosen passwords against the known-breached corpus. "
            "False disables the check entirely — an instance that must make no "
            "outbound request on the reset path. Disabling REMOVES the only "
            "defense against credential stuffing (Orly before flipping this)."
        ),
    )
    PASSWORD_SCREENING_URL: str = Field(
        default="https://api.pwnedpasswords.com/range",
        description=(
            "Range-query base URL for the breach corpus. k-anonymity: only the "
            "first 5 hex chars of the candidate's SHA-1 are ever sent, never the "
            "password and never a full hash. Repointable at a self-hosted mirror; "
            "it is a fixed operator-set constant, never user input (no SSRF surface)."
        ),
    )
    PASSWORD_SCREENING_TIMEOUT_SECONDS: float = Field(
        default=2.0,
        gt=0,
        description=(
            "Timeout for the corpus lookup. Kept short deliberately: the check "
            "fails OPEN, so a slow corpus must not hold a password reset hostage."
        ),
    )

    # --- Optional --------------------------------------------------------------
    COMMIT_SHA: str = Field(default="unknown", description="Surfaced by /api/health.")
    SITE_NAME: str = Field(default="", description="Public site name.")
    SITE_DOMAIN: str = Field(default="", description="Public site canonical domain.")

    # --- Media / storage (ADR-0009) ---
    STORAGE_BACKEND: str = Field(
        default="local", description="Media storage backend: 'local' (filesystem) or 'storagebox'."
    )
    MEDIA_ROOT: str = Field(
        default="/data/media", description="LocalStorage root directory for uploaded media."
    )
    # Env-overridable, but never past the edge: an override that crosses it refuses to start
    # rather than shipping uploads that fail at Caddy as an opaque 413 (BACKLOG-0030).
    MAX_UPLOAD_BYTES: int = Field(
        default=10 * 1024 * 1024,
        gt=0,
        le=EDGE_REQUEST_BODY_MAX_BYTES - UPLOAD_ENVELOPE_HEADROOM_BYTES,
        description="Max upload size in bytes; larger uploads 413. Must stay below the edge cap.",
    )
    # ALBUM-07 — reference-instance seed images. The directory is EMPTY in every
    # generated client instance; the scaffold fills it only for `--seed-media`
    # (a JHC reference/demo build). An empty or absent directory makes
    # `core.bootstrap.ensure_seed_media` a no-op, which is the client default.
    SEED_MEDIA_DIR: str = Field(
        default="seed_media",
        description=(
            "Directory of reference-instance seed images, relative to the app root. "
            "Empty in client instances — the seed step no-ops when it holds no images."
        ),
    )

    # --- Integrations / feeds (Plan 1 — universal RSS reader) ---
    # All optional so existing instances boot unchanged. Defaults are tuned for
    # brochure traffic + compute restraint (one fetch per source per TTL).
    FEED_CACHE_TTL_SECONDS: int = Field(
        default=900,
        description="How long a fetched feed is served before a refresh (single-flight).",
    )
    FEED_FETCH_TIMEOUT_SECONDS: float = Field(
        default=8.0,
        description="Per-request timeout for an outbound feed fetch. A hang must not pile up.",
    )
    FEED_MAX_BYTES: int = Field(
        default=2 * 1024 * 1024,
        description="Max bytes read from a feed response; larger is refused (resource guard).",
    )

    # --- Static & module feed sources (FEEDS-03, ADR-0033) ---
    # `static` feeds carry author-supplied records inline in the page's `feeds`
    # jsonb (no fetch, no cache). These knobs bound that surface so one binding
    # can't carry an unbounded blob and an import can't read an unbounded upload.
    MAX_STATIC_ITEMS: int = Field(
        default=500,
        description="Max records a single static feed binding may carry (>cap → 422). "
        "The cap makes 'this feed is too big' a loud smell, not a silent memory sink; "
        "a dedicated static_feed_item table is the deferred answer if a feed exceeds it.",
    )
    FEED_IMPORT_MAX_BYTES: int = Field(
        default=1 * 1024 * 1024,
        description="Max bytes read from a feed import upload (CSV/JSON); larger → 413. "
        "Bounded read (never an unbounded await file.read()) — FEEDS-03b import.",
    )
    MAX_REVIEW_TEXT: int = Field(
        default=5000,
        description="Max characters in a single review's body text; longer → the row is "
        "skipped with an honest reason at import (FEEDS-03b/03c).",
    )

    # --- Multi-user auth / self-serve password reset (ADR-0026) ---
    # Optional so an instance that hasn't set up Resend yet still boots — login,
    # sessions, and every existing route work unchanged. Only the two new
    # password-reset endpoints need these; they fail closed (503-style AppError,
    # not a silent no-op) if RESEND_API_KEY is unset when a reset is requested.
    RESEND_API_KEY: str = Field(
        default="",
        description=(
            "Resend API key for transactional email (password reset). Same trust "
            "tier as JWT_SECRET — never logged, never returned in a response."
        ),
    )
    # ecom09 — where the merchant's copy of a new order goes. Empty = no merchant copy; the
    # buyer's receipt still sends. Read here rather than via `os.environ` so it is one Settings
    # object end to end (Cesar's review, 2026-09-08).
    ORDER_NOTIFY_EMAIL: str = Field(default="", description="Merchant order-notification address.")
    # Does the BUYER get the receipt? Default yes: every client site is unchanged. A demo shop
    # turns it off (Ember & Rye, John 2026-12-01) so a visitor's typed address is never mailed;
    # the merchant's copy to ORDER_NOTIFY_EMAIL still goes.
    ECOM_BUYER_RECEIPT: bool = Field(
        default=True, description="Send the buyer a receipt when an order is paid."
    )
    # The SANDBOX email list (John, 2026-12-01), the counterpart of Authorize.net's sandbox: a
    # demo's customer list that records each sign-up on this site and calls no ESP. Never a
    # default and never a fallback: empty unless a deploy sets it, and even then the site still
    # selects it in its email settings. Only "" or "sandbox" are accepted.
    EMAIL_LIST_PROVIDER: Literal["", "sandbox"] = Field(
        default="", description="'sandbox' enables the local, no-ESP email list for a demo."
    )
    # BACKLOG-0431 — where a Signup block's owner notice goes, when the block asks for one. Empty
    # = ORDER_NOTIFY_EMAIL (one owner address per site is the common case, and a brochure site
    # with no shop sets only this); both empty = no notice, logged. Never shown publicly.
    SIGNUP_NOTIFY_EMAIL: str = Field(
        default="",
        description="Owner address for Signup-block notices; empty → ORDER_NOTIFY_EMAIL.",
    )
    RESEND_FROM_EMAIL: str = Field(
        default="",
        description="Verified Resend sender address, e.g. 'noreply@{{DOMAIN}}'.",
    )
    APP_BASE_URL: str = Field(
        default="",
        description=(
            "Public base URL of this instance (e.g. 'https://example.com'), used "
            "to build the password-reset link sent by email. No trailing slash."
        ),
    )
    # BACKLOG-0271 — the fallback for APP_BASE_URL. Every instance's .env already carries
    # `ORIGIN=https://{{DOMAIN}}` for the frontend's CSRF check, and the backend reads the same
    # .env (env_file), so the public origin was always here; the reset link just never looked.
    ORIGIN: str = Field(
        default="",
        description=(
            "The instance's public origin (.env's ORIGIN, shared with the frontend). The "
            "password-reset link's base when APP_BASE_URL is unset."
        ),
    )
    PASSWORD_RESET_TTL_SECONDS: int = Field(
        default=3600,
        ge=60,
        description="How long an issued password-reset token remains usable (default 1h).",
    )

    # --- The Traffic Ledger (BACKLOG-0265 S2) ----------------------------------------------
    # Read ONLY by core/traffic/ (Orly O-4, A.2-1: a `git grep` holds every other file to it).
    DOMAIN: str = Field(
        default="",
        description="The site's domain (.env's DOMAIN). It and www.<DOMAIN> are the traffic hosts.",
    )
    TRAFFIC_HOST_ALIASES: str = Field(
        default="",
        description=(
            "More hosts this instance answers for, comma-separated (e.g. `rebuild.<domain>`). "
            "Any other Host header is counted as `(other)` (Orly M-3)."
        ),
    )
    TAILOR_OPS_IPS: str = Field(
        default="",
        description=(
            "Addresses/CIDRs our own deploy checks come from, comma-separated. Only these (and "
            "box-local sources) are 'Our own checks'; the tailor-check/ user agent alone is not "
            "(Orly O-9)."
        ),
    )
    TRAFFIC_LOG_DIR: str = Field(
        default="/var/log/tailor",
        description="Container path of the read-only access-log mount (ADR-0103).",
    )


def public_base_url(settings: Settings) -> str | None:
    """The origin an emailed link is built on: APP_BASE_URL, else ORIGIN — or None.

    BACKLOG-0271. The reset link was `f"{APP_BASE_URL}/reset-password?token=…"` with
    APP_BASE_URL defaulting to "" and commented out in the scaffold's .env, so every box that
    never set it emailed `http:///reset-password?token=…` — a link nothing can open, sent under
    a 200. None means "no clickable origin": blank, no http(s) scheme, or no host (`https://`
    is what ORIGIN renders to when DOMAIN was blank). The caller must refuse rather than send.
    One trailing slash is stripped so the join never doubles it.

    A HOSTNAME, not a netloc (PR #240 S-1): `https://@` and `https://:443` have a netloc and no
    host. Userinfo is refused because `https://user@evil.example` reads as one host and goes
    to another. A query or fragment is refused because the link is built by appending
    `/reset-password?token=…`, which would then land inside a query value or after a `#` —
    the token carried somewhere the reset page never reads it. Checked on the raw string,
    since `urlsplit` reports an empty `?` or `#` as no query or fragment at all.
    """
    for candidate in (settings.APP_BASE_URL, settings.ORIGIN):
        base = candidate.strip().rstrip("/")
        if not base:
            continue
        parts = urlsplit(base)
        if (
            parts.scheme in ("http", "https")
            and parts.hostname
            and "@" not in parts.netloc
            and "?" not in base
            and "#" not in base
        ):
            return base
    return None


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Singleton accessor. First call validates env; subsequent calls are cached.

    Module-level callers (main.py) invoke this at import time so a misconfigured
    instance refuses to start instead of accepting traffic and failing per
    request.
    """
    return Settings()  # type: ignore[call-arg]  # required fields arrive from the environment
