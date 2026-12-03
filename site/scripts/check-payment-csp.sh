#!/usr/bin/env bash
# check-payment-csp.sh — fail when this instance's payment CSP and its payment gateway disagree
# (BACKLOG-0019). Read-only: it changes nothing, anywhere.
#
# Why this exists. `set-authnet-env.sh` (BACKLOG-0183) makes the SWITCH one input: it writes
# `AUTHNET_ENV` and the four `CSP_MODULE_*` lines together and gates the result. After that
# they are five ordinary `.env` lines a person can edit one at a time, and Orly's finding on
# PR #119 still holds for everything that happens after the switch: "explicit act" is not a
# control — it is a hope about operator behaviour. The two ways they drift fail differently:
#
#   - header production, gateway sandbox  → the browser blocks a host the backend is calling.
#     The card form never loads. Loud — it looks like a payment outage (rockstarblends,
#     2026-09-21, before 0183 existed).
#   - header trusts sandbox hosts, gateway production → everything works. The site takes real
#     money while its CSP still trusts hosts that exist to serve test traffic. SILENT — the
#     original BACKLOG-0002 defect, reachable again by a hand edit.
#
# So the check has to sit on the path to going live, not in a test suite: `check-images.sh`
# runs it before every deploy, and an operator can run it any time.
#
# What it compares. The expected lines are derived from `AUTHNET_ENV` and
# `scripts/csp-env.json` — the table the scaffold copied out of the module manifests, the same
# table `set-authnet-env.sh` writes from — so there is one statement of what an environment's
# origins are, and both scripts read it. (The ~10 lines of merge logic below repeat that
# script's resolver on purpose: that script is proven on a production box and this lane does
# not reopen it. `scaffold/tests/instance-scripts.test.js` asserts the two agree — this check
# passes immediately after every switch, in both directions.)
#
#   1. the file:   each of the four `CSP_MODULE_*` lines equals the table's value for
#                  `AUTHNET_ENV`, exactly once each. Exact, not "contains": an extra host is
#                  the silent direction.
#   2. the served: with `--url <origin>`, the live `/api/health` `payment_env` equals
#                  `AUTHNET_ENV`, and the served `content-security-policy` carries the
#                  environment's script host and NO host that only another environment uses.
#
# Usage, from the instance directory:
#   ./scripts/check-payment-csp.sh                               # the file
#   ./scripts/check-payment-csp.sh --url https://example.com     # the file + the running site
#
# Exit 0 when everything agrees (or the instance has no payment module — nothing to drift).
# Exit 1 on any disagreement, naming it. Nothing secret is read or printed: the four
# `AUTHNET_*` keys are never touched.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() { printf 'PAYMENT-CSP CHECK FAILED: %s\n' "$*" >&2; exit 1; }

URL=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) URL="${2:-}"; [[ -n "$URL" ]] || die "--url needs an origin, e.g. --url https://example.com"; shift 2 ;;
    *) die "unknown argument '$1' (usage: ./scripts/check-payment-csp.sh [--url <origin>])" ;;
  esac
done

if [[ ! -f scripts/csp-env.json ]]; then
  # Not a failure: an instance with no payment module has no gateway to disagree with.
  printf 'payment CSP: no scripts/csp-env.json — this instance has no payment module; nothing to check\n'
  exit 0
fi
[[ -f .env ]] || die "no .env in $PWD — run this from the instance directory"

# The one value everything else is judged against. Missing is a failure, not a default: a
# payment instance whose environment is unstated is exactly the ambiguity this check exists for.
ENV_LINES="$(grep -c '^AUTHNET_ENV=' .env || true)"
[[ "$ENV_LINES" == 1 ]] || die "AUTHNET_ENV must appear exactly once in .env (found $ENV_LINES)"
TARGET="$(sed -n 's/^AUTHNET_ENV=//p' .env)"

# Python reads JSON; bash does not. The program is a heredoc (no quoting clash) and reads
# .env itself so no value passes through the shell. It prints the script host on success —
# the served check below needs it — and every disagreement on failure.
read -r -d '' CHECKER <<'PY' || true
import json, sys

target = sys.argv[1]
table = json.load(open("scripts/csp-env.json"))
envfile = {}
counts = {}
for raw in open(".env", encoding="utf-8"):
    line = raw.rstrip("\n")
    if "=" not in line or line.lstrip().startswith("#"):
        continue
    k, v = line.split("=", 1)
    envfile[k] = v
    counts[k] = counts.get(k, 0) + 1

def merged(env):
    # Same merge as set-authnet-env.sh: every module declaring `env`, hosts in first-seen order.
    out, found = {}, False
    for envs in table["modules"].values():
        if env not in envs:
            continue
        found = True
        for directive, hosts in envs[env].items():
            out.setdefault(directive, [])
            for h in hosts:
                if h not in out[directive]:
                    out[directive].append(h)
    return out if found else None

want = merged(target)
if want is None:
    declared = sorted({e for envs in table["modules"].values() for e in envs})
    sys.exit("AUTHNET_ENV=%r is not an environment any module declares (declared: %s)" % (target, ", ".join(declared)))

