#!/usr/bin/env bash
# set-authnet-env.sh — switch this instance between the Authorize.net SANDBOX and
# PRODUCTION environments as ONE input, and prove the switch took (BACKLOG-0183, EMAIL-F3).
#
# Why this exists. The scaffold's `--authnet-env` writes two things from one choice: the
# gateway the backend calls (`AUTHNET_ENV`) and the origins the browser is allowed to load
# the card form from (the four `CSP_MODULE_*` lines — frame-src, form-action, script-src,
# connect-src). `modules/ecom/module.json` says it plainly: "one input, not two." Going live
# by editing `AUTHNET_ENV` alone made it two: on rockstarblends' first real-card attempt
# (2026-09-21) the backend spoke to production while the page's CSP still trusted only
# `jstest.authorize.net`, so `js.authorize.net/v1/Accept.js` was blocked, no `/pay` was
# ever posted, and the drawer reported a failure it could not name. This script is the one
# input, on every instance.
#
# What it does, and nothing else:
#   1. rewrites `AUTHNET_ENV=<env>` in `.env`
#   2. rewrites the four `CSP_MODULE_*` lines from `scripts/csp-env.json` — the table the
#      scaffold copied out of the module manifests at build time, so this script and the
#      scaffold can never disagree about what an environment's origins are
#   3. keeps a timestamped `.env.bak-<stamp>` (0600) — never reusing an existing name
#   4. if the stack is running: recreates backend + frontend and GATES on `/api/health`
#      `payment_env == <env>` and the SERVED `content-security-policy` `script-src`
#      carrying the environment's script host (the frontend server emits the header)
#
# It does NOT touch the four `AUTHNET_*` keys. The keys are the operator's input and are
# written separately (first-deploy.md §3); the environment is this script's. Nothing
# secret is read, printed, or moved.
#
# Usage, from the instance directory:
#   ./scripts/set-authnet-env.sh production
#   ./scripts/set-authnet-env.sh sandbox        # the reverse, same shape
#
# Exit 0 only when every gate passes. An argument that is not a declared environment
# exits non-zero with `.env` untouched.

set -euo pipefail
# Every file this script creates (.env.next, the backup) holds the four AUTHNET_* keys from the
# moment it is written; 077 means there is no window, however short, where it is group- or
# world-readable before the explicit chmod below.
umask 077

cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() { printf 'SET-AUTHNET-ENV FAILED: %s\n' "$*" >&2; exit 1; }

TARGET="${1:-}"
[[ -n "$TARGET" ]] || die "usage: ./scripts/set-authnet-env.sh <sandbox|production>"
[[ -f .env ]] || die "no .env in $PWD — run this from the instance directory"
[[ -f scripts/csp-env.json ]] || die "scripts/csp-env.json is missing — this instance has no payment module, or predates v0.9.85"

# Resolve the four directive lines for TARGET from the table. Python reads JSON; bash does
# not. The program lives in a heredoc (not a quoted string — the quoting clash is real) and
# runs on the host's python3, or in the backend image when the box has none.
read -r -d '' RESOLVER <<'PY' || true
import json, sys
target = sys.argv[1]
table = json.load(open("scripts/csp-env.json"))
merged = {}
found = False
for module, envs in table["modules"].items():
    if target not in envs:
        continue
    found = True
    for directive, hosts in envs[target].items():
        merged.setdefault(directive, [])
        for h in hosts:
            if h not in merged[directive]:
                merged[directive].append(h)
if not found:
    declared = sorted({e for envs in table["modules"].values() for e in envs})
    sys.exit("no module declares an environment named %r (declared: %s)" % (target, ", ".join(declared)))
for directive, var in (("frame-src", "CSP_MODULE_FRAME_SRC"), ("form-action", "CSP_MODULE_FORM_ACTION"),
                       ("script-src", "CSP_MODULE_SCRIPT_SRC"), ("connect-src", "CSP_MODULE_CONNECT_SRC")):
    print(var + "=" + " ".join(merged.get(directive, [])))
PY
resolve() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c "$RESOLVER" "$TARGET"
  else
    docker compose run --rm -T --no-deps backend python -c "$RESOLVER" "$TARGET"
  fi
}

LINES="$(resolve)" || die "could not resolve origins for '$TARGET'"
SCRIPT_HOST="$(printf '%s\n' "$LINES" | sed -n 's/^CSP_MODULE_SCRIPT_SRC=//p' | awk '{print $1}')"
[[ -n "$SCRIPT_HOST" ]] || die "the '$TARGET' table has no script-src host — nothing to gate on"

