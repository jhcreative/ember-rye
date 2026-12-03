#!/usr/bin/env bash
# set-esp.sh — put this instance's ESP credential and BOTH destination lists in place, and
# PROVE the result, in one gated command (EMAIL-F3).
#
# Why this exists. The email module's API key lives in the keystore (encrypted, EMAIL-F2f),
# and the keystore does not travel in an export — by design (ADR-0068): a bundle that carried
# a client's ESP key would be a credential leak with a `.json` extension. So every rebuild
# (`importer --replace`) lands with `/api/modules/email/config` at `configured:false`, the
# two list refs restored from the export, and no key behind them. Before this script the
# fix was a per-client Python file (rockstar-blends `reapply-kit.py`) that an operator had
# to remember — the fourth hand rebuild was the one that got scripted. This is that script,
# scaffold-owned, on every instance, with a gate.
#
# What it does, and nothing else, through the SAME authenticated API the Site tab uses:
#   1. logs in as the workbench admin (the credential file set-admin-password.sh wrote)
#   2. PUT /api/modules/email/credential   — the key, primary slot
#   3. PUT /api/modules/email/config       — provider + signup list + checkout list
#   4. GET /api/modules/email/config       — and GATES: configured:true, both refs echo back
#
# Nothing secret is printed. The key travels from the file into the process environment
# and out over the API, never through argv (world-readable in `ps`, kept in history) and
# never to stdout. The one line this script prints is the config read minus `key_slots`.
#
# Usage, from the instance directory on the box (the backend must be running):
#   CRED=~/jhc/secrets/<site>/prod-<slug>-admin.env ESP=~/jhc/secrets/<site>/kit.env \
#     ./scripts/set-esp.sh
#
# From a workstation against a LOCAL instance (Path P rebuild, or a test):
#   BASE=http://localhost:8621 CRED=… ESP=… ./scripts/set-esp.sh
#
# From a workstation against a LIVE box — the deploy's way (BACKLOG-0339). The credential files
# stay on the workstation and the request never touches the public edge: an SSH tunnel to the
# backend container (scripts/origin-tunnel.sh), closed on exit, success or failure.
#   ORIGIN_TUNNEL=deploy@<box>:/srv/<slug> CRED=… ESP=… ./scripts/set-esp.sh
# Never BASE=https://<the site>: behind Cloudflare's proxy the login answers 403 "error code:
# 1010" (Browser Integrity Check refuses Python-urllib), and through the proxy the admin password
# and the key would be plaintext at Cloudflare's edge besides.
#
# Files (KEY=VALUE, no CRLF):
#   CRED  — ADMIN_EMAIL= / ADMIN_PASSWORD=, or set-admin-password.sh's own "email …" /
#           "password …" output lines. Either shape.
#   ESP   — EMAIL_<PROVIDER>_API_KEY=            the key
#           EMAIL_<PROVIDER>_FORM_ID=            the signup list (Kit: form id)
#           EMAIL_<PROVIDER>_CHECKOUT_FORM_ID=   the checkout list — OPTIONAL. Absent means
#                                                "same as the signup form" and the gate
#                                                expects null back.
#   PROVIDER — default `kit`. Names both the API provider key and the ESP file's prefix.
#
# Exit 0 only when the gate passes. Any HTTP refusal, a `configured:false`, or a ref that
# does not echo back is a non-zero exit with the reason on stderr.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() { printf 'SET-ESP FAILED: %s\n' "$*" >&2; exit 1; }

PROVIDER="${PROVIDER:-kit}"
[[ -n "${CRED:-}" ]] || die "CRED=<admin credential file> is required"
[[ -n "${ESP:-}" ]] || die "ESP=<esp KEY=VALUE file> is required"
CRED="${CRED/#\~/$HOME}"; ESP="${ESP/#\~/$HOME}"
[[ -f "$CRED" ]] || die "no such file: $CRED"
[[ -f "$ESP" ]] || die "no such file: $ESP"
for f in "$CRED" "$ESP"; do
  [[ "$(tr -cd '\r' < "$f" | wc -c | tr -d ' ')" == 0 ]] || die "$f has CRLF line endings — fix it first"
done

# Read a KEY=VALUE (or "key value") line without sourcing the file. Strips one layer of quotes.
file_get() {
  sed -n -E "s/^[[:space:]]*$2[[:space:]=]+//p" "$1" | tail -n1 | sed -E "s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/" | tr -d '[:space:]'
}

P_UPPER="$(printf '%s' "$PROVIDER" | tr '[:lower:]' '[:upper:]')"
ADMIN_EMAIL="$(file_get "$CRED" '(ADMIN_EMAIL|email)')"
ADMIN_PASSWORD="$(file_get "$CRED" '(ADMIN_PASSWORD|password)')"
ESP_KEY="$(file_get "$ESP" "EMAIL_${P_UPPER}_API_KEY")"
SIGNUP_REF="$(file_get "$ESP" "EMAIL_${P_UPPER}_FORM_ID")"
[[ -n "$SIGNUP_REF" ]] || SIGNUP_REF="$(file_get "$ESP" "EMAIL_${P_UPPER}_TEST_FORM_ID")"
CHECKOUT_REF="$(file_get "$ESP" "EMAIL_${P_UPPER}_CHECKOUT_FORM_ID")"
[[ -n "$ADMIN_EMAIL" && -n "$ADMIN_PASSWORD" ]] || die "$CRED has no admin email/password lines"
[[ -n "$ESP_KEY" ]] || die "$ESP has no EMAIL_${P_UPPER}_API_KEY"
[[ -n "$SIGNUP_REF" ]] || die "$ESP has no EMAIL_${P_UPPER}_FORM_ID"

