# Tailor instance backend — minimal image.
# Base: python:3.12-slim. Non-root user. uvicorn entrypoint. Health check via stdlib.

FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# THE BUILD STAMP (BACKLOG-0121). `/api/health` used to report `PUBLIC_TAILOR_VERSION` and
# `INSTANCE_REPO_SHA` straight from `.env` — strings an operator sets by hand, which a deploy
# that swapped the images did not have to touch. On 2026-09-05 johnhiemstra.com was running the
# jh-com-944 images and health answered "0.9.43", for three days, and the wrong conclusion that
# produced survived being corrected.
#
# Baked here instead, as ARG → ENV, so the value travels WITH the artifact and cannot drift from
# the code in it. An image is immutable; this is the one place a version claim can be made that
# is not a claim about what someone remembered to edit.
#
# Empty default on purpose: a local `docker compose build` that passes no build-args produces an
# image with no stamp, and health then falls back to the env vars and says `version_source:
# "env"` — honest about being a label. A default like "dev" would be a value that reads like an
# answer, which is the defect this exists to remove (BACKLOG-0087's rule).
ARG TAILOR_BUILD_VERSION=""
ARG TAILOR_BUILD_SHA=""
ENV TAILOR_BUILD_VERSION=${TAILOR_BUILD_VERSION} \
    TAILOR_BUILD_SHA=${TAILOR_BUILD_SHA}

# Non-root user is created up front so file ownership is correct from the copy.
RUN useradd --create-home --shell /usr/sbin/nologin app

WORKDIR /app

# THE LOCK FIRST (BACKLOG-0246). Dependencies install from `requirements.lock`, every package
# pinned and hash-checked (`--require-hashes`), before any source is copied. Two reasons:
#   1. The image installs the same bytes the gate tested. Before this, every pyproject entry
#      was `>=` and each build resolved whatever PyPI served that minute. On 2026-09-24 that
#      was SQLAlchemy 2.1.0, which the gate had never passed. A missing or tampered package now
#      fails the build rather than shipping.
#   2. The dependency layer is cached until the lock changes, so a source-only rebuild skips it.
# There is deliberately no `--no-deps`: if the lock ever lacked a transitive this platform needs,
# hash mode makes pip refuse loudly instead of silently skipping it.
COPY requirements.lock ./
RUN pip install --no-cache-dir --require-hashes -r requirements.lock

# Then the project itself, `--no-deps`: its dependencies are already installed from the lock
# above, and this step must not resolve anything. It is installed at all only for its
# metadata, because main.py reads its own version via importlib.metadata("tailor-backend").
# pyproject.toml's [tool.setuptools] names packages (core, routers, ...) and py-modules (main)
# that must exist on disk to build that metadata, hence after `COPY . .`.
#
# Build-context hygiene: `.dockerignore` (sibling file) excludes `tests/`,
# `__pycache__/`, `.env*`, `.git`, dev caches, and docs. That's the F-4
# closure from the S2-AUTH-min security review — tests must not reach the
# production image. Keep `.dockerignore` and this Dockerfile in sync.
COPY . .
RUN pip install --no-cache-dir --no-deps .

RUN chown -R app:app /app

# Media root, created in the IMAGE and owned by `app` (MEDIA_ROOT default,
# core/config.py). Both composes mount the `media-data` named volume here.
# Why it must exist in the image: Docker seeds an empty named volume from the
# image's contents at that path and INHERITS its ownership. Without this
# directory the volume is created root-owned and the non-root `app` process
# cannot write — `POST /api/media` fails with EACCES. That is exactly the
# divergence that made uploads work on macOS (permissive Docker Desktop bind
# mounts) and fail on Linux CI.
RUN mkdir -p /data/media && chown -R app:app /data

USER app

EXPOSE 8000

# Health check uses stdlib urllib so we don't pull curl into the image.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import sys, urllib.request; \
sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3).status == 200 else 1)"

# --proxy-headers --forwarded-allow-ips='*': trust X-Forwarded-For from
# whatever connects to this container. Safe ONLY because docker-compose
# never publishes this port to the host (`expose: ["8000"]`, not `ports:`,
# in both docker-compose.template.yml and its local override) — Caddy's
# reverse_proxy (Caddyfile.template) is the ONLY thing on the docker network
# that can ever reach backend:8000. Without this flag, FastAPI's
# `request.client.host` is Caddy's constant container IP for every real
# request, which silently turns every per-IP rate limiter
# (core/rate_limit.py) into one shared bucket for the entire site — closed
# as H-1, docs/security/reviews/ADR-0027-rbac-user-surface-review.md. If
# this port is EVER published to the host or reachable from anywhere other
# than Caddy, this trust assumption breaks and must be re-reviewed (Orly).
#
# --limit-concurrency 256: the LAST-RESORT backstop of ADR-0067, and the number
# is high on purpose. Uvicorn ran with no limit at all, so nothing bounded how
# many simultaneous connections a flood could hold open — the app-layer limiters
# in core/rate_limit.py refuse a request cheaply, but Python still has to wake up
# to refuse it, and each one held a slot with no ceiling.
#
# WHY NOT LOWER: over the limit, uvicorn answers 503 — INCLUDING on /api/health,
# which Caddy actively health-checks every 5s. A limit low enough to trip under
# ordinary load would therefore take the backend DOWN in Caddy's eyes and 503 the
# whole site, turning a survivable load spike into a full outage. That cascade is
# the reason this is sized as a ceiling that real traffic never reaches (one box,
# one site, ADR-0051) rather than as a tuning knob. Genuine per-IP shaping is the
# limiters' job; this only stops unbounded resource growth.
ENTRYPOINT ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips=*", "--limit-concurrency", "256"]