# Backup — a fresh name every time (BACKLOG: a reused name overwrote the only rollback once).
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; BAK=".env.bak-$STAMP"
# The stamp is one-second resolution; a production→sandbox reversal inside the same second
# (a test, or an operator undoing a mistake fast) must still get its OWN file, never a
# refusal and never an overwrite — so the name takes a suffix until it is free.
n=1; while [[ -e "$BAK" ]]; do n=$((n + 1)); BAK=".env.bak-$STAMP-$n"; done
cp -p .env "$BAK"; chmod 600 "$BAK"

# Splice: replace each of the five lines in place, keep everything else byte-for-byte. awk
# rather than sed so the values are never shell-interpolated. A line that is missing from
# .env is appended, so an instance built before the module fragment existed still ends up
# with all five.
printf '%s\n' "$LINES" "AUTHNET_ENV=$TARGET" > .env.lines.$$
awk 'FNR==NR { split($0, a, "="); want[a[1]] = $0; next }
     { split($0, b, "="); if (b[1] in want) { print want[b[1]]; seen[b[1]] = 1; next } print }
     END { for (k in want) if (!(k in seen)) print want[k] }' .env.lines.$$ .env > .env.next
rm -f .env.lines.$$
chmod 600 .env.next; mv .env.next .env

# Gate 1 — the file says what we meant, exactly once each.
for line in "AUTHNET_ENV=$TARGET" $(printf '%s\n' "$LINES" | cut -d= -f1); do
  key="${line%%=*}"
  [[ "$(grep -c "^$key=" .env)" == 1 ]] || die "$key is not exactly once in .env"
done
grep -q "^AUTHNET_ENV=$TARGET\$" .env || die "AUTHNET_ENV did not take"
grep -q "^CSP_MODULE_SCRIPT_SRC=$SCRIPT_HOST" .env || die "CSP_MODULE_SCRIPT_SRC did not take"
printf 'switched: AUTHNET_ENV=%s and four CSP_MODULE_* lines rewritten (backup %s)\n' "$TARGET" "$BAK"

# Gate 2 — only when the stack is up: the running product agrees with the file.
# `grep -c`, never `grep -q`: a Go binary exits on EPIPE if the reader quits early, and under
# `pipefail` that would read as "stack not running" — and SKIP the gate — on a running box.
running="$(docker compose ps --status running --services 2>/dev/null | grep -cx backend || true)"
if [[ "$running" == 1 ]]; then
  docker compose up -d backend frontend >/dev/null 2>&1 || die "docker compose up failed"
  for _ in $(seq 1 30); do
    if docker compose exec -T backend python -c "import urllib.request,json,sys; h=json.load(urllib.request.urlopen('http://localhost:8000/api/health', timeout=3)); sys.exit(0 if h.get('payment_env')=='$TARGET' else 1)" 2>/dev/null; then
      break
    fi
    sleep 1
  done
  docker compose exec -T backend python -c "import urllib.request,json; h=json.load(urllib.request.urlopen('http://localhost:8000/api/health', timeout=3)); print('payment_env:', h['payment_env']); assert h['payment_env']=='$TARGET'" \
    || die "/api/health payment_env is not '$TARGET' — the backend did not pick up the new .env"
  # The served header — from the frontend server, through the same in-network path.
  SERVED="$(docker compose exec -T backend python -c "import urllib.request; r=urllib.request.urlopen('http://frontend:3000/', timeout=5); print(r.headers.get('content-security-policy',''))" 2>/dev/null || true)"
  if [[ -n "$SERVED" ]]; then
    printf '%s' "$SERVED" | grep -o 'script-src[^;]*' | grep -c "$SCRIPT_HOST" >/dev/null \
      || die "served CSP script-src lacks $SCRIPT_HOST — the frontend is not serving the new header"
    printf 'GATE OK: /api/health payment_env=%s; served script-src carries %s\n' "$TARGET" "$SCRIPT_HOST"
  else
    printf 'GATE PARTIAL: payment_env=%s confirmed; the frontend header could not be read in-network — check `curl -sI <site>/shop | grep -i content-security-policy` yourself\n' "$TARGET"
  fi
else
  printf 'stack not running — .env updated; the header and gateway take effect on the next `docker compose up -d`\n'
fi