if [[ -n "${ORIGIN_TUNNEL:-}" ]]; then
  [[ -z "${BASE:-}" ]] || die "set BASE= or ORIGIN_TUNNEL=, not both"
  # shellcheck source=origin-tunnel.sh
  source scripts/origin-tunnel.sh
  origin_tunnel_open "$ORIGIN_TUNNEL" || die "could not open the origin tunnel ($ORIGIN_TUNNEL)"
  BASE="$ORIGIN_TUNNEL_BASE"
fi

# The whole exchange, in Python, fed by ENVIRONMENT — the same program runs on the host
# (BASE set: a local instance or a test stub) or inside the backend container (the box,
# where the API is reachable at localhost:8000 before any DNS or TLS exists). `python -`
# with a heredoc keeps the source in this file and the secrets out of argv.
read -r -d '' PROGRAM <<'PY' || true
import json, os, sys, urllib.parse, urllib.request, urllib.error

base = os.environ["SET_ESP_BASE"].rstrip("/")
provider = os.environ["SET_ESP_PROVIDER"]
signup = os.environ["SET_ESP_SIGNUP_REF"]
checkout = os.environ.get("SET_ESP_CHECKOUT_REF") or ""
cookie = None
# A loopback base (a local instance, or the origin tunnel) is never sent through an HTTP(S)_PROXY from the environment:
# the body carries the admin password and the ESP key (cold review 2026-10-04).
_host = urllib.parse.urlsplit(base).hostname or ""
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if _host in ("127.0.0.1", "localhost", "::1") \
    else urllib.request.build_opener()

def call(method, path, body=None):
    global cookie
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if cookie:
        headers["Cookie"] = cookie
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        res = _opener.open(req, timeout=20)
    except urllib.error.HTTPError as e:
        # The server's detail is safe to show (it never echoes a key); the request body is not.
        detail = e.read().decode()[:300]
        if e.code == 403 and "1010" in detail:
            detail += " (Cloudflare's Browser Integrity Check: use ORIGIN_TUNNEL=deploy@<box>:/srv/<slug>, never the public URL)"
        sys.exit(f"SET-ESP FAILED: HTTP {e.code} on {method} {path}: {detail}")
    except urllib.error.URLError as e:
        sys.exit(f"SET-ESP FAILED: cannot reach {base}: {e.reason}")
    raw = res.read()
    return (json.loads(raw) if raw else None), res

_, res = call("POST", "/api/auth/login", {"email": os.environ["SET_ESP_ADMIN_EMAIL"],
                                          "password": os.environ["SET_ESP_ADMIN_PASSWORD"]})
set_cookie = res.headers.get("Set-Cookie")
if not set_cookie:
    sys.exit("SET-ESP FAILED: login returned no session cookie")
cookie = set_cookie.split(";", 1)[0]

call("PUT", "/api/modules/email/credential",
     {"provider": provider, "slot": "primary", "key": os.environ["SET_ESP_KEY"]})
# Both refs in ONE write with the provider: a provider change clears stored refs, and refs
# sent alongside it are kept (write_config's derive step) — so this is correct whether the
# row is empty, restored from an export, or pointing at another provider.
call("PUT", "/api/modules/email/config",
     {"provider": provider, "default_list_ref": signup, "checkout_list_ref": checkout})

cfg, _ = call("GET", "/api/modules/email/config")
shown = {k: cfg.get(k) for k in ("provider", "configured", "key_id", "default_list_ref", "checkout_list_ref")}
print("email config:", json.dumps(shown))
problems = []
if cfg.get("provider") != provider: problems.append(f"provider is {cfg.get('provider')!r}, expected {provider!r}")
if cfg.get("configured") is not True: problems.append("configured is not true — the key did not take")
if cfg.get("default_list_ref") != signup: problems.append("default_list_ref did not echo back")
if (cfg.get("checkout_list_ref") or "") != checkout: problems.append("checkout_list_ref did not echo back")
if problems:
    sys.exit("SET-ESP FAILED: " + "; ".join(problems))
print("VERIFY: ok — provider, key and both lists are in place")
PY

export SET_ESP_PROVIDER="$PROVIDER" SET_ESP_SIGNUP_REF="$SIGNUP_REF" SET_ESP_CHECKOUT_REF="$CHECKOUT_REF" \
       SET_ESP_ADMIN_EMAIL="$ADMIN_EMAIL" SET_ESP_ADMIN_PASSWORD="$ADMIN_PASSWORD" SET_ESP_KEY="$ESP_KEY"

if [[ -n "${BASE:-}" ]]; then
  SET_ESP_BASE="$BASE" python3 - <<<"$PROGRAM"
else
  [[ -f .env ]] || die "no .env in $PWD — run this from the instance directory, or set BASE="
  # `grep -c` reads the whole stream; `grep -q` would close the pipe on the first match and
  # a Go binary that still has output pending exits on EPIPE — under `pipefail` that reads as
  # "not running" when it is. Gates count; they never quit early.
  running="$(docker compose ps --status running --services 2>/dev/null | grep -cx backend || true)"
  [[ "$running" == 1 ]] || die "the backend service is not running"
  SET_ESP_BASE="http://localhost:8000" docker compose exec -T \
    -e SET_ESP_BASE -e SET_ESP_PROVIDER -e SET_ESP_SIGNUP_REF -e SET_ESP_CHECKOUT_REF \
    -e SET_ESP_ADMIN_EMAIL -e SET_ESP_ADMIN_PASSWORD -e SET_ESP_KEY \
    backend python - <<<"$PROGRAM"
fi
