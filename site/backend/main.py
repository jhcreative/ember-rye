"""FastAPI app entrypoint for a Tailor-generated instance.

Phase 1 / S1-04 scope:
  - boot the app
  - load env-validated settings (fails fast on missing required vars)
  - expose `/api/health` for the Docker HEALTHCHECK and uptime monitoring

S2-AUTH-min added /api/auth/{login,logout}. S2-CMS-01 adds /api/pages*.
ADR-0026 added the startup lifespan below, which seeds the bootstrap agency
user (core.bootstrap) before the app accepts traffic — see that module for
why this is insert-only, never a resync on every boot.
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as pkg_version
from typing import Any

from fastapi import FastAPI
from starlette.exceptions import HTTPException as StarletteHTTPException

from core.alteration_apply import stamp_applied_alterations
from core.bootstrap import (
    backfill_media_dimensions,
    ensure_bootstrap_user,
    ensure_seed_media,
    ensure_seed_pillars,
)
from core.build_alterations import ensure_build_alterations
from core.config import get_settings
from core.db import async_session_factory
from core.errors import AppError, app_error_handler, http_exception_handler
from core.health import contributed_health_fields
from core.hero_warm import start_boot_warm
from core.integrations.page_children import register_page_children_feed
from core.kdf_pool import shutdown_bcrypt_pool
from core.log_scrub import install as install_log_scrub
from core.rate_limit import RequestGuardMiddleware
from core.site_alteration import ensure_site_alteration
from routers import alterations as alterations_router
from routers import analytics as analytics_router
from routers import auth as auth_router
from routers import documents as documents_router
from routers import integrations as integrations_router
from routers import media as media_router
from routers import media_named as media_named_router
from routers import pages as pages_router
from routers import portability as portability_router
from routers import redirects as redirects_router
from routers import search as search_router
from routers import site_settings as site_settings_router
from routers import tags as tags_router
from routers import users as users_router
from routers import videos as videos_router


# Resolve the app version once at import time. We try the installed package
# metadata first (the normal case once `pip install -e .` has run), then fall
# back to reading pyproject.toml directly (useful in containers that don't
# install the project as a package), then to "unknown" as a last resort.
def _resolve_version() -> str:
    try:
        return pkg_version("tailor-backend")
    except PackageNotFoundError:
        pass
    try:
        import tomllib  # py3.11+

        pyproject = os.path.join(os.path.dirname(__file__), "pyproject.toml")
        with open(pyproject, "rb") as fh:
            data = tomllib.load(fh)
        return str(data["project"]["version"])
    except Exception:
        return "unknown"


APP_VERSION = _resolve_version()


# THE RELEASE THAT BUILT THIS INSTANCE — not the same question as APP_VERSION, and
# conflating them is what BACKLOG-0087 is about. `APP_VERSION` is the *backend package*
# version from `pyproject.toml`; nothing bumps it per release, so it reads `0.1.0` on
# every instance ever built. `/api/health` reported that number, and `0.1.0` is not a
# missing value — it is a plausible wrong one, which is worse, because it gets written
# into a support note instead of prompting a question.
#
# The scaffold already writes both real answers into the instance's `.env`, and
# `docker-compose`'s `env_file: .env` hands the whole file to the backend, so the facts
# were in this process the entire time and nothing read them. (`COMMIT_SHA`, the name the
# endpoint used to read, is set by NOTHING in the scaffold — measured on a live instance:
# `PUBLIC_TAILOR_VERSION='0.9.18'`, `INSTANCE_REPO_SHA='9aa8292…'`, `COMMIT_SHA=None`.)
# It is kept as a fallback so an operator who exports it by hand is still honoured.
#
# Absent → "unset", never a default that looks like an answer. That distinction IS the
# ticket: the question these fields exist to answer is asked by someone holding a client's
# site and no repo, and a confidently wrong version sends them further from the truth than
# a blank does.
#
# Taken per request rather than at import so the value is testable without the
# env-before-import dance `tests/test_health.py` has to do.
def resolve_instance_version(env: Mapping[str, str]) -> str:
    """The Tailor RELEASE this instance was built from, or `unset`.

    BAKED VALUE FIRST (BACKLOG-0121). `TAILOR_BUILD_VERSION` is stamped into the IMAGE at
    build time by the Dockerfile's ARG, so it cannot drift from the code that is running.
    `PUBLIC_TAILOR_VERSION` comes from `.env` at run time — a label an operator last set by
    hand — and is kept as the fallback so an instance built before this change still answers
    something rather than regressing to `unset`.
    """
    return env.get("TAILOR_BUILD_VERSION") or env.get("PUBLIC_TAILOR_VERSION") or "unset"


def resolve_instance_commit_sha(env: Mapping[str, str]) -> str:
    """The instance repo commit this instance was built from, or `unset`.

    Same order and the same reason as `resolve_instance_version`: the image's own stamp wins
    over the hand-maintained env var.
    """
    return (
        env.get("TAILOR_BUILD_SHA")
        or env.get("INSTANCE_REPO_SHA")
        or env.get("COMMIT_SHA")
        or "unset"
    )


def version_report(env: Mapping[str, str]) -> dict[str, Any]:
    """What `/api/health` says about which build it is, and how much to trust it.

    WHY THIS IS NOT JUST TWO STRINGS (BACKLOG-0121). On 2026-09-05 `johnhiemstra.com` was
    running the `jh-com-944` images — the exact digests pinned in its own `.env` — and
    `/api/health` answered `{"version": "0.9.43", "commit_sha": "d5b1e60"}`. Both strings came
    from `.env`, and neither had been updated when the images were. **The endpoint that exists
    to say which release a box is running named one it was not, for three days.**

    The cost was not the wrong string. It was a wrong CONCLUSION that survived being corrected:
    reading health, a session concluded "production is on 0.9.43 while the repo pins 944 — the
    repo is not tracking the box", raised it as drift, and was told 0.9.44 had never been
    deployed. Both the reading and the rebuttal were consistent with the evidence and both were
    wrong. What settled it was `docker inspect`, which reads the artifact.

    So this reports the artifact's own stamp, and — the part the ticket insists on — **when the
    operator label disagrees with the build, it says so rather than picking one.** A silent
    pick is what produced the three days.

    `status` is deliberately untouched by any of this. `/api/health` is a LIVENESS probe that
    compose and Caddy gate on, and its own docstring promises it stays green during a DB
    maintenance window. A label disagreement is not a reason to fail a container out of
    rotation; it is a reason to tell whoever is reading.
    """
    version = resolve_instance_version(env)
    commit_sha = resolve_instance_commit_sha(env)

    # Where the answer came from, so a reader knows whether it CAN have drifted. "image" is
    # unfalsifiable; "env" is an operator's label and is exactly what was wrong before.
    if env.get("TAILOR_BUILD_VERSION"):
        source = "image"
    elif version != "unset":
        source = "env"
    else:
        source = "unset"

    report: dict[str, Any] = {
        "version": version,
        "commit_sha": commit_sha,
        "version_source": source,
    }

    # Present ONLY on a real disagreement, so its presence is the signal and nobody has to
    # compare two fields to notice. Both values are named: the reader needs to know which box
    # they are on AND what they were being told before.
    drift: dict[str, str] = {}
    baked_version = env.get("TAILOR_BUILD_VERSION")
    label_version = env.get("PUBLIC_TAILOR_VERSION")
    if baked_version and label_version and baked_version != label_version:
        drift["version"] = f"image {baked_version}, .env label {label_version}"
    baked_sha = env.get("TAILOR_BUILD_SHA")
    label_sha = env.get("INSTANCE_REPO_SHA")
    if baked_sha and label_sha and baked_sha != label_sha:
        drift["commit_sha"] = f"image {baked_sha}, .env label {label_sha}"
    if drift:
        report["label_drift"] = drift

    return report


# Calling get_settings() at module load (not inside a request handler) is the
# AC-04.04 fail-fast contract: if DATABASE_URL / JWT_SECRET / ADMIN_EMAIL /
# ADMIN_PASSWORD_HASH are missing, the process refuses to start instead of
# accepting traffic and 500ing on the first request.
get_settings()


@asynccontextmanager
async def _lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Startup: seed the bootstrap user, then module seed pillars. Shutdown: close the bcrypt pool.

    Runs before the app accepts its first request — a fresh instance is
    guaranteed one working login the moment health checks go green, without a
    separate manual seed command (ADR-0026).

    `ensure_seed_pillars` runs right after the user seed (ADR-0039 §1): it inserts each
    installed module's declared pillar (e.g. Blog's `/blog`) if absent. It is a no-op on
    an instance where no module registered a pillar — the generated module-registration
    block below is what imports a module and triggers its registration, so a no-module
    instance's registry is empty and no `/blog` is seeded (byte-clean). Unconditional in
    the template on purpose: it is generic core behaviour (read the registry), so this
    lifespan is byte-identical across module and no-module instances — they differ only in
    the generated block.

    `ensure_seed_media` runs last (ALBUM-07) and is a no-op in every CLIENT instance: it
    seeds album cover images only when `SEED_MEDIA_DIR` actually holds some, and the
    scaffold fills that directory ONLY for a `--seed-media` reference build. It never
    raises — a cosmetic seed must not be able to stop an instance from starting.
    """
    async with async_session_factory() as session:
        settings = get_settings()
        await ensure_bootstrap_user(session, settings)
        await ensure_seed_pillars(session)
        await ensure_seed_media(session, settings)
        # MEDIA-DIM — after the seed (so seeded rows are already present and arrive with
        # their dimensions written) and before the alteration rows. This is how an
        # ALREADY-DEPLOYED instance gets width/height for media uploaded before the
        # columns existed: on its next deploy, with no operator step. Selects only rows
        # where width IS NULL, so it is a no-op on every boot after the first (~20 ms for
        # a real 122-image library, header-only, once). Follows the same rule as the seed
        # above it and never raises — provenance must not stop an instance from starting.
        await backfill_media_dimensions(session, settings)
        # ALT-01 — the build configuration becomes `scope='build'` alteration rows, so it
        # travels in the export and appears in the ledger. LAST, and insert-if-absent: on a
        # rebuilt instance the rows arrive from the IMPORT carrying the source's authored_at,
        # and this must find them present and leave them alone. Overwriting here would reset
        # authored_at on every reboot and destroy the evidence a rebuild is verified against.
        await ensure_build_alterations(session)
        # ALT-02 — the authored site layer becomes the single `scope='site'` row, on the same
        # terms and for the same reasons. A no-op on the overwhelming majority of instances,
        # which carry no site layer and therefore no record file.
        await ensure_site_alteration(session)
        # BACKLOG-0050 — LAST, after both seeds, and idempotent. The import stamps what it
        # applied at the moment it applies it; this is the second safety net, for the instance
        # that was imported into while down or restored from a database dump. Without it such a
        # tree would report a permanent false failure at `verify` with nothing to act on.
        await stamp_applied_alterations(session)
        # It flushes rather than commits — the caller owns the transaction (see its docstring),
        # and here that is this lifespan.
        await session.commit()
    # BACKLOG-0594 — every hero's renditions and preview, in the background: a deploy or a rebuild
    # brings new rungs to heroes that predate them. Not awaited, so a box with many heroes still
    # answers health at once; until a hero's warm lands, its page renders as it always has.
    start_boot_warm(async_session_factory)
    yield
    # Shutdown: queued KDFs are cancelled, a running one finishes on its own (BACKLOG-0529).
    shutdown_bcrypt_pool()


