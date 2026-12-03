#!/usr/bin/env bash
# check-images.sh — verify this instance's images exist in the registry BEFORE
# `docker compose up` tries to pull them, and optionally pin them by digest.
#
# Why this exists (ADR-0052, and Curation's lesson #4): a deploy where one image
# was never built fails inside `docker compose up` as a pull error several layers
# from the cause. On Curation that cost a blocked deploy — the frontend image had
# never been pushed to GHCR at all. A pre-flight that names the missing image
# turns a confusing failure into a one-line one.
#
# Usage, from the instance directory on the box:
#   ./scripts/check-images.sh            # verify both images resolve; print digests
#   ./scripts/check-images.sh --pin      # ...and write the digests into .env
#
# --pin is what makes a deploy reproducible. It rewrites BACKEND_IMAGE and
# FRONTEND_IMAGE in .env as fully-qualified digest references, so
# `docker compose config` shows a digest instead of a floating tag and the exact
# pair belongs to the restore artifact set (ADR-0053, Path R).
#
# Requires: docker, and a GHCR login that can READ this instance's packages
# (`docker login ghcr.io`). Read-only is sufficient and is what the box should have.

set -euo pipefail

PIN=0
[[ "${1:-}" == "--pin" ]] && PIN=1

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ ! -f docker-compose.yml ]]; then
  echo "error: no docker-compose.yml here — run this from the instance directory." >&2
  exit 1
fi

# Source the tag defaults straight out of the compose file rather than repeating
# them here. Two copies of an image name is how they drift.
#
# Comment lines are stripped FIRST: the compose file explains this very indirection
# in a comment that contains a literal `${BACKEND_IMAGE:-...}`, and without the
# filter that prose wins the `head -n1` and the script resolves the image to "...".
default_ref() {
  local var="$1"
  grep -v '^[[:space:]]*#' docker-compose.yml \
    | sed -n "s/.*\${${var}:-\([^}]*\)}.*/\1/p" \
    | head -n1
}

# An explicit value in .env wins over the compose default — that is the whole
# point of the indirection, and it is how a pinned deploy stays pinned.
env_ref() {
  local var="$1"
  [[ -f .env ]] || return 0
  sed -n "s/^${var}=//p" .env | tail -n1
}

# Plain variables, not an associative array: macOS ships bash 3.2, which has no
# `declare -A`, and an operator running this from a laptop is a normal thing to do.
fail=0
RESOLVED_BACKEND=""
RESOLVED_FRONTEND=""

for pair in "BACKEND_IMAGE:backend" "FRONTEND_IMAGE:frontend"; do
  var="${pair%%:*}"
  component="${pair##*:}"

  # A --pin run deliberately IGNORES any existing pin and re-resolves the ROLLING
  # tag from docker-compose.yml. Pinning means "freeze whatever :main is right now";
  # reading .env first would re-resolve the OLD digest to itself, rewrite it
  # unchanged, and report success — so a redeploy would look perfect and run exactly
  # the image it was already running. Found doing precisely that on the first
  # ember-rye redeploy, 2026-07-29.
  #
  # A verify run (no --pin) does the opposite, and should: it reports what WILL run,
  # which is the pinned value when there is one.
  if [[ "$PIN" -eq 1 ]]; then
    ref="$(default_ref "$var")"
  else
    ref="$(env_ref "$var")"
    [[ -z "$ref" ]] && ref="$(default_ref "$var")"
  fi

  if [[ -z "$ref" ]]; then
    echo "PRE-FLIGHT FAIL: cannot determine the ${component} image reference." >&2
    echo "  Neither .env (${var}=) nor docker-compose.yml's \${${var}:-...} default gave one." >&2
    fail=1
    continue
  fi

  # docker manifest inspect hits the registry without pulling layers — the cheap
  # way to answer "does this image actually exist".
  if ! digest="$(docker manifest inspect --verbose "$ref" 2>/dev/null \
      | sed -n 's/.*"digest": "\(sha256:[a-f0-9]*\)".*/\1/p' | head -n1)" \
      || [[ -z "$digest" ]]; then
    echo "PRE-FLIGHT FAIL: ${component} image not found in the registry:" >&2
    echo "    ${ref}" >&2
    echo "  Either the build workflow has not run for this commit, or this box is" >&2
    echo "  not logged in to the registry (docker login ghcr.io)." >&2
    echo "  Do NOT run 'docker compose up' — it will fail mid-pull instead." >&2
    fail=1
    continue
  fi

  # A ref is either tag-qualified (repo:main) or digest-qualified
  # (repo@sha256:abc…) — strip the digest FIRST, then a tag. `${ref%:*}` alone turns
  # "repo@sha256:abc" into "repo@sha256", and the rebuilt reference then reads
  # "repo@sha256@sha256:abc", which no registry will parse. It also survives a
  # host:port registry, since only the LAST colon segment is a tag.
  repo="${ref%%@*}"
  repo="${repo%:*}"
  if [[ "$component" == "backend" ]]; then
    RESOLVED_BACKEND="${repo}@${digest}"
  else
    RESOLVED_FRONTEND="${repo}@${digest}"
  fi
  echo "OK  ${component}: ${ref}"
  echo "        ${repo}@${digest}"
done

[[ "$fail" -ne 0 ]] && exit 1

# BACKLOG-0019 — the payment CSP and the gateway, checked at the same moment as the images:
# this script is the pre-flight every deploy already runs, which is the only place a drift
# check does any good ("it has to be on the path to going live, not in a test suite" — Orly).
# An instance with no payment module passes it with a one-line note. The served half
# (`--url`) needs the stack up, so it is the operator's post-deploy line, not this one.
if [[ -f scripts/check-payment-csp.sh ]]; then
  bash scripts/check-payment-csp.sh || exit 1
fi

if [[ "$PIN" -eq 1 ]]; then
  if [[ ! -f .env ]]; then
    echo "error: --pin needs a .env here (run fill-secrets.sh first)." >&2
    exit 1
  fi
  # Rewrite by filtering + appending rather than in-place sed: .env holds a bcrypt
  # hash full of $ and / characters, and an in-place substitution across the whole
  # file is exactly how those get mangled. Leading whitespace is never introduced —
  # the stack fails opaquely on it (Curation lesson, templates/env/.env.template).
  tmp="$(mktemp)"
  grep -vE '^(BACKEND_IMAGE|FRONTEND_IMAGE)=' .env > "$tmp"
  {
    echo ''
    echo '# Pinned by scripts/check-images.sh --pin (ADR-0052). These digests are'
    echo '# part of the restore artifact set — record them in the deploy record.'
    echo "BACKEND_IMAGE=${RESOLVED_BACKEND}"
    echo "FRONTEND_IMAGE=${RESOLVED_FRONTEND}"
  } >> "$tmp"
  cat "$tmp" > .env
  rm -f "$tmp"
  chmod 600 .env
  echo
  echo "Pinned both images by digest in .env. Verify with:"
  echo "    docker compose config | grep image:"
fi