problems = []
for directive, var in (("frame-src", "CSP_MODULE_FRAME_SRC"), ("form-action", "CSP_MODULE_FORM_ACTION"),
                       ("script-src", "CSP_MODULE_SCRIPT_SRC"), ("connect-src", "CSP_MODULE_CONNECT_SRC")):
    expected = " ".join(want.get(directive, []))
    n = counts.get(var, 0)
    if n != 1:
        problems.append("%s appears %d times in .env (expected once)" % (var, n))
        continue
    if envfile[var] != expected:
        problems.append("%s is %r but AUTHNET_ENV=%s means %r" % (var, envfile[var], target, expected))

# Hosts that belong ONLY to other environments — the served header must carry none of them.
mine = {h for hosts in want.values() for h in hosts}
foreign = set()
for envs in table["modules"].values():
    for env, directives in envs.items():
        if env != target:
            foreign |= {h for hosts in directives.values() for h in hosts}
foreign -= mine

if problems:
    sys.exit("\n".join(problems))
print((want.get("script-src") or [""])[0])
print(" ".join(sorted(foreign)))
PY

command -v python3 >/dev/null 2>&1 || die "python3 is required (the table is JSON)"
OUT="$(python3 -c "$CHECKER" "$TARGET" 2>&1)" || die "$OUT"
SCRIPT_HOST="$(printf '%s\n' "$OUT" | sed -n 1p)"
FOREIGN="$(printf '%s\n' "$OUT" | sed -n 2p)"
printf 'payment CSP: .env agrees — AUTHNET_ENV=%s and all four CSP_MODULE_* lines match the table\n' "$TARGET"

[[ -z "$URL" ]] && exit 0

# The served half. `grep -c … >/dev/null`, never `grep -q`, after a pipe: under pipefail an
# early-exiting reader turns a MATCH into a failure (SIGPIPE on the writer).
command -v curl >/dev/null 2>&1 || die "--url needs curl"
URL="${URL%/}"
# Which site does THIS .env describe? (BACKLOG-0256.) A local instance's .env carries LOCAL_WEB_PORT (deploy-box drops
# it on the box) and usually the SAME DOMAIN as production, so the domain cannot tell them apart — the port line can.
# Pointing a local .env at a deployed site compares the deployed backend against the LOCAL file: on 2026-09-25 the
# rsb-995 check, run from the workstation against https://rockstarblends.com, reported "the running backend disagrees
# with .env" — production was right; the file was the sandbox copy on the Mac. Refuse that pairing and say why,
# before any request, instead of reporting a disagreement that is really a mix-up of two instances.
LOCAL_PORT="$(sed -n 's/^LOCAL_WEB_PORT=//p' .env | head -1)"
URL_HOST="$(printf '%s' "$URL" | sed -E 's#^[a-zA-Z]+://##; s#[/?].*$##')"
if [[ "$URL_HOST" == \[* ]]; then URL_HOST="${URL_HOST#[}"; URL_HOST="${URL_HOST%%]*}"; else URL_HOST="${URL_HOST%:*}"; fi
if [[ -n "$LOCAL_PORT" ]]; then
  case "$URL_HOST" in
    localhost|127.0.0.1|::1) ;;
    *) die "this .env is a LOCAL instance (LOCAL_WEB_PORT=$LOCAL_PORT) but --url $URL is a deployed site — its payment_env and CSP come from ITS OWN .env, not this one. Run the check where that site's .env lives (on its box, in its instance directory), or check this instance with --url http://localhost:$LOCAL_PORT" ;;
  esac
fi
HEALTH="$(curl -fsS --max-time 10 "$URL/api/health")" || die "could not read $URL/api/health"
printf '%s' "$HEALTH" | grep -c "\"payment_env\": *\"$TARGET\"" >/dev/null \
  || die "$URL/api/health payment_env is not '$TARGET' — the running backend disagrees with .env (restart it, or run set-authnet-env.sh)"

# The header comes from the frontend server on every HTML route; /shop is where the card form is,
# but any page carries the same policy, so fall back to / if the site has no shop page.
HEADERS="$(curl -fsSI --max-time 10 "$URL/shop" 2>/dev/null || curl -fsSI --max-time 10 "$URL/")" \
  || die "could not read response headers from $URL"
CSP="$(printf '%s\n' "$HEADERS" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: *//p' | head -n1)"
[[ -n "$CSP" ]] || die "$URL serves no content-security-policy header"
printf '%s' "$CSP" | grep -o 'script-src[^;]*' | grep -cF "$SCRIPT_HOST" >/dev/null \
  || die "served script-src lacks $SCRIPT_HOST — the frontend is serving a different header than .env says"
for host in $FOREIGN; do
  if printf '%s' "$CSP" | grep -cF "$host" >/dev/null; then
    die "served CSP trusts $host, which only another environment uses — with AUTHNET_ENV=$TARGET that is the silent direction (BACKLOG-0002)"
  fi
done
printf 'payment CSP: %s agrees — payment_env=%s; served script-src carries %s; no other environment'"'"'s hosts\n' "$URL" "$TARGET" "$SCRIPT_HOST"