# BACKLOG-0242 — before the app exists, so no record this process ever creates can carry a
# configured secret (the environment's, and the ESP credentials the keystore registers).
install_log_scrub()
register_page_children_feed()  # BACKLOG-0513: the core Pages → Child pages feed

app = FastAPI(
    title="Tailor instance — {{NAME}}",
    version=APP_VERSION,
    lifespan=_lifespan,
)

# Single error envelope — every AppError raise from any router collapses to
# `{"error": {"code", "message"}}` via this handler. Registered before routers
# so even import-time route validation errors that bubble through (rare) get
# the canonical shape.
app.add_exception_handler(AppError, app_error_handler)

# Framework-generated 404 (unmatched route) and 405 (wrong method) are the one
# error path the app doesn't raise itself; Starlette's default answers them with
# `{"detail": ...}`, escaping the envelope above. Map them onto it so the
# frontend has exactly one error parser and no framework is disclosed (L-4).
app.add_exception_handler(StarletteHTTPException, http_exception_handler)

# SEC-03 — the request guard: a per-request correlation id on every request and the
# default general rate limit (H-1) on every EXTERNAL one. Added here so it wraps the
# whole router stack (it must see every request, including 404s, to bound them).
app.add_middleware(RequestGuardMiddleware)

# Routers — keep the entrypoint thin. Each router lives in routers/<name>.py
# and owns its own URL prefix so collisions are visible at registration time.
app.include_router(analytics_router.router)
app.include_router(auth_router.router)
app.include_router(pages_router.router)
app.include_router(redirects_router.router)
app.include_router(media_router.router)
app.include_router(media_named_router.router)  # BACKLOG-0511
app.include_router(documents_router.router)
app.include_router(tags_router.router)
app.include_router(search_router.router)
# BACKLOG-0447 AC-4 — the published pages' films, for the video sitemap. Public, read-only.
app.include_router(videos_router.router)
app.include_router(integrations_router.router)
app.include_router(site_settings_router.router)
app.include_router(users_router.router)
app.include_router(portability_router.router)
# ALT-04 — the ledger, and the instrument that proves a rebuild carried it. Read-only:
# alterations are written by what applies them, never by this surface (ALT-00 D5).
app.include_router(alterations_router.router)

# --- BEGIN generated module registration (scaffold-owned; do not hand-edit) ---
from modules.blog.backend.router import router as _blog_module_router  # noqa: E402
from modules.ecom.backend.router import router as _ecom_module_router  # noqa: E402
from modules.email.backend.router import router as _email_module_router  # noqa: E402
from modules.providers.backend.router import router as _providers_module_router  # noqa: E402

app.include_router(_blog_module_router)
app.include_router(_ecom_module_router)
app.include_router(_email_module_router)
app.include_router(_providers_module_router)
# --- END generated module registration ---


@app.get("/api/health")
async def health() -> dict[str, Any]:
    """Liveness + version probe.

    Intentionally does not touch the database — health must remain green during
    DB maintenance windows so the container itself is still considered alive.
    Database readiness gets its own endpoint when S2 lands.

    `version` is the Tailor RELEASE and `commit_sha` the instance-repo commit. Both are read
    from the IMAGE's own build stamp where it exists, falling back to the scaffold's env vars
    for an instance built before BACKLOG-0121. Either is `unset` when genuinely absent — never
    a default that reads like an answer (BACKLOG-0087). `version_source` says which, and
    `label_drift` appears only when the image and the operator's label disagree — see
    `version_report`, which carries the reason this is not merely two strings.

    Module-contributed fields (BACKLOG-0167 — `payment_env` from the ecom module) are merged
    last through `core.health`. Nothing is registered in a no-module instance, so this body
    is byte-identical there; a module contributes at its own import (the generated block
    above), never by editing this handler.
    """
    return {"status": "ok", **version_report(os.environ), **contributed_health_fields()}
