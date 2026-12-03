#!/usr/bin/env bash
# deploy-box.sh — put THIS instance on a box IN PLACE of the one serving there, with every box setting intact, and
# prove each step (BACKLOG-0320, ADR-0111). One script for every box: what differs per box is a file, not a fork.
#
#   scripts/deploy-box.sh --box-conf <client repo>/deploy/<box>/box.conf
#   scripts/deploy-box.sh --rollback --box-conf …    the deploy's own rollback, checked (BACKLOG-0391, below); a real run of
#                                                    either first proves its scripts are the release's (DOD-3 A-1)
#   DRY_RUN=1 scripts/deploy-box.sh --box-conf …     step 0 and 1, then the plan for 2–10 and what the dry run did NOT
#                                                    exercise (0390); nothing touched on the box. DRY_RUN is 1/true/yes or
#                                                    0/false/no (unset: a real run); any other value is refused (L-1)
#   scripts/deploy-box.sh --from <n> --box-conf …    resume at step n (the earlier steps already ran and were gated). A
#                                                    flag, never the environment: an inherited FROM is refused (L-1)
#
# The script that deploys an instance is the one that instance was built with: it ships in templates/scripts/ and is
# versioned with the tag, like render-caddyfile.py and access-log.sh. Run under OPS-5: John's go for a release lets
# the agent run it, and its --rollback (BACKLOG-0391) is allowed with it, as one pair; --rollback --after-write and
# --from <n> resumes stay John's.
#
# History. This is the first client's slug-swap script (every deploy of that site from 2026-09-21 to 2026-10-03) made
# generic, because a fork of it went stale within hours: the second site's copy was taken before the fix that makes the
# audit dump's execs read /dev/null, and failed the same way on that site's deploy the same day. One defect, two
# production deploys, two fixes (BACKLOG-0320). Every gate below was paid for by a deploy; the comments say when.
#
# box.conf — KEY=VALUE, one per line, `#` comments, never sourced. Relative paths resolve from box.conf's directory.
#   BOX=deploy@<host>        required · the box
#   OLD=<slug>               required · the slug serving there now ([a-z0-9-]+); NEW is this instance's SLUG
#   SHIP=production|instance required · what content ships:
#                              production — exported ON THE BOX from OLD in step 5, with OLD's Caddy stopped, so no
#                                public request can write between that export and the swap (orders keep arriving)
#                              instance — EXPORT ships; the swap is refused unless OLD's export, taken with its Caddy
#                                stopped, is compare_exports-identical to BUILD_SOURCE (content authored locally)
#   EXPORT=<dir>             required · production: the BUILD export (step 0 counts, PDP parity) · instance: what ships
#   BUILD_SOURCE=<dir>       SHIP=instance only · the production export this instance was built from
#   CARRY=<KEY …>            box .env keys copied from /srv/OLD/.env, box file → box file (default: the three host vars)
#   EDGE=<file>              the box's edge input (BACKLOG-0229) · default edge.conf beside box.conf
#   ROUTES=</path …>         every one must answer 200 on the served host after the swap
#   CREDENTIAL=new|none      new: step 6 sets a fresh admin password into SECRETS/prod-NEW-admin.env · none: the
#                            import carries production's hash (default none)
#   SECRETS=<dir>            the workstation's credential directory (CREDENTIAL=new, ESP_FILE, retire)
#   EMAIL_VERIFY_TO=<addr>   required when CARRY holds RESEND_API_KEY: step 7 proves the carried sender to it
#   ESP_FILE=<file>          the ESP KEY=VALUE file the owed set-esp.sh line names (unset: no ESP owed)
#   ECOM_ITEMLIST=<n>        ecom: /shop's ItemList numberOfItems
#   ECOM_PDPS=<slug …>       ecom: product pages compared with LOCAL (PDP parity)
#   FEATURE_TAGS=<slug …>    blog: the tags whose posts use the feature layout (BACKLOG-0403). Set on NEW right after
#                            the import, BEFORE the baseline and before NEW's Caddy starts, so the feature posts never
#                            serve the plain template and a failed gate still rolls back by itself; step 8 proves each
#                            flag is on and one of its posts renders `tlr-post--feature`. Needs Tailor 1.0.9 (0064)
#   LOCAL=<base url>         the local instance, for PDP parity (unset: skipped, and the gate says so)
#   SITE_CHECK=<command>     a site-owned check run from box.conf's directory with BASE=<site>; it must print
#                            `· bad: <n>` and n must be ≤ SITE_CHECK_MAX_BAD (default 0)
#   SITE_CHECK_MAX_BAD=<n>
#   TAILOR=<dir>             a Tailor WORKTREE checked out at this release's tag (tools/caddy-hops, tools/portability, and
#                            the tag every script is compared with) · default ~/jhc/tailor. Never the environment: an
#                            inherited TAILOR is refused, as FROM is (DOD-3 N-3)
#   SSH_IDENTITY=<file>      the key ssh offers the box (IdentitiesOnly) · unset: ssh's default keys and agent
#   SSH_KNOWN_HOSTS=<file>   the known_hosts the box's key is checked against · default ~/.ssh/known_hosts
#                            (every ssh/scp runs with -F /dev/null: no ~/.ssh/config, no ProxyCommand, no LocalCommand)
#   OLD_BOX=deploy@<ipv4>    a MOVE (BACKLOG-0443): OLD serves on OLD_BOX and NEW goes to BOX, another box. Both are
#                            user@<ipv4> and differ. What reads or stops OLD runs on OLD_BOX; the CARRY keys, the
#                            certificate store, the access-log history and the export travel OLD_BOX → BOX over ssh
#                            (box file → box file, never printed, never kept here). SHIP must be production and OLD ≥ 1.0.1
#                            (its export carries the audit trail). Before step 8 the origin is proved ON BOX (--resolve
#                            to 127.0.0.1), then the run waits for the public host to answer from NEW: the DNS flip is a
#                            person's. A rollback proves OLD at OLD_BOX's origin and prints the flip back. Step 10 retires
#                            nothing: OLD_BOX keeps OLD (stopped) as the rollback, and its retirement is owed.
#   DNS_WAIT=<seconds>       a move only · how long step 8 waits for the public host to answer from NEW · default 1800
#   IMAGES=registry|local    where the backend/frontend images come from (BACKLOG-0375) · default registry
#                              registry — the instance repo's GitHub image workflow must be a success for HEAD; the box
#                                pulls ghcr.io/<org>/<repo>-<c>@<digest>
#                              local — no GitHub Actions and no registry: step 0 builds both images HERE from `git archive`
#                                of HEAD for the box's own platform (same build args as the workflow), step 2 sends them
#                                with `docker save | ssh docker load` and checks the box holds the same image ID; the
#                                box runs tailor-local/<slug>-<c>:sha-<HEAD>. A rerun reuses a built tag. If origin is
#                                unreachable, the push of HEAD is printed as owed instead of refused.
#
# Module gates are not configured, they are READ: the ecom steps (gateway environment + CSP, visitor data, ItemList,
# PDP parity) run if and only if `ecom` is in tailor.json's modules (AC-4). A site without ecom never sees them.
#
# What "every box setting intact" means — the .env is assembled ON THE BOX from two files:
#   base  = this instance's .env (its own DATABASE_URL / POSTGRES_PASSWORD / JWT_SECRET / admin hash / SLUG /
#           PUBLIC_TAILOR_VERSION — the scaffold made them; LOCAL_* dropped)
#   carry = CARRY, copied from /srv/OLD/.env
#   plus  = APP_BASE_URL (carried, or ORIGIN — never empty: every reset email linked to "http:///reset-password"
#           until 2026-09-30), INSTANCE_REPO_SHA and the two image DIGESTS (never a moving tag).
# No secret value is ever read into this script, printed, or copied to the workstation: the keys move box-file →
# box-file. The one output that IS a secret — a new admin password — goes from the box straight into
# SECRETS/prod-NEW-admin.env (0600), normalised in place, never through a terminal.
#
# Steps — each prints GATE OK or exits:
#   0 preconditions (instance + repo + workflow, box reachable, old serving, new absent, export counts)
# A SITE BEHIND A SHARED EDGE (BACKLOG-0445, HOST-02, ADR-0051's 2026-10-20 amendment) needs no key: OLD's running Caddyfile
# carries behind-edge.py's marker, and that is the truth on the box. The render is rewritten by behind-edge.py and OLD's
# docker-compose.edge.yml and COMPOSE_FILE line go to NEW. The certificates are the edge's, so no store is read, carried
# or proved on a throwaway; the live probe on the box's 443 reaches the edge with each host's SNI. The route needs no
# rewrite: the edge's alias is the DOMAIN's, so it follows the stack that carries it, and `edge.sh check` plus a read of
# that stack's Caddy are the gate, after the swap and after a rollback. Refused: a move, and CLOUDFLARE_PROXY=yes.
#   1 stage: compose, Caddyfile RENDERED from the instance's own + the box's edge input (0229), .env.base
#   2 box: /srv/NEW deploy-owned; scp compose + Caddyfile + .env.base + scripts; assemble .env; config; validate; pull
#   3 ecom: set-authnet-env.sh <old box's AUTHNET_ENV> on the new dir (stack down → file only); gate the lines
#   4 export → box (SHIP=instance) · nothing (SHIP=production: step 5 exports on the box)
#   5 SWAP, in this order (DOD-3 N-1: no public request can reach NEW before its baseline exists):
#     a. OLD's Caddy stopped: no public request reaches OLD from here; any failure until e starts it again
#     b. OLD's certificate store carried into /srv/NEW/caddy-data and gated (0387), before NEW's Caddy ever starts
#     c. the throwaway: NEW's Caddy (no network) on a COPY of that store answers a verified handshake per host (0388)
#     d. the export (production) or the identity gate (instance) → the audit dump (0312) → the swap record `swapping`
#        (with the release tag's commit, N-7)
#     e. OLD down (no -v: it is the rollback). OLD's Caddy, stopped at a, is gone before NEW's binds the box's 443
#     f. NEW's postgres + migrate + backend ONLY (`up -d backend`: no Caddy, no frontend, so no public ingress) →
#        migrate Exited (0) → the backend healthy → the migrated schema's fingerprint (`swapped`)
#     g. importer --replace by `docker compose exec` (inside the box, never through Caddy) → the baseline (`imported`)
#        → the counts → the audit carry (0312) → the traffic cron + its first catch-up (0265)
#     h. only now NEW's frontend + Caddy (`up -d`) → the live TLS probe on the box's 127.0.0.1:443 (0388)
#     A failure in e–g is write-free by construction (NEW's Caddy never started: the write check answers none and the
#     script rolls back by itself, exit 3). From h on, the write check decides (0389).
#   6 CREDENTIAL=new: set-admin-password.sh → the secrets file (stdout to file, never a terminal); VERIFY: ok
#   7 RESEND carried: core.email_verify from the carried sender
#   8 public gates on the served host: routes, /workbench 302, noindex, health, (ecom) CSP + ItemList + PDP parity,
#     no dev host, the .env guard (0338), own-origin POST reaches actions (0402), the live hop table (0229), SITE_CHECK, the access log (0265), runtime log (0267)
#     → the completion marker /srv/NEW/.deploy-box-complete, at once (N-8: a rollback past it is John's)
#  10 retire (OPS-4): every stack but NEW (live) and OLD (rollback) leaves the box
#   9 what is owed: the ESP key (keystore, ADR-0068) — set-esp.sh by origin tunnel (0339), John's line
#
# Rollback at any point after 5: ssh <box> "cd /srv/<new> && docker compose down && cd /srv/<old> && docker compose up -d".
# A failure in steps 5–8 runs it ITSELF when no write has reached NEW since the swap (BACKLOG-0389, see on_exit).
# Exit: 0 deployed · 1 stopped (the output says where, and what a person decides) · 3 failed after the swap and rolled
# back by itself, OLD proved serving.
set -euo pipefail
# DOD-3 N-3 (Orly): which ssh, git and python3 run is this script's choice, not the caller's PATH (a shell profile
# decides that, and the allowed command string does not pin it). System dirs first, then Homebrew's and Docker's own
# links; each tool the script needs is resolved once, below, after the bench's one exception.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
for d in /opt/homebrew/bin /usr/local/bin; do [[ -d "$d" ]] && PATH="$PATH:$d"; done
export PATH
ARGV=("$@")

usage() { echo "usage: scripts/deploy-box.sh [--from <n> | --rollback [--after-write] [--after-complete]] --box-conf <deploy/<box>/box.conf>" >&2; exit 2; }
gate() { echo "GATE OK: $*"; }
fail() { echo "GATE FAIL: $*" >&2; exit 1; }
# DOD-3 L-1: what the run does is its arguments. FROM from the environment resumed silently when inherited (and an exact
# allow rule could be widened by an env prefix), and DRY_RUN=true was a REAL run. So FROM is refused there and is the flag
# --from; DRY_RUN is a known value or refused.
[[ -z "${FROM:-}" ]] || fail "FROM is not read from the environment (it was '$FROM'): resume with --from <n>"
# DOD-3 N-3: TAILOR holds the tag every script is compared with, so it is box.conf's (committed), never inherited. A dry
# run refuses it too: since N-2 a dry run is also gated by that tag.
[[ -z "${TAILOR:-}" ]] || fail "TAILOR is not read from the environment (it was '$TAILOR'): name it in box.conf (TAILOR=<a worktree at the release tag>)"
case "${DRY_RUN:-}" in
  ""|0|false|no) DRY=0 ;;
  1|true|yes) DRY=1 ;;
  *) fail "DRY_RUN must be 1 (a dry run) or 0 (got '$DRY_RUN')" ;;
esac
ROLLBACK=0; AFTER_WRITE=0; AFTER_COMPLETE=0; FROM=0
if [[ "${1:-}" == --rollback ]]; then
  ROLLBACK=1; shift
  [[ "${1:-}" == --after-write ]] && { AFTER_WRITE=1; shift; }
  [[ "${1:-}" == --after-complete ]] && { AFTER_COMPLETE=1; shift; }   # John's (DOD-3 A-2): no allow rule names it
elif [[ "${1:-}" == --from ]]; then
  [[ "${2:-}" =~ ^[0-9]+$ ]] || usage
  FROM="$2"; shift 2
fi
[[ $# -eq 2 && "$1" == --box-conf && -n "$2" ]] || usage
CONF="$2"; [[ -f "$CONF" ]] || fail "no box.conf at $CONF"
CONF_DIR="$(cd "$(dirname "$CONF")" && pwd)"

# --- box.conf: read, never sourced; an unknown key, a missing required key or a malformed value is refused by name.
KNOWN=" BOX OLD OLD_BOX DNS_WAIT SHIP EXPORT BUILD_SOURCE CARRY EDGE ROUTES CREDENTIAL SECRETS EMAIL_VERIFY_TO ESP_FILE ECOM_ITEMLIST ECOM_PDPS FEATURE_TAGS LOCAL SITE_CHECK SITE_CHECK_MAX_BAD TAILOR IMAGES SSH_IDENTITY SSH_KNOWN_HOSTS "
SEEN=" "
while IFS= read -r line || [[ -n "$line" ]]; do
  line="${line%$'\r'}"
  [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
  [[ "$line" =~ ^([A-Z_]+)=(.*)$ ]] || fail "box.conf: not KEY=VALUE: '$line'"
  k="${BASH_REMATCH[1]}"; v="${BASH_REMATCH[2]}"
  [[ "$KNOWN" == *" $k "* ]] || fail "box.conf: unknown key $k (known:$KNOWN)"
  [[ "$SEEN" != *" $k "* ]] || fail "box.conf: $k is set twice"
  SEEN="$SEEN$k "
  printf -v "CONF_$k" '%s' "$v"
done < "$CONF"
cget() { local n="CONF_$1"; printf '%s' "${!n:-}"; }
for k in BOX OLD SHIP EXPORT; do [[ -n "$(cget "$k")" ]] || fail "box.conf: $k is required"; done
cpath() {  # a box.conf path → absolute (~ and box.conf-relative)
  local p="$1"; p="${p/#\~/$HOME}"; [[ "$p" == /* ]] || p="$CONF_DIR/$p"; printf '%s' "$p"
}

# DOD-3 N-7 (b): after its release check a run re-executes its own verified copy (below); the copy is told the instance.
# DEPLOY_BOX_COPY is that re-exec's marker, never an input: anything but this script's own private copy is refused.
if [[ -n "${DEPLOY_BOX_COPY:-}" ]]; then
  [[ "$0" == "$DEPLOY_BOX_COPY/deploy-box.sh" && -d "$DEPLOY_BOX_COPY" && ! -L "$DEPLOY_BOX_COPY" && -O "$DEPLOY_BOX_COPY" \
     && "$(ls -ld "$DEPLOY_BOX_COPY" | cut -c1-10)" == drwx------ && -d "${DEPLOY_BOX_INSTANCE:-}" ]] \
    || fail "DEPLOY_BOX_COPY is this script's own re-exec into its verified copy, never an input (got '$DEPLOY_BOX_COPY')"
  I="$(cd "$DEPLOY_BOX_INSTANCE" && pwd)"; SCRIPTS="$DEPLOY_BOX_COPY"
  trap 'rm -rf "$SCRIPTS"' EXIT
else
  I="$(cd "$(dirname "$0")/.." && pwd)"; SCRIPTS="$I/scripts"
fi
NEW="$(sed -n 's/^SLUG=//p' "$I/.env" 2>/dev/null | tail -n1)"
OLD="$(cget OLD)"; BOX="$(cget BOX)"; SHIP="$(cget SHIP)"
# Slugs are interpolated into remote shell strings (paths, the crontab line): refuse anything but [a-z0-9-]
# before any of it is used (DOD-3 2026-10-02, Orly).
[[ "$NEW" =~ ^[a-z0-9-]+$ && "$OLD" =~ ^[a-z0-9-]+$ ]] || { echo "GATE FAIL: slugs must be [a-z0-9-]+ (got '$NEW', '$OLD')" >&2; exit 1; }
[[ "$NEW" != "$OLD" ]] || fail "box.conf: OLD is this instance's own slug ($NEW)"
[[ "$BOX" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ ]] || fail "box.conf: BOX must be user@host (got '$BOX')"
[[ "$SHIP" == production || "$SHIP" == instance ]] || fail "box.conf: SHIP must be production or instance (got '$SHIP')"
# BACKLOG-0443 — a MOVE: OLD on OLD_BOX, NEW onto BOX. Both are IPv4 literals: the origin gates address each box
# directly, and an address is what a person points the DNS at. The hosts reach remote command lines, so the charset is
# the defence, as for BOX.
OLD_BOX="$(cget OLD_BOX)"; MOVE=0; OLD_IP=""; NEW_IP=""
if [[ -n "$OLD_BOX" ]]; then
  MOVE=1
  V4='^[A-Za-z0-9._-]+@(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$'
  [[ "$OLD_BOX" =~ $V4 && "$BOX" =~ $V4 ]] || fail "box.conf: a move (OLD_BOX) needs BOX and OLD_BOX as user@<ipv4> (got '$BOX', '$OLD_BOX')"
  OLD_IP="${OLD_BOX#*@}"; NEW_IP="${BOX#*@}"
  [[ "$OLD_IP" != "$NEW_IP" ]] || fail "box.conf: OLD_BOX is BOX ($OLD_IP) — a deploy on one box leaves OLD_BOX unset"
  [[ "$SHIP" == production ]] || fail "box.conf: a move ships production (SHIP=production): orders keep arriving until OLD's Caddy stops"
fi
DNS_WAIT="$(cget DNS_WAIT)"
[[ -z "$DNS_WAIT" || "$MOVE" == 1 ]] || fail "box.conf: DNS_WAIT is for a move (OLD_BOX)"
DNS_WAIT="${DNS_WAIT:-1800}"; [[ "$DNS_WAIT" =~ ^[0-9]+$ && "$DNS_WAIT" -ge 60 ]] || fail "box.conf: DNS_WAIT must be a number of seconds ≥ 60"
# The bench (tools/script-tests) puts its stubs first with DEPLOY_BOX_BENCH_PATH, honoured ONLY for a BOX no real box
# can have: a documentation address (RFC 5737 TEST-NET-1/2/3) or a reserved name (.test, .invalid, .example; RFC 2606).
# On any other box.conf it is a refusal, never a PATH.
if [[ -n "${DEPLOY_BOX_BENCH_PATH:-}" ]]; then
  RESERVED='^(192\.0\.2|198\.51\.100|203\.0\.113)\.[0-9]{1,3}$|\.(test|invalid|example)$'
  [[ "${BOX#*@}" =~ $RESERVED ]] || fail "DEPLOY_BOX_BENCH_PATH is the bench's, for a reserved test box only: refused for $BOX"
  [[ -z "$OLD_BOX" || "${OLD_BOX#*@}" =~ $RESERVED ]] || fail "DEPLOY_BOX_BENCH_PATH is the bench's, for a reserved test box only: refused for $OLD_BOX"
  PATH="$DEPLOY_BOX_BENCH_PATH:$PATH"
fi
for t in git ssh scp python3 curl shasum; do
  p="$(command -v "$t" || true)"; [[ "$p" == /* && -x "$p" ]] || fail "N-3: no $t on the pinned PATH ($PATH)"; hash -p "$p" "$t"
done
# DOD-3 N-3: git runs only git. A `core.fsmonitor` or `core.hooksPath` in a repo's config would run a command inside an
# allowed run (and a filter would make a changed file hash as the tag's): both are switched off on every call, files are
# hashed with --no-filters, and a repo whose config declares a filter is refused where it is read (release_check).
G() { git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c "core.sshCommand=ssh -F /dev/null -o ProxyCommand=none -o PermitLocalCommand=no" "$@"; }
blob_of() { G -C "$1" hash-object --no-filters -- "$2"; }   # <repo> <file> → the blob of its bytes, as they are
filters_of() { G -C "$1" config --get-regexp '^filter\.' 2>/dev/null | cut -d' ' -f1 | tr '\n' ' ' || true; }
# ssh and scp read no config (-F /dev/null: no ~/.ssh/config, so no ProxyCommand, LocalCommand or Include), with the
# identity and known_hosts box.conf names (unset: ssh's default keys and ~/.ssh/known_hosts, as before).
SSH_IDENTITY=""; [[ -z "$(cget SSH_IDENTITY)" ]] || SSH_IDENTITY="$(cpath "$(cget SSH_IDENTITY)")"
SSH_KNOWN_HOSTS="$(cget SSH_KNOWN_HOSTS)"; SSH_KNOWN_HOSTS="$(cpath "${SSH_KNOWN_HOSTS:-~/.ssh/known_hosts}")"
[[ -z "$SSH_IDENTITY" || -f "$SSH_IDENTITY" ]] || fail "box.conf: SSH_IDENTITY $SSH_IDENTITY is not a file"
[[ -z "$(cget SSH_KNOWN_HOSTS)" || -f "$SSH_KNOWN_HOSTS" ]] || fail "box.conf: SSH_KNOWN_HOSTS $SSH_KNOWN_HOSTS is not a file"
SSH_OPTS=(-F /dev/null -o ProxyCommand=none -o PermitLocalCommand=no -o BatchMode=yes -o "UserKnownHostsFile=$SSH_KNOWN_HOSTS")
[[ -z "$SSH_IDENTITY" ]] || SSH_OPTS+=(-o "IdentityFile=$SSH_IDENTITY" -o IdentitiesOnly=yes)
EXPORT="$(cpath "$(cget EXPORT)")"
BUILD_SOURCE=""
if [[ "$SHIP" == instance ]]; then
  [[ -n "$(cget BUILD_SOURCE)" ]] || fail "box.conf: SHIP=instance needs BUILD_SOURCE (the production export this instance was built from)"
  BUILD_SOURCE="$(cpath "$(cget BUILD_SOURCE)")"
else
  [[ -z "$(cget BUILD_SOURCE)" ]] || fail "box.conf: BUILD_SOURCE is for SHIP=instance; SHIP=production exports on the box"
fi
read -r -a CARRY <<<"$(cget CARRY)"; [[ ${#CARRY[@]} -gt 0 ]] || CARRY=(DOMAIN ORIGIN PUBLIC_SITE_DOMAIN)
for k in "${CARRY[@]}"; do [[ "$k" =~ ^[A-Z][A-Z0-9_]*$ ]] || fail "box.conf: CARRY key '$k' is not an env key"; done
for k in DOMAIN ORIGIN PUBLIC_SITE_DOMAIN; do [[ " ${CARRY[*]} " == *" $k "* ]] || fail "box.conf: CARRY must hold $k (the box's host values)"; done
read -r -a ROUTES <<<"$(cget ROUTES)"; [[ ${#ROUTES[@]} -gt 0 ]] || ROUTES=(/)
for p in "${ROUTES[@]}"; do [[ "$p" =~ ^/[A-Za-z0-9._~/-]*$ ]] || fail "box.conf: ROUTES entry '$p' is not a path"; done
CREDENTIAL="$(cget CREDENTIAL)"; CREDENTIAL="${CREDENTIAL:-none}"
[[ "$CREDENTIAL" == new || "$CREDENTIAL" == none ]] || fail "box.conf: CREDENTIAL must be new or none (got '$CREDENTIAL')"
SECRETS=""; [[ -z "$(cget SECRETS)" ]] || SECRETS="$(cpath "$(cget SECRETS)")"
[[ "$CREDENTIAL" == none || -n "$SECRETS" ]] || fail "box.conf: CREDENTIAL=new needs SECRETS (where the new admin credential is written)"
EMAIL_VERIFY_TO="$(cget EMAIL_VERIFY_TO)"
EMAILV=no; [[ " ${CARRY[*]} " == *" RESEND_API_KEY "* ]] && EMAILV=yes
[[ "$EMAILV" == no || "$EMAIL_VERIFY_TO" =~ ^[^@[:space:]\']+@[^@[:space:]\']+$ ]] || fail "box.conf: CARRY holds RESEND_API_KEY, so EMAIL_VERIFY_TO=<address> is required (step 7 proves the sender)"
ESP_FILE=""; [[ -z "$(cget ESP_FILE)" ]] || ESP_FILE="$(cpath "$(cget ESP_FILE)")"
ECOM_ITEMLIST="$(cget ECOM_ITEMLIST)"; read -r -a ECOM_PDPS <<<"$(cget ECOM_PDPS)"
for s in ${ECOM_PDPS[@]+"${ECOM_PDPS[@]}"}; do [[ "$s" =~ ^[a-z0-9-]+$ ]] || fail "box.conf: ECOM_PDPS slug '$s' is not [a-z0-9-]+"; done
# Tailor 0403 — tag slugs reach a psql statement on the box, so the slug charset is the whole defence: [a-z0-9-]+ only.
read -r -a FEATURE_TAGS <<<"$(cget FEATURE_TAGS)"
for s in ${FEATURE_TAGS[@]+"${FEATURE_TAGS[@]}"}; do [[ "$s" =~ ^[a-z0-9-]+$ ]] || fail "box.conf: FEATURE_TAGS slug '$s' is not [a-z0-9-]+"; done
LOCAL="$(cget LOCAL)"
SITE_CHECK="$(cget SITE_CHECK)"; SITE_CHECK_MAX_BAD="$(cget SITE_CHECK_MAX_BAD)"; SITE_CHECK_MAX_BAD="${SITE_CHECK_MAX_BAD:-0}"
[[ "$SITE_CHECK_MAX_BAD" =~ ^[0-9]+$ ]] || fail "box.conf: SITE_CHECK_MAX_BAD must be a number"
EDGE="$(cpath "$(cget EDGE)")"; [[ -n "$(cget EDGE)" ]] || EDGE="$CONF_DIR/edge.conf"
IMAGES="$(cget IMAGES)"; IMAGES="${IMAGES:-registry}"
# Tailor 0391 (Orly) — an allow rule names a box.conf path; what it allows is what that file says (the box, the slugs).
# So a real run (deploy or --rollback) refuses a box.conf or edge input with uncommitted changes when it lives in a git
# repo: the file the command ran with is the one in history. A dry run notes it (editing before the go is normal).
# A file the repo ignores (or never added) shows nothing in `git status`, so tracking is asked first (DOD-3 L-2).
# N-3: compared as bytes with the committed blob (hash-object --no-filters), never through `git status` (whose fsmonitor
# and filters are commands from the repo's config).
for f in "$CONF" "$EDGE"; do
  [[ -n "${DEPLOY_BOX_COPY:-}" ]] || break   # checked once, by the verified copy (N-7 b), before anything reaches the box
  d="$(cd "$(dirname "$f")" 2>/dev/null && pwd)" || continue
  G -C "$d" rev-parse --is-inside-work-tree >/dev/null 2>&1 || continue
  [[ -z "$(filters_of "$d")" ]] || fail "$d's git config declares a filter ($(filters_of "$d")): git would run it on the file this run reads"
  [[ ! -L "$f" ]] || fail "$(basename "$f") is a symlink ($f): a deploy or a rollback runs from the committed file itself"
  if ! G -C "$d" ls-files --error-unmatch -- "$(basename "$f")" >/dev/null 2>&1; then
    [[ "$DRY" == 1 ]] && { echo "  NOTE: $f is not committed (untracked or ignored) — commit it before the real run"; continue; }
    fail "$(basename "$f") is not committed ($f is untracked or ignored in its repo) — commit it: a deploy or a rollback runs from the file in history"
  fi
  [[ "$(blob_of "$d" "$f")" != "$(G -C "$d" rev-parse -q --verify "HEAD:./$(basename "$f")" 2>/dev/null || true)" ]] || continue
  [[ "$DRY" == 1 ]] && { echo "  NOTE: $f has uncommitted changes — commit it before the real run"; continue; }
  fail "$(basename "$f") has uncommitted changes ($f) — commit it: a deploy or a rollback runs from the file in history"
done
[[ "$IMAGES" == registry || "$IMAGES" == local ]] || fail "box.conf: IMAGES must be registry or local (got '$IMAGES')"
TAILOR="$(cget TAILOR)"; TAILOR="$(cpath "${TAILOR:-$HOME/jhc/tailor}")"   # box.conf, else ~/jhc/tailor (never the environment, N-3)
VERSION="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['tailorVersion'])" "$I/tailor.json" 2>/dev/null || grep -E '^PUBLIC_TAILOR_VERSION=' "$I/.env" | cut -d= -f2)"
# It names the tag, and reaches remote command lines (the swap record): a version, nothing else.
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.]+)?$ ]] || fail "$I/tailor.json's tailorVersion is not a version: '$VERSION'"
# --- DOD-3 A-1 (Orly): an allow rule pins a command STRING; what that command does is the files it runs, and an agent
# can edit those. So before any run reaches the box, the scripts it runs are compared with the release this instance
# names, held OUTSIDE the instance: every file Tailor ships in templates/scripts/ must be the very git blob tagged
# v<tailorVersion> in TAILOR (an edit committed in the instance is still refused), and every file in the instance's
# scripts/ must be its committed blob (nothing uncommitted, nothing untracked). A deploy also runs TAILOR's
# tools/caddy-hops and tools/portability: those must be the tag's too, with nothing beside them the tag lacks.
#   N-2: a DRY RUN refuses the same way: it pipes tls-gate.py into `sudo -n python3 -` on the box, so it runs the
#        scripts as root too. (box.conf edits before the go stay a NOTE in a dry run: that is normal; a script edit is not.)
#   N-3/N-7 (a): bytes, never `git status` (its fsmonitor and filters are commands), hashed with --no-filters; a repo
#        whose config declares a filter is refused, and so is a symlink in scripts/ (hash-object follows it, and its
#        target can change after the check).
#   N-4: --rollback never reads the data files a release refreshes in the instance by design, so it does not compare
#        them (ROLLBACK_DATA below: data only, never a script). A deploy compares everything.
#   N-7 (c): the tag's commit is recorded on the box with the swap (`swapping`); --rollback refuses a tag that moved.
# This check lives in the file it guards, so it is a belt: the brace is 0391's deny rules (an agent cannot write here).
ROLLBACK_DATA=" cloudflare-ips.txt "   # HOST-03: cloudflare-ips.sh refreshes the range list in the instance; only step 1's render reads it
REL_SHA=""
release_check() {  # deploy | rollback
  local tag="v$VERSION" why="" f b dir h x skip=" " listed
  [[ "$1" == rollback ]] && skip="$ROLLBACK_DATA"
  if ! G -C "$I" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    why="$I is not a git repository: its scripts cannot be shown to be the release's"
  elif ! REL_SHA="$(G -C "$TAILOR" rev-parse -q --verify "refs/tags/$tag^{commit}" 2>/dev/null)"; then
    why="TAILOR=$TAILOR has no tag $tag to compare this instance's scripts with (a release instance names a tagged version; fetch the tags, or this instance is not a release)"
  elif x="$(filters_of "$I")$(filters_of "$TAILOR")"; [[ -n "$x" ]]; then
    why="a git config declares a filter ($x): git would run it on, and report it instead of, the files this check reads"
  elif x="$(find "$I/scripts" "$SCRIPTS" -mindepth 1 -maxdepth 1 -type l | tr '\n' ' ')"; [[ -n "$x" ]]; then
    why="scripts/ holds a symlink ($x): a script that runs must be the file itself"
  else
    for dir in "$I/scripts" ${DEPLOY_BOX_COPY:+"$SCRIPTS"}; do   # the instance's, and (re-exec) the copies that run
      for f in "$dir"/*; do
        b="${f##*/}"; [[ -f "$f" && "$skip" != *" $b "* ]] || continue
        [[ "$(blob_of "$I" "$f")" == "$(G -C "$I" rev-parse -q --verify "HEAD:scripts/$b" 2>/dev/null || true)" ]] || x="$x $b"
      done
      for b in $(G -C "$I" ls-tree HEAD -- scripts/ | awk '$2 == "blob" { sub(/^scripts\//, "", $4); print $4 }'); do
        [[ -e "$dir/$b" || "$skip" == *" $b "* ]] || x="$x $b(deleted)"
      done
    done
    [[ -z "$x" ]] || why="$I/scripts/ has uncommitted changes:$(tr ' ' '\n' <<<"$x" | sort -u | tr '\n' ' ')"
  fi
  if [[ -z "$why" ]]; then
    for dir in "$I/scripts" ${DEPLOY_BOX_COPY:+"$SCRIPTS"}; do
      for f in $(G -C "$TAILOR" ls-tree -r --name-only "$tag" -- templates/scripts/); do
        b="${f#templates/scripts/}"; [[ "$skip" != *" $b "* ]] || continue
        if [[ ! -f "$dir/$b" ]]; then [[ "$b" == deploy-box.sh || "$b" == tls-gate.py ]] && why="$why $b (missing)"; continue; fi
        [[ "$(blob_of "$I" "$dir/$b")" == "$(G -C "$TAILOR" rev-parse "$tag:$f")" ]] || [[ " $why " == *" $b "* ]] || why="$why $b"
      done
    done
    [[ -z "$why" ]] || why="$I/scripts differ from the release (templates/scripts/ at Tailor $tag):$why"
  fi
  if [[ -z "$why" && "$1" == deploy ]]; then
    # scripts/lib/behind-edge.py writes a production Caddyfile (trusted_proxies, the visitor's address): BACKLOG-0445.
    listed="$(G -C "$TAILOR" ls-tree -r --name-only "$tag" -- tools/caddy-hops tools/portability scripts/lib/behind-edge.py)"; x=""
    for f in $listed; do
      [[ -f "$TAILOR/$f" && ! -L "$TAILOR/$f" && "$(blob_of "$TAILOR" "$TAILOR/$f")" == "$(G -C "$TAILOR" rev-parse "$tag:$f")" ]] || x="$x $f"
    done
    for f in $(cd "$TAILOR" && find tools/caddy-hops tools/portability scripts/lib/behind-edge.py \( -type f -o -type l \) ! -path '*/__pycache__/*' 2>/dev/null); do
      grep -qxF "$f" <<<"$listed" || x="$x $f(not in $tag)"
    done
    # N-7 (b) for the rewriter too: the re-exec runs the COPY in its private dir, so the copy is what's compared (DOD-3, 2026-11-09).
    if [[ -n "${DEPLOY_BOX_COPY:-}" ]] && grep -qxF scripts/lib/behind-edge.py <<<"$listed"; then
      [[ -d "$SCRIPTS/lib" && ! -L "$SCRIPTS/lib" && -f "$SCRIPTS/lib/behind-edge.py" && ! -L "$SCRIPTS/lib/behind-edge.py" \
         && "$(blob_of "$TAILOR" "$SCRIPTS/lib/behind-edge.py")" == "$(G -C "$TAILOR" rev-parse "$tag:scripts/lib/behind-edge.py")" ]] \
        || x="$x lib/behind-edge.py(the verified copy)"
    fi
    [[ -z "$x" ]] || why="TAILOR's tools (tools/caddy-hops, tools/portability, scripts/lib/behind-edge.py, run by steps 1, 5 and 8) differ from $tag in $TAILOR:$x"
  fi
  [[ -n "$why" ]] || return 0
  fail "$why — every run (a dry run too: it runs tls-gate.py as root on the box) executes only the release's scripts (DOD-3 A-1, N-2)"
}
release_check "$([[ "$ROLLBACK" == 1 ]] && echo rollback || echo deploy)"
# DOD-3 N-7 (b): the check is time-of-check, and bash reads $0 as it runs (tls-gate.py and render-caddyfile.py are re-read
# at every use, minutes later). So the verified scripts/ is copied into a private 0700 dir, and this run re-executes its
# own copy, which checks itself and its siblings against the tag again: from here on only those copies run, here and
# (scp, step 2) on the box. The copy is removed when the run exits.
if [[ -z "${DEPLOY_BOX_COPY:-}" ]]; then
  SAFE="$(mktemp -d "${TMPDIR:-/tmp}/deploy-box.XXXXXX")" && chmod 700 "$SAFE" || fail "N-7: no private directory for the verified scripts"
  find "$I/scripts" -mindepth 1 -maxdepth 1 -type f -exec cp -p {} "$SAFE/" \; || { rm -rf "$SAFE"; fail "N-7: could not copy $I/scripts into $SAFE"; }
  if [[ -f "$TAILOR/scripts/lib/behind-edge.py" ]]; then mkdir "$SAFE/lib" && cp -p "$TAILOR/scripts/lib/behind-edge.py" "$SAFE/lib/" || { rm -rf "$SAFE"; fail "N-7: could not copy behind-edge.py into $SAFE"; }; fi
  exec env DEPLOY_BOX_COPY="$SAFE" DEPLOY_BOX_INSTANCE="$I" "$BASH" "$SAFE/deploy-box.sh" ${ARGV[@]+"${ARGV[@]}"}
fi

# Module gates: READ from the instance, never configured.
ECOM=no
python3 -c "import json,sys; sys.exit(0 if 'ecom' in json.load(open(sys.argv[1])).get('modules', []) else 1)" "$I/tailor.json" 2>/dev/null && ECOM=yes
BLOG=no
python3 -c "import json,sys; sys.exit(0 if 'blog' in json.load(open(sys.argv[1])).get('modules', []) else 1)" "$I/tailor.json" 2>/dev/null && BLOG=yes
if [[ "$ECOM" == yes ]]; then
  for k in AUTHNET_ENV AUTHNET_API_LOGIN_ID AUTHNET_TRANSACTION_KEY AUTHNET_SIGNATURE_KEY AUTHNET_PUBLIC_CLIENT_KEY; do
    [[ " ${CARRY[*]} " == *" $k "* ]] || fail "box.conf: the instance has ecom, so CARRY must hold $k (the gateway's box settings)"
  done
  [[ "$ECOM_ITEMLIST" =~ ^[0-9]+$ ]] || fail "box.conf: the instance has ecom, so ECOM_ITEMLIST=<n> is required (/shop's ItemList)"
else
  [[ -z "$ECOM_ITEMLIST" && ${#ECOM_PDPS[@]} -eq 0 ]] || fail "box.conf: ECOM_ITEMLIST / ECOM_PDPS set, but the instance has no ecom module"
fi

BOXNAME="${BOX#*@}"; STAGE="$I/deploy-$BOXNAME"; WORK="$(mktemp -d)"
# One EXIT trap holds the three things a failure must never skip (cold review 2026-10-04):
#   CADDY_STOPPED=1 — OLD's Caddy is stopped and OLD is not yet down: start it again, whatever killed the script
#                     (a GATE FAIL, set -e, SIGPIPE, Ctrl-C). Cleared only by a confirmed restart or by OLD's `down`.
#   SWAPPED=1       — OLD is down. A failure in steps 5–8 (the swap and its gates) asks the box whether a WRITE has
#                     reached NEW since the swap (WRITES_FP, BACKLOG-0389). None: the script rolls back by itself —
#                     NEW down, OLD up, the crontab re-pointed — and proves OLD serves (health = OLD's version, home
#                     200, TLS on the box's 443); exit 3. A write, or one it cannot rule out: it does NOT roll back
#                     (OPS-5: a rollback after a write is John's) — it exports NEW, prints both sides' state and the two
#                     choices, and exits 1. Ctrl-C, a failure resuming before the swap point and step 10 (retire: every
#                     public gate has passed) only print the choices.
#   always          — the staged .env.base (the instance's own secrets) and the work dir go.
CRED_WRITTEN=0; CREDF=""
EDGE_SITE=0; EDGE_MARK='behind-edge.py (HOST-02)'; EDGE_SH=/srv/_edge/edge.sh; EDGE_OVERRIDE=docker-compose.edge.yml
EDGE_COMPOSE_FILE="COMPOSE_FILE=docker-compose.yml:$EDGE_OVERRIDE"
FLIPPED=no; CADDY_STOPPED=0; SWAPPED=0; NEW_CADDY_HELD=0; NEW_CADDY_UP=0; STEP_NOW=0; CRED_LINE=""; OLD_VERSION=""; TLS_HOSTS=""; SITE=""; UA="tailor-deploy-box"
[[ "$FROM" -ge 6 ]] && SWAPPED=1   # resuming after the swap: OLD is down by design
on_exit() {
  local rc=$?
  trap - EXIT INT TERM
  [[ "$CADDY_STOPPED" == 1 ]] && restart_old
  [[ "$NEW_CADDY_HELD" == 1 ]] && new_caddy_release   # N-5: a rollback that did not take NEW down gives its Caddy back
  if [[ "$SWAPPED" == 1 && $rc -ne 0 ]]; then
    if [[ $rc -ne 130 && "$STEP_NOW" -ge 5 && "$STEP_NOW" -le 8 ]]; then
      local r=0; post_swap_stop || r=$?; rc=$r   # in a `||` list: set -e cannot cut the report short
    else
      { echo ""; echo "STOPPED at step $STEP_NOW with $NEW serving (or trying to) and $OLD down — its volume kept. Choose one:"; print_choices; } >&2
    fi
  fi
  # BACKLOG-0443 (M2): what a move left on either box for this run alone (an export, the carry file) goes on EVERY exit.
  [[ -z "${MOVE_CLEAN_OLD:-}" ]] || oldbox "rm -f $MOVE_CLEAN_OLD" </dev/null >/dev/null 2>&1 || echo "  NOTE: 0443: could not remove $MOVE_CLEAN_OLD on $OLD_IP (0600) — remove it by hand" >&2
  [[ -z "${MOVE_CLEAN_NEW:-}" ]] || box "rm -rf $MOVE_CLEAN_NEW" </dev/null >/dev/null 2>&1 || echo "  NOTE: 0443: could not remove $MOVE_CLEAN_NEW on $NEW_IP (0600) — remove it by hand" >&2
  rm -f "${STAGE:?}/.env.base"; rm -rf "$WORK"
  [[ -z "${DEPLOY_BOX_COPY:-}" ]] || rm -rf "$DEPLOY_BOX_COPY"   # the verified copies this run executed (N-7 b)
  exit "$rc"
}
print_choices() {  # [--after-write]: the stop was over a write, so the rollback is John's
  local ac=""; [[ "$STEP_NOW" -ge 9 ]] && ac="--after-complete "   # N-8: past the marker, a rollback is John's
  echo "  ROLL BACK:  $I/scripts/deploy-box.sh --rollback ${1:+$1 }$ac--box-conf $CONF   (0391: checks writes, exports first with --after-write, proves OLD)"
  echo "              by hand: $(byhand)"
  [[ "$CREDENTIAL" == new ]] && echo "              either way: $OLD comes back with ITS admin hash, not the password step 6 set (0497: if the old one leaked, rotate $OLD's after)"
  [[ "${ACCESSLOG:-no}" == yes && "$MOVE" == 0 ]] && echo "              then re-point the traffic catch-up: ssh $BOX \"crontab -l | sed -E 's#/srv/$NEW(/| |\\\$)#/srv/$OLD\\1#g' | crontab -\""
  echo "  OR FINISH:  fix the cause, then $I/scripts/deploy-box.sh --from $STEP_NOW --box-conf $CONF"
  echo "              still owed after it: step 10 (retire, --from 10)${CRED_LINE:+ and the ESP line: $CRED_LINE}"
}
# --- BACKLOG-0389: what a WRITE is, and how the box answers "has one reached NEW since the swap?"
# A write is any change, since the import, to any table of NEW's database but the few a page view or the deploy itself
# writes (DOD-3 D-2: the list is a deny-list, so a table a future migration adds is watched by default). Not a write:
#   traffic_*             the traffic ledger: the deploy's first catch-up and the daily cron write it
#   analytics_events      every consented page view
#   user_sessions         every sign-in (the session-rotation store; `admin_sessions` until migration 0021)
#   audit_log             every sign-in, and the deploy's own audit carry (0312)
#   alembic_version       migrate
#   password_resets       a reset request's one-time token: it expires, and a lost one is asked for again
#   mod_email_mirror_job  the ESP mirror's job queue, derived from mod_email_consent (which is watched)
# and, in `users`, the password_hash and updated_at of the ONE admin row step 6 writes (ADMIN_EMAIL in NEW's .env): the
# deploy's own credential write is not a write, so no baseline is ever re-taken over a customer's (D-1). Read per table
# as a row count plus an order-free md5 of the rows (an edit that keeps the count still moves the md5), on the box, by
# psql in NEW's postgres; only table names and counts ever leave the box. The swap record lives in /srv/NEW (0600):
# .deploy-swap-state, and the fingerprint it is read against (.deploy-swap-ref, .deploy-swap-baseline).
#   swapping       written BEFORE OLD's down, while OLD still serves (a record that cannot be written stops the swap);
#                  it records the release tag and its commit in .deploy-release (N-7 c: --rollback refuses a moved tag)
#   swapped        migrate exited 0 and the backend is healthy: .deploy-swap-ref = the migrated, empty schema (D-3)
#   importing      the importer is running (D-5)
#   import-failed  the importer exited non-zero: .deploy-swap-ref = what it left, which the next --replace erases
#   imported       the importer exited 0: .deploy-swap-baseline, taken at once, before the count gates (D-5)
#   checked-clean  a rollback found no write and is taking NEW down (D-4); exported: --after-write exported NEW first
# PUBLIC INGRESS (DOD-3 N-1, D-3r): NEW's Caddy is its only public way in, and step 5 starts it LAST, after the baseline.
# So "has NEW's Caddy EVER started?" is read from what lasts, not from what runs now: a caddy container whose
# .State.StartedAt is set, or a ./caddy-config that is not empty (a started Caddy writes autosave.json there, and it
# survives `down`). Neither: no public request has ever reached NEW, so whatever it holds the deploy wrote.
# The check answers:
#   none     swapping, swapped, importing, import-failed or imported, and NEW's Caddy has NEVER started · or, once it
#            has: swapped or import-failed and NEW still matches its reference, imported and every table matches the
#            baseline · checked-clean, NEW has no containers at all (`down` removes them), its Caddy has not started
#            since the record (autosave.json is older), and the record is under an hour old (it is for the retry)
#   landed   imported, NEW's Caddy has started, and a table moved (MOVED <table> <rows at the baseline> <rows now>)
#   unknown  anything else — no record; swapping with NEW's Caddy started (a NEW finished by hand); NEW changed since a
#            reference; the import running behind a started Caddy; NEW with containers again, or a record over an
#            hour old, after a rollback recorded it; NEW's database or compose state unreadable — treated as a write
# A completed run's marker (/srv/NEW/.deploy-box-complete) is reported as COMPLETE: neither rollback runs past it
# without John (DOD-3 A-2).
IFS= read -r -d '' WRITES_FP <<'WRITES_FP' || true
set -uo pipefail
cd "/srv/$1" 2>/dev/null || { echo "WRITES: unknown — there is no /srv/$1"; exit 0; }
umask 077
admin="$(sed -n 's/^ADMIN_EMAIL=//p' .env 2>/dev/null | tail -n1 | sed "s/^[\"']//; s/[\"']\$//")"
fp() {  # one line per watched table: <table> <rows> <md5 of the rows, order-free>
  docker compose exec -T -e TAILOR_FP_ADMIN="$admin" postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v admin="$TAILOR_FP_ADMIN" -At -F " "' <<'SQL'
select s.table_name, (xpath('/row/c/text()', s.x))[1]::text, (xpath('/row/h/text()', s.x))[1]::text
from (select table_name::text as table_name,
             query_to_xml(format('select count(*) as c, coalesce(md5(string_agg(md5(r), '''' order by md5(r))), ''-'') as h from (select %s as r from public.%I t) q',
                                 case when table_name = 'users'
                                      then format('case when t.email = %L then (to_jsonb(t) - ''password_hash'' - ''updated_at'')::text else t::text end', :'admin')
                                      else 't::text' end,
                                 table_name::text), false, true, '') as x
        from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE'
         and table_name not like 'traffic\_%'
         and table_name not in ('analytics_events', 'user_sessions', 'audit_log', 'alembic_version', 'password_resets',
                                'mod_email_mirror_job')) s
order by 1;
SQL
}
take() {  # fingerprint → $1, or exit 1 (nothing half-written)
  if ! fp > "$1.tmp" 2>/dev/null || [ ! -s "$1.tmp" ]; then rm -f "$1.tmp"; echo "could not read the database of $SLUG" >&2; exit 1; fi
  mv "$1.tmp" "$1"
}
moved_vs() {  # reference file → MOVED lines (empty: identical), or exit status 1 when the database cannot be read
  local now; now="$(mktemp)"
  if ! fp > "$now" 2>/dev/null || [ ! -s "$now" ]; then rm -f "$now"; return 1; fi
  awk 'NR == FNR { c[$1] = $2; h[$1] = $3; next }
       { seen[$1] = 1; if (!($1 in c)) print "MOVED", $1, "-", $2; else if (h[$1] != $3) print "MOVED", $1, c[$1], $2 }
       END { for (k in c) if (!(k in seen)) print "MOVED", k, c[k], "-" }' "$1" "$now"
  rm -f "$now"
}
ingress() {  # has NEW's Caddy ever started? → never | unreadable | why it has
  local ids i at
  ids="$(docker compose ps -a -q caddy 2>/dev/null)" || { echo unreadable; return; }
  for i in $ids; do
    at="$(docker inspect -f '{{.State.StartedAt}}' "$i" 2>/dev/null)" || { echo unreadable; return; }
    case "$at" in 0001-01-01T00:00:00*) ;; *) echo "its Caddy container started at $at"; return ;; esac
  done
  [ -z "$(ls -A caddy-config 2>/dev/null)" ] || { echo "its ./caddy-config holds what a started Caddy writes (autosave.json)"; return; }
  echo never
}
caddy_saved() {  # → the epoch NEW's Caddy last wrote caddy-config/caddy/autosave.json (it does at every start), or none;
  # read through the pinned caddy image as root, since the directory is Caddy's own (0700). Status 1: unreadable.
  local img
  [ -n "$(ls -A caddy-config 2>/dev/null)" ] || { echo none; return 0; }
  img="$(sed -n 's/^ *image: \(caddy:[^ ]*\).*/\1/p' docker-compose.yml | head -1)"; [ -n "$img" ] || return 1
  docker run --rm --network none -v "$PWD/caddy-config:/c:ro" --entrypoint sh "$img" \
    -c 'if [ -e /c/caddy/autosave.json ]; then stat -c %Y /c/caddy/autosave.json; else echo none; fi' </dev/null 2>/dev/null
}
SLUG="$1"
case "$2" in
  swapping)      case "${3:-} ${4:-}" in " ") ;; v[0-9]*" "[0-9a-f]*) printf '%s %s\n' "$3" "$4" > .deploy-release ;; *) echo "not a release: $3 $4" >&2; exit 1 ;; esac
                 # A retry after a rollback: NEW is down (no container), and its last attempt's caddy-config is set aside,
                 # so "has NEW's Caddy started?" answers for THIS swap. Never while NEW has a container.
                 if c="$(docker compose ps -a -q 2>/dev/null)" && [ -z "$c" ] && [ -n "$(ls -A caddy-config 2>/dev/null)" ]; then
                   mv caddy-config "caddy-config.before-$(date -u +%Y%m%dT%H%M%SZ)" || exit 1
                 fi
                 rm -f .deploy-swap-baseline .deploy-swap-ref && echo swapping > .deploy-swap-state && echo "SWAP RECORD swapping" ;;
  migrated)      take .deploy-swap-ref; echo swapped > .deploy-swap-state; echo "SWAP RECORD swapped · the migrated schema fingerprinted ($(wc -l < .deploy-swap-ref | tr -d ' ') tables)" ;;
  importing)     echo importing > .deploy-swap-state; echo "SWAP RECORD importing" ;;
  import-failed) echo importing > .deploy-swap-state; take .deploy-swap-ref; echo import-failed > .deploy-swap-state; echo "SWAP RECORD import-failed" ;;
  checked-clean) printf 'checked-clean %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(date +%s)" > .deploy-swap-state; echo "SWAP RECORD checked-clean" ;;
  exported)      case "${3:-}" in /srv/"$1"/export-at-stop-*.tgz) ;; *) echo "not an export: ${3:-}" >&2; exit 1 ;; esac
                 printf 'exported %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$3" > .deploy-swap-state; echo "SWAP RECORD exported" ;;
  baseline)
    echo imported > .deploy-swap-state
    take .deploy-swap-baseline
    echo "BASELINE $(wc -l < .deploy-swap-baseline | tr -d ' ') watched table(s)" ;;
  check)
    [ -s .deploy-box-complete ] && echo "COMPLETE $(head -1 .deploy-box-complete)"
    [ -s .deploy-release ] && echo "RELEASE $(head -1 .deploy-release)"
    line="$(head -1 .deploy-swap-state 2>/dev/null || true)"; state="${line%% *}"
    case "$state" in swapping|swapped|importing|import-failed|imported)
      g="$(ingress)"
      [ "$g" = unreadable ] && { echo "WRITES: unknown — cannot read whether $1's Caddy has started (state: $state)"; exit 0; }
      [ "$g" = never ] && { echo "WRITES: none — $1's Caddy has never started (state: $state): no public request could reach it, so only the deploy wrote"; exit 0; } ;;
    esac
    case "$state" in
      swapping) echo "WRITES: unknown — $1's Caddy has started since the swap record ($g), and no fingerprint was recorded after its migrations" ;;
      swapped|import-failed)
        what="the migrated, empty schema"; [ "$state" = import-failed ] && what="what the failed import left"
        [ -s .deploy-swap-ref ] || { echo "WRITES: unknown — /srv/$1 has no fingerprint for state $state"; exit 0; }
        if ! m="$(moved_vs .deploy-swap-ref)"; then echo "WRITES: unknown — could not read the database of $1"; exit 0; fi
        if [ -z "$m" ]; then echo "WRITES: none — $1 still holds exactly $what, which --replace erases"
        else echo "WRITES: unknown — $1 changed since $what was fingerprinted ($(printf '%s\n' "$m" | wc -l | tr -d ' ') table(s)): not the deploy's import"; fi ;;
      importing) echo "WRITES: unknown — the import into $1 was running when the deploy stopped" ;;
      imported)
        [ -s .deploy-swap-baseline ] || { echo "WRITES: unknown — /srv/$1 has no swap baseline (state: imported)"; exit 0; }
        if ! m="$(moved_vs .deploy-swap-baseline)"; then echo "WRITES: unknown — could not read the database of $1"; exit 0; fi
        if [ -z "$m" ]; then
          echo "WRITES: none — $(wc -l < .deploy-swap-baseline | tr -d ' ') watched table(s) identical to the baseline taken after the import"
        else
          echo "WRITES: landed — $(printf '%s\n' "$m" | wc -l | tr -d ' ') watched table(s) moved since the import"
          printf '%s\n' "$m"
        fi ;;
      checked-clean|exported)
        # D-3r: none only while NEW has NO containers at all (`down` removed them; a stop, a crash or a hand `up` leaves
        # some), its Caddy has not started since the record (autosave.json, rewritten at every start, is older), and
        # for an hour at most: the record is for the immediate retry (D-4), not for a rollback days later.
        r="$(docker compose ps -a -q 2>/dev/null)" || { echo "WRITES: unknown — cannot read $1's containers (state: $state)"; exit 0; }
        [ -z "$r" ] || { echo "WRITES: unknown — $1 has containers again since a rollback recorded it $state (${line#* })"; exit 0; }
        if [ "$state" = exported ]; then echo "EXPORTED ${line##* }"; echo "WRITES: unknown — $1 was exported by --after-write (${line##* }) and is down"; exit 0; fi
        at="${line##* }"; case "$at" in ''|*[!0-9]*) echo "WRITES: unknown — the checked-clean record of $1 carries no time (${line#* })"; exit 0 ;; esac
        [ $(( $(date +%s) - at )) -le 3600 ] || { echo "WRITES: unknown — a rollback checked $1 clean over an hour ago: that record is for the immediate retry"; exit 0; }
        sv="$(caddy_saved)" || { echo "WRITES: unknown — cannot read whether $1's Caddy started since the rollback recorded it"; exit 0; }
        case "$sv" in none) ;; *[!0-9]*|'') echo "WRITES: unknown — cannot read whether $1's Caddy started since the rollback recorded it"; exit 0 ;;
          *) [ "$sv" -le "$at" ] || { echo "WRITES: unknown — $1's Caddy started after a rollback checked it clean (autosave.json is newer than the record)"; exit 0; } ;; esac
        echo "WRITES: none — a rollback checked $1 clean and took it down: no container and no Caddy start since" ;;
      *) echo "WRITES: unknown — /srv/$1 has no swap record (state: ${state:-none})" ;;
    esac ;;
  *) echo "WRITES: unknown — no such mode: $2" ;;
esac
WRITES_FP
writes_check() {  # → W_STATE (none | landed | unknown), W_WHY, W_MOVED
  local out
  out="$(box "bash -s -- $NEW check" <<<"$WRITES_FP" 2>&1)" || out="WRITES: unknown — the check did not run on $BOXNAME: $(tail -1 <<<"$out")"
  W_STATE="$(sed -n 's/^WRITES: \([a-z]*\).*/\1/p' <<<"$out" | head -1)"
  [[ "$W_STATE" == none || "$W_STATE" == landed ]] || W_STATE=unknown
  W_WHY="$(sed -n 's/^WRITES: [a-z]* — //p' <<<"$out" | head -1)"; W_WHY="${W_WHY:-the check gave no answer}"
  W_MOVED="$(awk '$1 == "MOVED" { printf "%s: %s → %s rows%s\n", $2, $3, $4, ($3 == $4 ? " (rows changed)" : "") }' <<<"$out")"
  W_COMPLETE="$(sed -n 's/^COMPLETE //p' <<<"$out" | head -1)"      # A-2: a completed run's marker on NEW
  W_RELEASE="$(sed -n 's/^RELEASE \(v[0-9][0-9A-Za-z.-]* [0-9a-f]*\)$/\1/p' <<<"$out" | head -1)"   # N-7 c: the tag + commit the swap ran
  W_EXPORTED="$(sed -n 's#^EXPORTED \(/srv/[a-z0-9-]*/export-at-stop-[0-9TZ]*\.tgz\)$#\1#p' <<<"$out" | head -1)"
}
swap_record() {  # <mode> [arg] → the swap record on the box (WRITES_FP); prints its line, or fails (status 1)
  local o; o="$(box "bash -s -- $NEW $*" <<<"$WRITES_FP" 2>&1)" && { echo "  0389: $(tail -1 <<<"$o")"; return 0; }
  echo "  NOTE: 0389: the swap record '$1' was not written ($(tail -1 <<<"$o"))" >&2; return 1
}
export_new() {  # NEW's export, ON THE BOX, before anyone touches NEW → prints the box path
  local ts t out; ts="$(date -u +%Y%m%dT%H%M%SZ)"; t="/tmp/stop-$NEW.tgz"; out="/srv/$NEW/export-at-stop-$ts.tgz"
  box "set -e; cd /srv/$NEW; umask 077; docker compose exec -T backend python -m core.portability.export --out $t --tar >/dev/null </dev/null; \
docker cp \$(docker compose ps -q backend):$t - | tar -xOf - > $out; docker compose exec -T backend rm -f $t </dev/null; test -s $out" >/dev/null 2>&1 \
    && echo "$out"
}
side_state() {  # slug → its running services, or "nothing"
  local s on=box; [[ "$1" == "$OLD" ]] && on=obox   # BACKLOG-0443: OLD is asked on OLD's box
  s="$("$on" "cd /srv/$1 && docker compose ps --status running --services" 2>/dev/null | tr '\n' ' ' | sed 's/ *$//' || true)"
  echo "${s:-nothing}"
}
# DOD-3 N-5: check → record → `down` is three ssh round trips, and a write in that gap would be rolled over. So a rollback
# first stops NEW's Caddy (only if it is running: one that never started is never started here), and the "none" holds
# until NEW is down. If the rollback does not go ahead, NEW's Caddy is started again (and on any exit, by on_exit).
new_caddy_hold() {
  local o; o="$(box "cd /srv/$NEW && if docker compose ps --status running --services 2>/dev/null | grep -qx caddy; then docker compose stop caddy >/dev/null 2>&1 && echo held; else echo idle; fi" 2>&1)" || o="?"
  case "$o" in
    held) NEW_CADDY_HELD=1; echo "  N-5: $NEW's Caddy stopped for the check: no public request reaches $NEW until it is down or its Caddy is back" >&2 ;;
    idle) ;;
    *) # BACKLOG-0404 (cold read): the ssh may have died AFTER `stop caddy` ran on the box. Once NEW's Caddy has been
       # started (step h), an unknown answer is treated as held, so the release below always gives it back: starting a
       # running Caddy is a no-op, never starting a stopped one is an outage.
       [[ "$NEW_CADDY_UP" == 1 ]] && NEW_CADDY_HELD=1
       echo "  NOTE: N-5: could not stop $NEW's Caddy before the check ($(tail -1 <<<"$o")): the check → down gap stays open$([[ "$NEW_CADDY_UP" == 1 ]] && echo "; treated as held, so it is started again after the check")" >&2 ;;
  esac
}
new_caddy_release() {
  # BACKLOG-0404 (cold read): retried. The release usually follows a write check that came back "unknown" because the
  # link dropped, so the first attempt rides the same flaky link; one try left the site down on a single lost packet.
  # Five tries, ten seconds apart: about a minute, against the 13-minute outage this hotfix exists for.
  NEW_CADDY_HELD=0
  local i
  for i in 1 2 3 4 5; do
    if box "cd /srv/$NEW && docker compose start caddy" >/dev/null 2>&1; then
      echo "  N-5: $NEW's Caddy started again$([[ $i -gt 1 ]] && echo " (attempt $i)"): $NEW serves (it was not rolled back)" >&2; return 0
    fi
    [[ $i -lt 5 ]] && sleep 10
  done
  echo "GATE FAIL: N-5: $NEW's Caddy did NOT start again after 5 attempts — the site may be DOWN. On the box: cd /srv/$NEW && docker compose start caddy" >&2
}
# BACKLOG-0497 item 4 (Orly): a rollback brings back OLD's .env, its admin hash with it. That is right for a release that
# failed. But CREDENTIAL=new may have rotated the password because the old one leaked, and then the leaked one signs in
# again from the moment OLD is up, with nothing said. The script can't know why it was rotated, so it says it every time.
credential_note() {
  [[ "$CREDENTIAL" == new ]] || return 0
  echo "  NOTE: 0497: CREDENTIAL=new — $OLD is back with ITS admin hash: the password this deploy set for $NEW does not sign in to $OLD, and $OLD's previous one does again. If that one was rotated because it leaked, rotate $OLD's now (set-admin-password.sh in /srv/$OLD on $([[ "$MOVE" == 1 ]] && echo "$OLD_BOX" || echo "$BOX"), its output into a 0600 file in $SECRETS as step 6 does: a production write, John's)" >&2
}
# Tailor 0490 — a rollback past step 6 leaves a credential for a password that went down with NEW, and the retry's step 6
# would stop on it AFTER a second swap (a production deploy, 2026-11-04). Renamed, never read; only what THIS run wrote, and only
# once OLD is proved: if OLD can't serve, finishing NEW is still a choice, and its credential must keep its name.
credential_set_aside() {
  [[ "$CRED_WRITTEN" == 1 && -e "$CREDF" ]] || return 0
  local to; to="$CREDF.rolled-back-$(date -u +%Y%m%dT%H%M%SZ)"
  if mv "$CREDF" "$to"; then
    CRED_WRITTEN=0; echo "  0490: set aside $CREDF → $to (this run wrote it; a retry sets a new one)" >&2
  else
    echo "  NOTE: 0490: could not move $CREDF aside: a retry stops at step 0 until it is moved" >&2
  fi
}
do_rollback() {  # <record…>: exactly the printed rollback: NEW down (no -v), OLD up, every crontab line naming /srv/NEW
  # re-pointed. First the record (D-4): NEW is checked clean (or exported), and once it is down it can take no write, so
  # a retry after a failed OLD up still finds "none" — not a database it can no longer read.
  local o
  swap_record "$@" >&2 || echo "  rollback: going on without it — if $OLD does not come up, the retry will not find $NEW recorded" >&2
  o="$(box "cd /srv/$NEW && docker compose down" 2>&1)" || { echo "  rollback: $NEW down failed: $(tail -1 <<<"$o")" >&2; return 1; }
  NEW_CADDY_HELD=0   # NEW is down: nothing to give back
  o="$(obox "cd /srv/$OLD && docker compose up -d" 2>&1)" || { echo "  rollback: $OLD up failed: $(tail -1 <<<"$o")" >&2; return 1; }
  # DOD-3 L-4: /srv/NEW as a whole path segment (followed by /, a space or the end), never a prefix of another slug.
  # BACKLOG-0443: in a move NEW's box holds no OLD to re-point to, so NEW's lines go; OLD_BOX's crontab was never touched.
  if [[ "$MOVE" == 1 ]]; then
    o="$(box "if crontab -l >/dev/null 2>&1; then crontab -l | grep -vE '/srv/$NEW(/| |\$)' | crontab -; fi; crontab -l 2>/dev/null | grep -cE '/srv/$NEW(/| |\$)' || true" 2>&1)" || o="?"
  else
  o="$(box "if crontab -l >/dev/null 2>&1; then crontab -l | sed -E 's#/srv/$NEW(/| |\$)#/srv/$OLD\1#g' | crontab -; fi; crontab -l 2>/dev/null | grep -cE '/srv/$NEW(/| |\$)' || true" 2>&1)" || o="?"
  fi
  [[ "$o" == 0 ]] || { echo "  rollback: the crontab still names /srv/$NEW ($o)" >&2; return 1; }
  echo "  rollback: $NEW down (volume kept) · $OLD up$([[ "$MOVE" == 1 ]] && echo " on $OLD_IP") · no crontab line names /srv/$NEW" >&2
}
# BACKLOG-0445: the route. <slug>: exactly one container carries the domain's alias (edge.sh check), and it is <slug>'s
# Caddy. Reads only. Two stacks on one alias would be the edge round-robining between two versions of the site.
edge_gate() {
  local slug="$1" o
  o="$(box "$EDGE_SH check $HOST && a=\$($EDGE_SH alias $HOST) && cd /srv/$slug && c=\$(docker compose ps -q caddy) && [ -n \"\$c\" ] && docker inspect -f '{{json .NetworkSettings.Networks}}' \"\$c\" | grep -qF \"\\\"\$a\\\"\" && echo \"carried by $slug: \$a\"" 2>&1)" \
    || { echo "GATE FAIL: 0445: the edge does not route $HOST to $slug alone ($(tail -1 <<<"$o"))" >&2; return 1; }
  echo "GATE OK: 0445: $(tail -1 <<<"$o") · edge.sh check passed" >&2
}
prove_old() {  # OLD serves: health = OLD's version, home 200, a verified TLS handshake per host on the box's 443
  local h v code tls
  if [[ "$MOVE" == 1 ]]; then
    # BACKLOG-0443: the public host may still point at NEW's box (the flip back is a person's), so OLD is proved at its
    # own origin, from OLD_BOX itself: HOST resolved to 127.0.0.1, the box's own Caddy and certificate.
    for _ in $(seq 1 40); do oldbox "curl -sf -A '$UA' -o /dev/null --resolve '$HOST:443:127.0.0.1' 'https://$HOST/api/health'" && break; sleep 3; done
    h="$(oldbox "curl -s -A '$UA' --resolve '$HOST:443:127.0.0.1' 'https://$HOST/api/health'" || true)"
  else
  for _ in $(seq 1 40); do curl -sf -A "$UA" -o /dev/null "$SITE/api/health" && break; sleep 3; done
  h="$(curl -s -A "$UA" "$SITE/api/health" || true)"
  fi
  v="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['version'])" "$h" 2>/dev/null || true)"
  [[ -n "$v" && ( -z "$OLD_VERSION" || "$v" == "$OLD_VERSION" ) ]] || { echo "GATE FAIL: rollback: $SITE/api/health answers '${h:0:120}', want version ${OLD_VERSION:-<any>}" >&2; return 1; }
  if [[ "$MOVE" == 1 ]]; then
    code="$(oldbox "curl -s -A '$UA' -o /dev/null -w '%{http_code}' --resolve '$HOST:443:127.0.0.1' 'https://$HOST/'" || true)"
  else
  code="$(curl -s -A "$UA" -o /dev/null -w '%{http_code}' "$SITE/" || true)"
  fi
  [[ "$code" == 200 ]] || { echo "GATE FAIL: rollback: $SITE/ answers $code$([[ "$MOVE" == 1 ]] && echo " at $OLD_IP's origin")" >&2; return 1; }
  tls="$(obox "python3 - probe 127.0.0.1 443 $TLS_HOSTS --wait 60" < "$SCRIPTS/tls-gate.py" 2>&1)" \
    || { echo "GATE FAIL: rollback: $OLD does not serve valid TLS on the box's 443 ($(sed -n 's/^TLS GATE FAIL: //p' <<<"$tls"))" >&2; return 1; }
  [[ "$EDGE_SITE" == 0 ]] || edge_gate "$OLD" || return 1
  echo "GATE OK: rollback: $OLD serves $SITE$([[ "$MOVE" == 1 ]] && echo " at its origin $OLD_IP") — health v$v · home 200 · TLS on the box's 443 for $(wc -w <<<"$TLS_HOSTS" | tr -d ' ') host(s)" >&2
  [[ "$MOVE" == 0 ]] || echo "  OWED NOW (a person, DNS) if $HOST was pointed at $NEW_IP: point it$([[ "${WWW_REDIR:-no}" == yes ]] && echo " and www.$HOST") back at $OLD_IP (Cloudflare A record, proxied) — until then the public host reaches $NEW's box, which is down. Never flipped: nothing to do" >&2
}
post_swap_stop() {  # a failure in steps 5–8 after OLD's down → 3 (rolled back, OLD proved serving) or 1 (a person decides)
  echo "" >&2
  echo "STOPPED at step $STEP_NOW, after the swap: $NEW serving (or trying to), $OLD down — its volume kept." >&2
  local pub="" i p
  if [[ "$MOVE" == 1 ]]; then
    # H2 (re-review): a flip this run SAW (step 8's wait) is a fact, never re-guessed — a NEW that died after it reads
    # "down" through Cloudflare, and the DNS still points at it. Without one, the public host is read up to three
    # times, and "down" must hold every time (one Cloudflare blip is not a reading).
    if [[ "${FLIPPED:-no}" == yes ]]; then pub=new
    else
      for i in 1 2 3; do p="$(public_state)"; [[ "$p" == down ]] || { pub="$p"; break; }; pub=down; [[ $i -lt 3 ]] && sleep 5; done
    fi
    case "$pub" in
      new)  echo "  0443: the PUBLIC host ($SITE) $([[ "${FLIPPED:-no}" == yes ]] && echo "was flipped to $NEW on $NEW_IP during step 8 (seen by this run): the DNS points at the new box" || echo "answers from $NEW on $NEW_IP right now: the DNS points at the new box")" >&2 ;;
      old)  echo "  0443: the PUBLIC host ($SITE) answers from $OLD on $OLD_IP right now" >&2 ;;
      *)    echo "  0443: the PUBLIC host ($SITE) did not answer on 3 reads, and this run never saw the DNS flip: it still points at $OLD_IP (whose Caddy is stopped)" >&2 ;;
    esac
  fi
  new_caddy_hold
  writes_check
  # H2 (cold review): in a move, a rollback while the public reaches NEW takes the site DOWN (the DNS still points at
  # NEW's box) and would report success. So it is never automatic then: NEW keeps serving, and the choice is John's.
  if [[ "$W_STATE" == none && "$pub" == new ]]; then
    W_STATE=unknown; W_WHY="a move whose DNS already points at $NEW_IP: rolling back now would take the public site down until the DNS is flipped back — John's (OPS-5)"
  fi
  if [[ "$W_STATE" == none && -n "$W_COMPLETE" ]]; then
    W_STATE=unknown; W_WHY="a run of this script already completed for $NEW ($W_COMPLETE): rolling back past it is John's"
  fi
  if [[ "$W_STATE" == none ]]; then
    echo "  no write reached $NEW since the swap ($W_WHY): rolling back automatically (OPS-5, BACKLOG-0389)" >&2
    if do_rollback checked-clean && prove_old; then
      credential_set_aside
      credential_note
      { echo ""
        echo "ROLLED BACK: $OLD serves $SITE again. The deploy of $NEW stopped at step $STEP_NOW (the GATE FAIL above); $NEW is down, its volume kept."
        echo "  to try again: fix the cause, then $I/scripts/deploy-box.sh --from $([[ "$SHIP" == instance ]] && echo 4 || echo 5) --box-conf $CONF"
      } >&2
      return 3
    fi
    [[ "$NEW_CADDY_HELD" == 1 ]] && new_caddy_release   # NEW never went down: let it serve again
    { echo ""
      echo "ROLLBACK FAILED (above): the site may be DOWN. Retry: $I/scripts/deploy-box.sh --rollback --box-conf $CONF — or by hand:"
      echo "  $(byhand)"
      echo "  then: curl -s $SITE/api/health   (want version ${OLD_VERSION:-the one OLD ran})"
    } >&2
    return 1
  fi
  [[ "$NEW_CADDY_HELD" == 1 ]] && new_caddy_release   # not rolling back: NEW keeps serving
  { if [[ "$W_STATE" == landed ]]; then
      echo "  A write reached $NEW since the swap, so this script does NOT roll back (OPS-5: a rollback after a write is John's):"
      sed 's/^/    /' <<<"$W_MOVED"
    elif [[ "$W_WHY" == "a move whose DNS"* ]]; then
      echo "  No write reached $NEW, but $W_WHY. So this script does NOT roll back."
    else
      echo "  This script cannot prove that no write reached $NEW ($W_WHY), so it does NOT roll back (OPS-5: a rollback after a write is John's)."
    fi
  } >&2
  local exp
  exp="$(export_new)" && echo "  $NEW exported first: $exp (on the box, 0600)" >&2 \
    || echo "  $NEW EXPORT FAILED — export it by hand before any rollback (docs/runbooks/rebuild-and-cutover.md §1)" >&2
  local o; o="$(side_state "$OLD")"
  { [[ "$MOVE" == 1 && "$pub" != new ]] && echo "  THE PUBLIC SITE IS DOWN: $NEW serves only at $NEW_IP's origin and $OLD is down. Either point $HOST at $NEW_IP (finish), or roll back below."
    echo "  NEW $NEW: running $(side_state "$NEW") (kept serving)"
    echo "  OLD $OLD: running $([[ "$o" == nothing ]] && echo "nothing (down, its volume kept)" || echo "$o")"
    echo "Choose one (John):"
    print_choices --after-write
  } >&2
  return 1
}
box() { ssh "${SSH_OPTS[@]}" -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=6 "$BOX" "$@"; }   # N-3: no ssh config; box.conf's identity + known_hosts
# By-hand rollback, as printed: one box, or (a move) both, with the DNS flip back (a person's).
byhand() {
  if [[ "$MOVE" == 1 ]]; then
    echo "ssh $BOX \"cd /srv/$NEW && docker compose down\" && ssh $OLD_BOX \"cd /srv/$OLD && docker compose up -d\", then point $HOST back at $OLD_IP (DNS, a person's)"
  else
    echo "ssh $BOX \"cd /srv/$NEW && docker compose down && cd /srv/$OLD && docker compose up -d\""
  fi
}
# BACKLOG-0443 — where OLD lives. obox is OLD's box in every mode: OLD_BOX in a move, BOX otherwise. The same ssh options.
oldbox() { ssh "${SSH_OPTS[@]}" -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=6 "$OLD_BOX" "$@"; }
obox() { if [[ "$MOVE" == 1 ]]; then oldbox "$@"; else box "$@"; fi; }
# tree_digest <oldbox|box> <dir>: one sha256 over every path's owner, group and mode and every file's bytes, read as root
# on that box. Two boxes holding the same tree print the same digest; the files themselves never leave the box.
tree_digest() {
  local d
  d="$("$1" "sudo -n bash -s -- $2" 2>/dev/null <<'TREE'
set -euo pipefail
cd "$1"
l="$(find . -printf '%P %u %g %m\n' | LC_ALL=C sort)"
h="$(find . -type f -print0 | LC_ALL=C sort -z | xargs -0r sha256sum)"
printf '%s\n%s\n' "$l" "$h" | sha256sum | cut -c1-64
TREE
)" || d=""
  [[ "$d" =~ ^[0-9a-f]{64}$ ]] && echo "$d" || true   # anything else (a failed find, a partial stream) is no digest
}
# pipe_boxes <command on OLD_BOX> <command on BOX>: bytes from one box to the other through this process's pipe only.
# Status 0 only when BOTH ends exited 0 (a truncated stream fails the reader or the writer, and either is a stop).
pipe_boxes() {
  local ps=()
  { oldbox "$1" </dev/null | box "$2"; ps=("${PIPESTATUS[@]}"); } || true
  [[ "${ps[0]:-1}" == 0 && "${ps[1]:-1}" == 0 ]]
}
# BACKLOG-0443 (H2, M1 of the cold review): in a move, where the PUBLIC host answers from right now, read, never guessed:
#   new  — its health answers this release's commit (the DNS points at NEW's box)
#   old  — it answers OLD's version (the DNS still points at OLD_BOX, and OLD serves)
#   down — anything else (the DNS points at a box whose site is down: a 5xx from Cloudflare)
public_state() {
  local ph c v
  ph="$(curl -s -m 10 -A "$UA" "$SITE/api/health" 2>/dev/null || true)"
  read -r c v <<<"$(python3 -c "import json,sys; d=json.loads(sys.argv[1]); print(d.get('commit_sha','-'), d.get('version','-'))" "$ph" 2>/dev/null || echo "- -")"
  if [[ "$c" == "${SHA:-none}" ]]; then echo new; elif [[ -n "$OLD_VERSION" && "$v" == "$OLD_VERSION" ]]; then echo old; else echo down; fi
}
trap on_exit EXIT
trap 'exit 130' INT TERM
# restart_old: start OLD's Caddy and CHECK it is running; say so honestly either way.
restart_old() {
  obox "cd /srv/$OLD && docker compose start caddy" >/dev/null 2>&1 || true
  # DOD-3 L-6: a part-failed OLD `down` can leave Caddy startable with the backend gone; Caddy alone is not "serving".
  local run; run="$(obox "cd /srv/$OLD && docker compose ps --status running --services" 2>/dev/null || true)"
  if [[ "$(grep -cx caddy <<<"$run" || true)" == 1 && "$(grep -cx backend <<<"$run" || true)" == 1 ]]; then
    CADDY_STOPPED=0
    echo "  $OLD's Caddy is running again: the old site serves, nothing swapped" >&2
  elif [[ "$(grep -cx caddy <<<"$run" || true)" == 1 ]]; then
    echo "GATE FAIL: $OLD's Caddy is running but its backend is NOT running — the site is DOWN. On $OLDNAME: cd /srv/$OLD && docker compose up -d" >&2
  else
    echo "GATE FAIL: $OLD's Caddy did NOT come back — the site is DOWN. On $OLDNAME: cd /srv/$OLD && docker compose start caddy" >&2
  fi
}
[[ "$ROLLBACK" == 0 ]] || SWAPPED=0
# The image repository is the instance's own GitHub remote (org/repo), never a name typed here.
REMOTE="$(G -C "$I" remote get-url origin 2>/dev/null || true)"
[[ "$REMOTE" =~ github\.com[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)$ ]] || fail "$I has no github.com origin remote (the image repository is read from it): '$REMOTE'"
ORG="${BASH_REMATCH[1]}"; REPO="${BASH_REMATCH[2]%.git}"; ORG_LC="$(tr '[:upper:]' '[:lower:]' <<<"$ORG")"
# BACKLOG-0404 — keepalive on every box command. Without it a connection that dies mid-command leaves ssh waiting for
# TCP's own timeout (13–15 minutes): on 2026-10-09 the rollback's write check hung that long while the site
# was down, though the box had finished it. 10 s × 6 unanswered probes = a dead link is an error in ~60 s (a wifi roam
# of under a minute still survives; the cold read's budget), and the
# caller's own failure handling (the write check reads it as "unknown") takes over. A live link answers the probes at
# the protocol level, so a long, silent command (an export, an image load) is unaffected.
OLDNAME="${BOXNAME:-}"; [[ "$MOVE" == 1 ]] && OLDNAME="$OLD_IP"
jsonq() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))" "$@"; }
step() { [[ "$FROM" -le "$1" ]]; }
# Tailor 0389 — the baseline a later failure compares NEW against (WRITES_FP, above). No baseline: say so; from then a
# failure cannot prove that no write landed, so it will not roll back by itself.
baseline_new() {
  local b; b="$(box "bash -s -- $NEW baseline" <<<"$WRITES_FP" 2>&1)" && { echo "  0389: $b — taken $1; a later failure compares against it"; return 0; }
  echo "  NOTE: 0389: no baseline ($(tail -1 <<<"$b")) — a failure from here cannot prove that no write landed, so it will not roll back by itself" >&2
}

# --- BACKLOG-0391: the rollback, as one checked command with the deploy's box.conf, checks and permissions.
#   scripts/deploy-box.sh --rollback --box-conf <file>               NEW down, OLD up, crontab re-pointed, OLD proved —
#                                                                    only when no write has reached NEW since the swap
#   scripts/deploy-box.sh --rollback --after-write --box-conf <file> the same over a write: NEW exported first (John's,
#                                                                    OPS-5; an agent's allow rule never covers it)
#   DRY_RUN=1 … --rollback …                                         the state, the write check and the plan; no change
# Idempotent: OLD up with NEW down is "nothing to roll back" (OLD proved, exit 0).
rollback_main() {
  echo "==> ROLLBACK $NEW → $OLD on $BOXNAME$([[ "$MOVE" == 1 ]] && echo " → $OLD_IP (a move, BACKLOG-0443)") (BACKLOG-0391)"
  obox "test -f /srv/$OLD/docker-compose.yml && test -f /srv/$OLD/.env" \
    || fail "rollback: $([[ "$MOVE" == 1 ]] && echo "$OLD_BOX" || echo "$BOX") has no /srv/$OLD stack (compose + .env) — nothing this box.conf can roll back to"
  box "test -d /srv/$NEW" || fail "rollback: $BOX has no /srv/$NEW — nothing this box.conf can roll back from"
  HOST="$(obox "grep -E '^DOMAIN=' /srv/$OLD/.env | cut -d= -f2")"; SITE="https://$HOST"
  [[ "$HOST" =~ ^[a-z0-9.-]+$ ]] || fail "rollback: /srv/$OLD/.env DOMAIN is not a host name: '$HOST'"
  OLD_VERSION="$(obox "grep -E '^PUBLIC_TAILOR_VERSION=' /srv/$OLD/.env | cut -d= -f2" || true)"
  obox "cat /srv/$OLD/Caddyfile" > "$WORK/old.Caddyfile" || fail "rollback: cannot read /srv/$OLD/Caddyfile"
  if grep -qF "$EDGE_MARK" "$WORK/old.Caddyfile"; then
    EDGE_SITE=1; TLS_HOSTS="$HOST"   # 0445: OLD's Caddy serves plain http; the edge answers its 443, for this host
  else
  TLS_HOSTS="$(python3 "$SCRIPTS/tls-gate.py" hosts --caddyfile "$WORK/old.Caddyfile" 2>&1)" || fail "rollback: $TLS_HOSTS"
  TLS_HOSTS="$(tr '\n' ' ' <<<"$TLS_HOSTS" | sed 's/ *$//')"
  fi
  local nr or; nr="$(side_state "$NEW")"; or="$(side_state "$OLD")"
  echo "  state: NEW $NEW running $nr · OLD $OLD running $or (OLD's version ${OLD_VERSION:-unknown})"
  if [[ "$nr" == nothing && " $or " == *" backend "* && " $or " == *" caddy "* ]]; then
    echo "  nothing to roll back: $OLD is up and $NEW is down"
    [[ "$DRY" == 1 ]] && return 0
    prove_old || fail "rollback: $OLD is up but does not serve (above)"
    echo "ROLLED BACK (already): $OLD serves $SITE."
    return 0
  fi
  if [[ "$MOVE" == 1 ]]; then
    # 0443 (re-review M1): a rollback while the public host answers from NEW takes the public site down until the DNS is
    # flipped back. So it is John's, named by a flag no allow rule carries; and the flip back is printed either way.
    # The commit NEW serves is the one its box .env pins (step 2 wrote it); step 0's SHA is not read on a rollback.
    SHA="$(box "sed -n 's/^INSTANCE_REPO_SHA=//p' /srv/$NEW/.env" 2>/dev/null | tail -1 || true)"
    [[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || SHA="none"
    PUB_NOW="$(public_state)"
    echo "  0443: the PUBLIC host ($SITE) $([[ "$PUB_NOW" == new ]] && echo "answers from $NEW on $NEW_IP: the DNS points at the new box" || echo "does not answer from $NEW")"
    if [[ "$PUB_NOW" == new && "$AFTER_COMPLETE" != 1 && "$DRY" != 1 ]]; then
      fail "rollback refused: the DNS points at $NEW_IP and $NEW serves — rolling back takes the public site down until $HOST is pointed back at $OLD_IP. Flip the DNS back first, or (John) $I/scripts/deploy-box.sh --rollback $([[ "$AFTER_WRITE" == 1 ]] && echo "--after-write ")--after-complete --box-conf $CONF"
    fi
  fi
  [[ "$DRY" == 1 ]] || new_caddy_hold   # N-5; a refusal below exits, and on_exit starts it again
  writes_check
  # DOD-3 A-2: OPS-5 lets an agent roll back a FAILED release. A run that completed left its marker on NEW; rolling back
  # past it (days later, over a green deploy) is John's — a flag no allow rule names.
  if [[ -n "$W_COMPLETE" && "$AFTER_COMPLETE" != 1 ]]; then
    echo "  the deploy of $NEW completed: $W_COMPLETE" >&2
    fail "rollback refused: rolling back a completed deploy is John's (OPS-5): $I/scripts/deploy-box.sh --rollback $([[ "$AFTER_WRITE" == 1 ]] && echo "--after-write ")--after-complete --box-conf $CONF"
  fi
  [[ -z "$W_COMPLETE" ]] || echo "  --after-complete (John): the deploy of $NEW completed ($W_COMPLETE); rolling it back"
  # DOD-3 N-7 (c): the scripts were compared with TAILOR's tag; the tag is a local ref that can move. The swap recorded
  # which commit it named then, and a rollback refuses a tag that names another one now.
  if [[ -z "$W_RELEASE" ]]; then
    echo "  NOTE: N-7: $NEW holds no release record (a swap before Tailor 1.0.6): the tag cannot be compared with the deploy's"
  elif [[ "$W_RELEASE" != "v$VERSION $REL_SHA" ]]; then
    fail "rollback refused: the swap of $NEW ran release $W_RELEASE, and v$VERSION in $TAILOR now names ${REL_SHA:0:12}: the tag moved since the deploy (N-7) — John's to look at"
  fi
  if [[ "$W_STATE" == none ]]; then
    echo "  no write reached $NEW since the swap ($W_WHY)"
  else
    [[ "$W_STATE" == landed ]] && { echo "  a write reached $NEW since the swap:"; sed 's/^/    /' <<<"$W_MOVED"; } \
      || echo "  cannot prove that no write reached $NEW ($W_WHY)"
    if [[ "$AFTER_WRITE" != 1 ]]; then
      echo "  NEW $NEW: running $nr · OLD $OLD: running $or" >&2
      fail "rollback refused: a rollback after a write is John's (OPS-5): $I/scripts/deploy-box.sh --rollback --after-write $([[ "$AFTER_COMPLETE" == 1 ]] && echo "--after-complete ")--box-conf $CONF — it exports $NEW first"
    fi
    echo "  --after-write (John, OPS-5): $NEW is exported first, then rolled back; carry its writes into $OLD from that export"
  fi
  if [[ "$DRY" == 1 ]]; then
    echo "DRY RUN — the rollback would: $([[ "$W_STATE" != none ]] && echo "export $NEW → ")$NEW down → $OLD up → re-point the crontab → prove $OLD serves (health v${OLD_VERSION:-?}, home 200, TLS on the box's 443 for $TLS_HOSTS). Nothing changed."
    credential_note
    return 0
  fi
  local rec=(checked-clean)
  if [[ "$W_STATE" != none ]]; then
    local exp
    if [[ -n "$W_EXPORTED" && "$nr" == nothing ]]; then
      exp="$W_EXPORTED"; echo "  $NEW was exported before it went down: $exp (on the box, 0600) — a stopped $NEW took nothing since"
    else
      exp="$(export_new)" || fail "rollback: $NEW's export failed — nothing rolled back (never over writes without their export)"
      echo "  $NEW exported first: $exp (on the box, 0600)"
    fi
    rec=(exported "$exp")
  fi
  do_rollback "${rec[@]}" || fail "rollback: (above) — the site may be DOWN. By hand: $(byhand)"
  prove_old || fail "rollback: $OLD is up but does not serve (above)"
  # A standalone --rollback never wrote a credential (step 6 sets CRED_WRITTEN), so this is a no-op here; a file a
  # failed run left behind is named by step 0 of the retry, before any swap (0490).
  credential_set_aside
  credential_note
  echo "ROLLED BACK: $OLD serves $SITE ($NEW down, its volume kept)."
}
if [[ "$ROLLBACK" == 1 ]]; then rollback_main; exit 0; fi

STEP_NOW=0; echo "==> 0. preconditions"
[[ -f "$I/.env" && -f "$I/docker-compose.yml" && -d "$I/scripts" ]] || fail "$I is not a built instance"
[[ "$(tr -cd '\r' < "$I/.env" | wc -c | tr -d ' ')" == 0 ]] || fail "$I/.env has CRLF"
[[ -f "$EXPORT/export.json" ]] || fail "no export.json in $EXPORT"
[[ "$SHIP" == production || -f "$BUILD_SOURCE/export.json" ]] || fail "no export.json in BUILD_SOURCE $BUILD_SOURCE"
[[ -f "$EDGE" ]] || fail "no per-box edge input at $EDGE (Tailor 0229)"
# Tailor 0490 — found here, before any swap, or a retry finds it at step 6 with the site down for nothing. Existence only.
if [[ "$CREDENTIAL" == new ]] && step 6 && [[ -e "$SECRETS/prod-$NEW-admin.env" ]]; then
  fail "$SECRETS/prod-$NEW-admin.env already exists — never overwrite a credential file. If it's left from a rolled-back run, move it aside first: mv $SECRETS/prod-$NEW-admin.env $SECRETS/prod-$NEW-admin.env.rolled-back-$(date -u +%Y%m%dT%H%M%SZ)"
fi
[[ "$ECOM" == no || ( -f "$I/scripts/set-authnet-env.sh" && -f "$SCRIPTS/csp-env.json" ) ]] || fail "$I has ecom but no scripts/set-authnet-env.sh + csp-env.json (step 3's one input)"
# CLOUDFLARE_PROXY (HOST-03): step 9's set-esp.sh goes by origin tunnel (0339), and the renderer needs the range list.
if grep -qE '^CLOUDFLARE_PROXY=yes' "$EDGE"; then
  [[ -f "$I/scripts/cloudflare-ips.txt" && -f "$I/scripts/origin-tunnel.sh" ]] || fail "$EDGE sets CLOUDFLARE_PROXY=yes, and $I lacks scripts/cloudflare-ips.txt or scripts/origin-tunnel.sh"
fi
[[ -x "$TAILOR/tools/caddy-hops/prove-hops.sh" && -x "$TAILOR/tools/caddy-hops/prove-dotenv.sh" && -x "$TAILOR/tools/caddy-hops/prove-action-origin.sh" ]] || fail "no Tailor checkout at TAILOR=$TAILOR with tools/caddy-hops/prove-hops.sh + prove-dotenv.sh + prove-action-origin.sh (step 8's live edge checks)"
[[ "$SHIP" == production || -f "$TAILOR/tools/portability/compare_exports.py" ]] || fail "SHIP=instance needs $TAILOR/tools/portability/compare_exports.py (step 5's identity gate)"
EXP_MEDIA="$(jsonq "$EXPORT/export.json" 'len(d["content"]["media"])')"; EXP_PAGES="$(jsonq "$EXPORT/export.json" 'len(d["content"]["pages"])')"; EXP_ALTS="$(jsonq "$EXPORT/export.json" 'len(d["content"]["alterations"])')"
EXP_FILES="$(find "$EXPORT" -type f | wc -l | tr -d ' ')"
if [[ "$SHIP" == instance ]]; then
  [[ "$(jsonq "$EXPORT/export.json" 'd.get("media_missing_bytes", [])')" == "[]" ]] || fail "$EXPORT has media_missing_bytes — it would ship without them"
fi
# Clean, except for this script's own staging dir (untracked on purpose — it holds .env.base, never to be committed).
SHA="$(G -C "$I" rev-parse HEAD)"; [[ -z "$(G -C "$I" status --porcelain | grep -v '^?? deploy-')" ]] || fail "$I has uncommitted changes — the image must be built from what is pushed"
PUSH_OWED=""
# Tailor 0489 — one instance repo per site, a branch per instance (2026-11-03): a build is pushed as `main:$NEW`, so that
# branch is what the gate reads. origin/main only where the repo has no slug branch (the layout before that date).
pushed_gate() {
  local ref=origin/main
  G -C "$I" rev-parse -q --verify "refs/remotes/origin/$NEW" >/dev/null && ref="origin/$NEW"
  [[ "$(G -C "$I" rev-parse "$ref")" == "$SHA" ]] || fail "$I HEAD $SHA is not $ref — push first: git -C $I push origin HEAD:$NEW"
}
if [[ "$IMAGES" == registry ]]; then
  G -C "$I" fetch -q --prune origin || fail "$I: could not fetch origin"   # --prune: a deleted branch must not pass 0489's gate
  pushed_gate
  # BACKLOG-0497 item 1: the image workflow (templates/ci/build-images.template.yml) builds pushes to main only, and tags
  # :sha-<commit> and :main. On one repo per site with a branch per instance (0489: HEAD pushed as origin/$NEW) that push
  # starts no build, so no image was ever published for this commit: the branch layout is IMAGES=local. Said by name
  # here, before GitHub is asked about a run that never happened.
  [[ "$(G -C "$I" rev-parse -q --verify refs/remotes/origin/main 2>/dev/null || true)" == "$SHA" ]] \
    || fail "IMAGES=registry: HEAD ${SHA:0:12} is not origin/main, and the image workflow builds pushes to main only — an instance on its own branch (git push origin HEAD:$NEW) is IMAGES=local in box.conf (BACKLOG-0497)"
  RUN="$(gh run list -R "$ORG/$REPO" -L 1 --json databaseId,conclusion,headSha -q '.[0]' 2>"$WORK/gh.err")" || fail "cannot ask GitHub for $ORG/$REPO's image workflow: $(head -c 300 "$WORK/gh.err") (no GitHub? IMAGES=local in box.conf, BACKLOG-0375)"
  [[ "$(jq -r .headSha <<<"$RUN")" == "$SHA" && "$(jq -r .conclusion <<<"$RUN")" == success ]] || fail "latest image workflow on $ORG/$REPO is not a success for $SHA: $RUN (no Actions? IMAGES=local in box.conf, BACKLOG-0375)"
  # :sha-<HEAD>, never :main: the tag the workflow gave THIS commit, which a later push to main cannot move (0497).
  digest() { docker manifest inspect -v "ghcr.io/$ORG_LC/$REPO-$1:sha-$SHA" | python3 -c "import json,sys; d=json.load(sys.stdin); d=d[0] if isinstance(d,list) else d; print(d['Descriptor']['digest'])"; }
  BE_DIGEST="$(digest backend)"; FE_DIGEST="$(digest frontend)"; [[ "$BE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ && "$FE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "could not resolve image digests (got '$BE_DIGEST' / '$FE_DIGEST')"
  BE_REF="ghcr.io/$ORG_LC/$REPO-backend@$BE_DIGEST"; FE_REF="ghcr.io/$ORG_LC/$REPO-frontend@$FE_DIGEST"
else
  # IMAGES=local (0375): GitHub is a backup of the code here, never a gate on the deploy. Reachable → HEAD must be pushed
  # (as for registry); unreachable → the deploy proceeds from the clean HEAD and the push is printed as owed.
  if G -C "$I" fetch -q --prune origin 2>/dev/null; then
    pushed_gate
  else
    PUSH_OWED="git -C $I push origin HEAD:$NEW   (origin was unreachable at the deploy; INSTANCE_REPO_SHA $SHA is not on it yet)"
    echo "  NOTE: origin unreachable — deploying the clean HEAD ${SHA:0:12}; the push is owed (printed at the end)"
  fi
  BE_REF="tailor-local/$NEW-backend:sha-$SHA"; FE_REF="tailor-local/$NEW-frontend:sha-$SHA"
fi
obox "test -d /srv/$OLD && cd /srv/$OLD && docker compose ps --status running --services" > "$WORK/old-services" || fail "cannot reach $([[ "$MOVE" == 1 ]] && echo "$OLD_BOX" || echo "$BOX") or /srv/$OLD is not there"
# Before the swap the OLD instance must be the one serving; resuming AFTER it (--from ≥ 6) it is down by design.
if step 5; then [[ "$(grep -cx backend "$WORK/old-services" || true)" == 1 ]] || fail "/srv/$OLD is not serving (backend not running) — this script swaps a RUNNING instance"; fi
if step 2; then box "test ! -e /srv/$NEW" || fail "/srv/$NEW already exists on the box — --from <n> to resume, or remove it on purpose"; fi
if [[ "$MOVE" == 1 ]] && step 5; then
  # BACKLOG-0443: NEW's box takes 443 at step h; anything already listening there would take the site instead.
  L443="$(box "ss -Hltn 'sport = :443' | wc -l" | tr -d ' ')" || fail "cannot reach $BOX"
  [[ "$L443" == 0 ]] || fail "a move: something already listens on $NEW_IP:443 ($L443 socket(s)) — NEW's box must be empty before the swap"
fi
OLD_ENV=""
if [[ "$ECOM" == yes ]]; then
  OLD_ENV="$(obox "grep -E '^AUTHNET_ENV=' /srv/$OLD/.env | cut -d= -f2")"; [[ "$OLD_ENV" == sandbox || "$OLD_ENV" == production ]] || fail "old box AUTHNET_ENV is '$OLD_ENV'"
fi
for k in "${CARRY[@]}"; do obox "grep -qE '^$k=.' /srv/$OLD/.env" || fail "/srv/$OLD/.env has no $k — the carry list expects it"; done
HOST="$(obox "grep -E '^DOMAIN=' /srv/$OLD/.env | cut -d= -f2")"; SITE="https://$HOST"
# 0389: a rollback proves OLD serves THIS version again.
OLD_VERSION="$(obox "grep -E '^PUBLIC_TAILOR_VERSION=' /srv/$OLD/.env | cut -d= -f2" || true)"
if [[ "$MOVE" == 1 ]]; then
  # BACKLOG-0443 (0312): a move carries the audit trail in the export, which needs OLD on Tailor 1.0.1 or later.
  python3 -c "import sys; v=tuple(int(x) for x in sys.argv[1].split('-')[0].split('.')); sys.exit(0 if v >= (1,0,1) else 1)" "${OLD_VERSION:-0.0.0}" 2>/dev/null \
    || fail "a move needs OLD on Tailor 1.0.1 or later (its export carries the audit trail, 0312): $OLD runs '${OLD_VERSION:-unknown}'"
fi
[[ "$HOST" =~ ^[a-z0-9.-]+$ ]] || fail "/srv/$OLD/.env DOMAIN is not a host name: '$HOST'"
# Tailor 0578 — step 8's two lists, checked against the site's own redirects BEFORE the swap. On 2026-12-02 heather-reilly.com
# rolled back twice at step 8, each time after about 3 minutes of 502: ROUTES listed /contact as a 200 and the site's map
# sends it to /commission-jewelry; the hop table probed /shop and the map sends it to /portfolio (0579). Both answers were
# in the export all along. The map is the export's content.redirects (EXPORT: what ships for SHIP=instance; for
# SHIP=production the build export, production's map when this instance was built). The app consults it only where no
# page answers (routers/redirects.py), so a path a published page serves is clear: a module's page counts only when
# tailor.json lists the module. The hop paths are prove-hops.sh's own (HOPS_PATHS=1: the same table step 8 runs, no
# request). Step 8 still runs both checks live after the swap: this one only finds the failures sooner (PP-12).
if step 8; then
  HOP_LIST="$(HOPS_LIVE="$HOST" HOPS_WWW=yes HOPS_ECOM="$ECOM" HOPS_PATHS=1 "$TAILOR/tools/caddy-hops/prove-hops.sh" 2>&1)" \
    || fail "0578: $TAILOR/tools/caddy-hops/prove-hops.sh could not list step 8's hop paths (HOPS_PATHS=1): $(tail -1 <<<"$HOP_LIST")"
  HOP_LIST="$(sed -n 's/^path //p' <<<"$HOP_LIST" | sort -u | tr '\n' ' ')"
  [[ -n "$HOP_LIST" ]] || fail "0578: $TAILOR/tools/caddy-hops/prove-hops.sh listed no hop paths (HOPS_PATHS=1): step 8's table can't be checked before the swap"
  MAPRC=0; MAPCHK="$(python3 - "$EXPORT/export.json" "$I/tailor.json" "${ROUTES[*]}" "$HOP_LIST" 2>&1 <<'PY'
import json, sys
try:
    c = json.load(open(sys.argv[1]))["content"]
    mods = set(json.load(open(sys.argv[2])).get("modules", []))
    if not isinstance(c.get("redirects"), list):
        raise ValueError(f"{sys.argv[1]} has no content.redirects list: an export without its map is refused, never read as an empty one")
    rmap = {r["old_path"].rstrip("/") or "/": r["new_path"] for r in c["redirects"]}
except Exception as e:  # fail closed, with the cause named
    print(f"could not check: {type(e).__name__}: {e}")
    sys.exit(2)
routes, hops = sys.argv[3].split(), sys.argv[4].split()
norm = lambda p: p.rstrip("/") or "/"
pages = c.get("pages", [])
byid = {p.get("id"): p for p in pages}
def serves(p):
    return bool(p.get("slug")) and p.get("status") == "published" and (p.get("page_mode") != "module" or p.get("module_key") in mods)
served = {"/"}
for p in pages:
    if not serves(p):
        continue
    parent = byid.get(p.get("parent_id")) if p.get("parent_id") is not None else None
    if p.get("parent_id") is None:
        served.add("/" + p["slug"])
    elif parent and parent.get("slug") and parent.get("parent_id") is None:
        served.add("/" + parent["slug"] + "/" + p["slug"])
bad = []
for r in routes:
    q = norm(r)
    if r != q:
        bad.append(f"ROUTES lists {r} as a 200, and the edge's slash rule answers it with a 301 to {q}: list {q}")
    elif q in rmap and q not in served:
        bad.append(f"ROUTES lists {r} as a 200, and the site's redirect map sends it to {rmap[q]} (a 301): take {r} out of ROUTES, or list {rmap[q]}")
for h in hops:
    q = norm(h)
    if q in rmap and q not in served:
        bad.append(f"step 8's hop table probes {q} and wants it to stay {q}, and the site's redirect map sends it to {rmap[q]}: the live table would count the site's hop as the edge's (0579)")
for b in bad:
    print("  " + b)
print(f"{len(routes)} route(s) and {len(hops)} hop path(s) clear of the site's {len(rmap)} redirect(s)" if not bad else f"{len(bad)} path(s) step 8 would fail on")
sys.exit(1 if bad else 0)
PY
)" || MAPRC=$?
  # SHIP=production reads the BUILD export's map (John, 2026-12-02): its date is printed, so a stale map shows (Rob).
  MAPSRC="export $(basename "$EXPORT")"
  [[ "$SHIP" != production ]] || MAPSRC="SHIP=production: the map is the build export's, exported $(jsonq "$EXPORT/export.json" 'd.get("exported_at") or "at an unrecorded time"' 2>/dev/null || echo "at an unrecorded time"); a redirect added on production since then is caught only at step 8"
  case "${MAPRC:-0}" in
    0) gate "0578: $(tail -1 <<<"$MAPCHK") · $MAPSRC · modules from tailor.json" ;;
    1) sed '$d' <<<"$MAPCHK" >&2
       fail "0578: $(tail -1 <<<"$MAPCHK") after the swap, by the redirect map in $EXPORT/export.json and tailor.json's modules ($(wc -w <<<"$HOP_LIST" | tr -d ' ') hop paths, ECOM=$ECOM; $MAPSRC) — nothing touched" ;;
    *) fail "0578: $(tail -1 <<<"${MAPCHK:-python3 exited $MAPRC with no output}") ($EXPORT/export.json, $I/tailor.json) — nothing touched" ;;
  esac
fi
# Tailor 0390 — has a run of THIS script ever completed for this site? A completed run leaves
# /srv/<slug>/.deploy-box-complete on the instance it put there; an OLD without one got there some other way (a legacy
# script, by hand), so every step past 1 is about to run on this site for the first time (2026-10-06: it was).
LAST_RUN="$(obox "cat /srv/$OLD/.deploy-box-complete 2>/dev/null || true" | head -1)"
FIRST_RUN=no; [[ -n "$LAST_RUN" ]] || FIRST_RUN=yes
[[ "$FIRST_RUN" == no || "$DRY" == 1 ]] || echo "  NOTE: FIRST RUN for $HOST — no completed run of this script put $OLD on $BOXNAME"
if [[ -n "$LOCAL" ]]; then curl -sf "$LOCAL/api/health" >/dev/null || fail "$LOCAL is not answering — PDP parity needs the local instance up"; fi
UA="tailor-deploy-box/$VERSION"
if [[ "$IMAGES" == local ]]; then
  # IDENTITY (0375 cold review): `.Id` is NOT comparable across machines — on the containerd image store (Docker
  # Desktop's default, and the boxes') it is the manifest/index digest, and a default buildx build adds a provenance
  # index on top. So each image carries a build label, org.tailor.build=<HEAD>.<UTC stamp>, written into its config at
  # build time: the box holds "the image built here" iff its tag carries the same label. Labels read the same on both
  # stores. `.Id` is shown for the record only.
  label_of() { docker image inspect -f '{{index .Config.Labels "org.tailor.build"}}' "$1" 2>/dev/null || true; }
  if ! step 2; then
    # Resuming after step 2 (--from >= 3): the images are already on the box — read them there, never rebuild to resume.
    BE_BUILD="$(box "docker image inspect -f '{{index .Config.Labels \"org.tailor.build\"}}' $BE_REF" || true)"
    FE_BUILD="$(box "docker image inspect -f '{{index .Config.Labels \"org.tailor.build\"}}' $FE_REF" || true)"
    BE_DIGEST="$(box "docker image inspect -f '{{.Id}}' $BE_REF" || true)"; FE_DIGEST="$(box "docker image inspect -f '{{.Id}}' $FE_REF" || true)"
    PLAT="on the box"
  else
    # The box's own platform, read from it (an arm64 workstation building for an x86_64 box builds amd64).
    case "$(box "uname -m")" in x86_64|amd64) PLAT=linux/amd64 ;; aarch64|arm64) PLAT=linux/arm64 ;; *) fail "cannot read the box's platform (uname -m)" ;; esac
    # Built from `git archive HEAD`, so nothing untracked or ignored in the working tree (node_modules, .env, a local
    # frontend/public file) reaches the image: it is the commit INSTANCE_REPO_SHA names, as the workflow's checkout is.
    # A DRY RUN BUILDS TOO (nothing reaches the box): the real run then reuses the tags instead of building again.
    local_image() {  # component ref → builds unless this tag exists for PLAT with this commit's build label
      local c="$1" ref="$2"
      if [[ "$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$ref" 2>/dev/null || true)" != "$PLAT" || "$(label_of "$ref")" != "$SHA".* ]]; then
        # umask 022 (Tailor 0394): the build context's modes must not depend on the operator's umask.
        [[ -d "$WORK/src" ]] || { mkdir -p "$WORK/src" && ( umask 022 && G -C "$I" archive "$SHA" | tar -x -C "$WORK/src" ); } || fail "git archive $SHA"
        echo "  building $c for $PLAT from ${SHA:0:12} (a cross-platform build is slow; the log is $WORK/build-$c.log)" >&2
        docker buildx build --platform "$PLAT" --provenance=false --sbom=false \
          --build-arg "TAILOR_BUILD_VERSION=$VERSION" --build-arg "TAILOR_BUILD_SHA=$SHA" \
          --label "org.tailor.build=$SHA.$(date -u +%Y%m%dT%H%M%SZ)" \
          -t "$ref" --load "$WORK/src/$c" > "$WORK/build-$c.log" 2>&1 || { tail -25 "$WORK/build-$c.log" >&2; fail "image build ($c) failed"; }
      fi
    }
    local_image backend "$BE_REF"; local_image frontend "$FE_REF"
    BE_BUILD="$(label_of "$BE_REF")"; FE_BUILD="$(label_of "$FE_REF")"
    BE_DIGEST="$(docker image inspect -f '{{.Id}}' "$BE_REF")"; FE_DIGEST="$(docker image inspect -f '{{.Id}}' "$FE_REF")"
  fi
  [[ "$BE_BUILD" == "$SHA".* && "$FE_BUILD" == "$SHA".* ]] || fail "the images' build labels are not this commit's (backend '$BE_BUILD', frontend '$FE_BUILD')"
  [[ "$BE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ && "$FE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "could not read the image IDs (got '$BE_DIGEST' / '$FE_DIGEST')"
fi
gate "$NEW @ ${SHA:0:12} · images ($IMAGES$([[ "$IMAGES" == local ]] && echo ", $PLAT")) ${BE_DIGEST:7:12} / ${FE_DIGEST:7:12} · $([[ "$MOVE" == 1 ]] && echo "MOVE onto $NEW_IP (empty, nothing on 443) from") box $OLDNAME serving $OLD ($([[ "$ECOM" == yes ]] && echo "$OLD_ENV, ")$HOST) · export $EXP_MEDIA media / $EXP_PAGES pages / $EXP_ALTS alterations, $EXP_FILES files · v$VERSION"

STEP_NOW=1; echo "==> 1. stage"
mkdir -p "$STAGE"; chmod 700 "$STAGE"
cp "$I/docker-compose.yml" "$STAGE/docker-compose.yml"
obox "cat /srv/$OLD/Caddyfile" > "$STAGE/Caddyfile.old"
# BACKLOG-0445 — OLD's running Caddyfile says whether this site sits behind the box's shared edge. Refused here, before
# anything reaches the box: what edge mode doesn't carry, and an edge that can't answer for this site today.
if grep -qF "$EDGE_MARK" "$STAGE/Caddyfile.old"; then
  EDGE_SITE=1
  [[ "$MOVE" == 0 ]] || fail "0445: $OLD is behind a shared edge, and a move between boxes is not carried in edge mode"
  ! grep -qE '^CLOUDFLARE_PROXY=yes' "$EDGE" || fail "0445: $OLD is behind a shared edge, which stays DNS-only (ADR-0051 condition 3): remove CLOUDFLARE_PROXY=yes from $EDGE"
  [[ -f "$SCRIPTS/lib/behind-edge.py" ]] || fail "0445: $TAILOR/scripts/lib/behind-edge.py is missing: the release can't rewrite the Caddyfile for the edge"
  box "test -x $EDGE_SH" || fail "0445: $OLD runs behind an edge, and $BOX has no $EDGE_SH"
  box "test -f /srv/$OLD/$EDGE_OVERRIDE && grep -qx '$EDGE_COMPOSE_FILE' /srv/$OLD/.env" \
    || fail "0445: /srv/$OLD has no $EDGE_OVERRIDE, or its .env has no $EDGE_COMPOSE_FILE line: edge mode isn't what provision-site.sh --edge left"
  # A resume past the swap finds OLD down by design and NEW carrying the route, as step 0's serving check does.
  if step 5; then
    # v1.1.6 review MINOR-2 (Orly): an AAAA record added after the first provision (a DNS host turning IPv6 on). Behind
    # the edge every IPv6 visitor arrives as the docker bridge gateway (BACKLOG-0497 item 5), so it is refused here as
    # provision-site.sh refuses it, from public DNS, failing closed. lib/public-dns.sh's reader, inline: this script
    # runs from its verified copy, which carries behind-edge.py alone of scripts/lib.
    command -v dig >/dev/null 2>&1 || fail "0497: dig is not installed; the edge's AAAA gate needs it"
    AAAA=""; aaaa_rc=9
    for aaaa_server in @1.1.1.1 @8.8.8.8; do
      aaaa_rc=0; aaaa_out="$(dig +short +time=3 +tries=1 AAAA "$HOST" "$aaaa_server" 2>/dev/null)" || aaaa_rc=$?
      [[ "$aaaa_rc" -ne 0 ]] || { AAAA="$(printf '%s\n' "$aaaa_out" | grep ':' | paste -sd' ' - || true)"; break; }
    done
    [[ "$aaaa_rc" -eq 0 ]] || fail "0497: could not read the AAAA record for $HOST (dig exit $aaaa_rc). An edge site may not have one (BACKLOG-0497 item 5), and no answer is not proof of none — nothing touched"
    [[ -z "$AAAA" ]] || fail "0497: $HOST has an AAAA record ($AAAA). Behind the edge every IPv6 visitor arrives as the docker bridge gateway: one client_ip, one rate-limit bucket (BACKLOG-0497 item 5). Remove the AAAA record, or carry IPv6 into the tailor-edge network first (Orly, Rob) — nothing touched"
    edge_gate "$OLD" || fail "0445: the edge must route $HOST to $OLD before the swap — nothing touched"
    box "grep -qE '^ *- *NET_RAW *$' /srv/$OLD/$EDGE_OVERRIDE" \
      || echo "  0497: /srv/$OLD/$EDGE_OVERRIDE predates cap_drop NET_RAW; $NEW's is written from Tailor v$VERSION's template, so NET_RAW goes with this deploy"
    # BACKLOG-0497 item 3: this script never writes /srv/_edge (one edge serves every site on the box). So it says when the
    # box's edge is not this release's, and how a fix there arrives: the release's files copied in, then edge.sh ensure,
    # which recreates the edge only on a changed definition (every site on the box drops for Caddy's start: John's go).
    EDGE_DRIFT=""
    EDGE_SUMS="$(box "cd /srv/_edge && sha256sum docker-compose.yml Caddyfile edge.sh" 2>/dev/null || true)"
    for f in docker-compose.yml Caddyfile edge.sh; do
      want="$(G -C "$TAILOR" show "v$VERSION:templates/edge/$f" 2>/dev/null | python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())' || true)"
      [[ "$(awk -v f="$f" '$2 == f {print $1}' <<<"$EDGE_SUMS")" == "$want" ]] || EDGE_DRIFT="$EDGE_DRIFT $f"
    done
    [[ -z "$EDGE_DRIFT" ]] || echo "  NOTE: 0497: the box's edge is not Tailor v$VERSION's (/srv/_edge:$EDGE_DRIFT). This deploy leaves it as it is. An edge fix reaches $BOXNAME only by (John's go, every site on the box restarts behind it for seconds): git -C $TAILOR archive v$VERSION templates/edge/docker-compose.yml templates/edge/Caddyfile templates/edge/edge.sh | ssh $BOX 'tar -x --strip-components=2 -C /srv/_edge' && ssh $BOX /srv/_edge/edge.sh ensure && ssh $BOX /srv/_edge/edge.sh check"
  else
    edge_gate "$NEW" || fail "0445: resuming past the swap, the edge must route $HOST to $NEW"
  fi
  # BACKLOG-0497 item 7: NEW's override is the release's template with this domain's alias, never OLD's file carried
  # forward. A fix to it (cap_drop NET_RAW, 2026-11-05) used to reach an edge site only by a hand re-write on the box;
  # now it rides the site's next deploy. The tag's blob, not the working tree: what was released is what is written.
  { G -C "$TAILOR" show "v$VERSION:templates/edge/site-override.yml" 2>/dev/null || true; } | sed "s/{{ALIAS}}/edge-${HOST//./-}/" > "$STAGE/$EDGE_OVERRIDE"
  grep -qE "^ +- +edge-${HOST//./-}$" "$STAGE/$EDGE_OVERRIDE" && grep -qE '^ *- *NET_RAW *$' "$STAGE/$EDGE_OVERRIDE" \
    || fail "0497: Tailor v$VERSION in $TAILOR has no templates/edge/site-override.yml with the alias and cap_drop NET_RAW: NEW's edge override can't be written"
  # Step 10 retires every /srv/<prefix>* but the live stack and its rollback. On a shared box that prefix must be this site's
  # alone: a neighbour under it would be stopped, or lose its database. Refused here, before the swap.
  # Compared exactly, not as a pattern: a dot in a domain is a wildcard to grep (Orly, 2026-11-09).
  FOREIGN="$(box "for d in /srv/${NEW%%-*}-*; do [ -d \"\$d\" ] || continue; v=\$(sed -n 's/^DOMAIN=//p' \"\$d/.env\" 2>/dev/null | tail -n1 | sed 's/[[:space:]]*#.*//; s/[[:space:]]*\$//' | tr -d '\"'); [ \"\$v\" = '$HOST' ] || echo \"\${d##*/}\"; done")" \
    || fail "0445: could not read this site's stacks on $BOX"
  [[ -z "$FOREIGN" ]] || fail "0445: /srv holds $(tr '\n' ' ' <<<"$FOREIGN")under the prefix ${NEW%%-*}- for another domain: step 10 would retire it. Give this site its own prefix"
fi
# Tailor BACKLOG-0229 — the box's Caddyfile is RENDERED, never carried. Input: this instance's own Caddyfile (the
# template at the tag being deployed) + this box's edge input ($EDGE: hosts, noindex hosts, www, the site's own
# redirects). Each template fix arrives with the tag; the old file is kept beside it for the diff below and the rollback.
python3 "$SCRIPTS/render-caddyfile.py" --base "$I/Caddyfile" --box "$EDGE" --out "$STAGE/Caddyfile" || fail "0229: render-caddyfile.py refused $EDGE"
if [[ "$EDGE_SITE" == 1 ]]; then
  # The rewrite refuses an uncommented www block: on a shared box the www redirect is the edge's (`edge.sh add --www`).
  python3 -I "$SCRIPTS/lib/behind-edge.py" --in "$STAGE/Caddyfile" --out "$STAGE/Caddyfile.edge" \
    || fail "0445: behind-edge.py refused the rendered Caddyfile (above): the rewrite takes the template's own site block, with no www block (WWW_REDIRECT=no in $EDGE: the www redirect is the edge's)"
  mv "$STAGE/Caddyfile.edge" "$STAGE/Caddyfile"
  # The edge routes one domain to this Caddy. Any other host it renders would go dark, found only after the swap.
  EDGE_HOSTS="$(grep -E '^http://' "$STAGE/Caddyfile" | tr -d '{,' | sed 's#http://##g' | xargs || true)"
  [[ "$EDGE_HOSTS" == "$HOST" ]] || fail "0445: the rendered Caddyfile serves '$EDGE_HOSTS', and the edge routes $HOST alone: SITE_HOSTS in $EDGE must be $HOST"
  diff -u "$STAGE/Caddyfile.old" "$STAGE/Caddyfile" | sed 's/^/  /' || true
else
python3 "$SCRIPTS/render-caddyfile.py" --base "$I/Caddyfile" --box "$EDGE" --diff "$STAGE/Caddyfile.old" | sed 's/^/  /' || true
fi
# What the render carries is the template's; these say which of the template's edge fixes it holds, for step 2/8.
TSLASH=no
grep -c '@trailing_slash {' "$STAGE/Caddyfile" >/dev/null && TSLASH=yes
# Tailor 0338 — the .env guard must be the regexp form that answers (`path *\.env*` matched nothing until v1.0.2).
grep -cF '@dotenv path_regexp' "$STAGE/Caddyfile" >/dev/null || fail "0338: the rendered Caddyfile's .env guard is not the path_regexp form — built before Tailor 1.0.3?"
# Tailor 0265 S1 — the filtered access log to /var/log/tailor/<host>/ (outlives the slug). Orly's write-time filter (O-2)
# is the gate: an instance whose compose mounts the log dir must render a Caddyfile that carries the filter, and no
# stdout or credential-logging access log. step 2 creates the directory before `up`; step 8 proves the canary is gone.
ACCESSLOG=no
if grep -c '/var/log/tailor/' "$STAGE/docker-compose.yml" >/dev/null; then
  [[ -f "$I/scripts/access-log.sh" ]] || fail "0265: the compose mounts /var/log/tailor but $I/scripts/access-log.sh is missing"
  # Orly O-2's whole write-time filter, line by line (DOD-3 2026-10-02: a missing `request>uri regexp` would put
  # reset tokens into the 90-day file before step 8's canary could say so).
  for need in "request>headers delete" "request>tls delete" "request>remote_port delete" "resp_headers delete" \
              "user_id delete" "request>uri regexp" "referer regexp" "log_append user_agent" "log_append referer" \
              "output file /var/log/tailor/access.log"; do
    grep -cF "$need" "$STAGE/Caddyfile" >/dev/null || fail "0265: the rendered Caddyfile has no \`$need\` — built before Tailor 0265 O-2?"
  done
  [[ "$(grep -cE 'log_credentials|output stdout' "$STAGE/Caddyfile" || true)" == 0 ]] || fail "0265: the rendered Caddyfile has a stdout or log_credentials log"
  ACCESSLOG=yes
  echo "  0265: filtered access log → /var/log/tailor/$HOST (outlives the slug), from the template"
fi
# Tailor 0267 — Caddy's runtime log filtered (global options) and the caddy container's json-file log capped.
RUNTIMELOG=no
if grep -c $'^\tlog runtime_errors {' "$STAGE/Caddyfile" >/dev/null; then
  [[ "$(grep -c $'^\tlog runtime_errors {' "$STAGE/Caddyfile")" == 1 ]] || fail "0267: the rendered Caddyfile has the runtime-log block more than once"
  grep -cF 'exclude http.log.error' "$STAGE/Caddyfile" >/dev/null || fail "0267: the rendered Caddyfile's runtime log does not exclude http.log.error"
  python3 - "$STAGE/Caddyfile" <<'PY' || fail "0267: the rendered runtime_errors log lacks the request filter (headers delete + uri regexp)"
import re, sys
s = open(sys.argv[1]).read()
blk = re.search(r"(?ms)^\tlog runtime_errors \{\n(.*?)^\t\}\n", s).group(1)
assert "include http.log.error" in blk and "request>headers delete" in blk and "request>uri regexp" in blk
PY
  python3 - "$STAGE/docker-compose.yml" <<'PY' || fail "0267: the new compose's caddy service has no json-file max-size 10m / max-file 3 cap"
import re, sys
s = open(sys.argv[1]).read()
caddy = re.search(r"(?ms)^  caddy:\n(.*?)(?=^  \S)", s).group(1)
assert re.search(r"(?m)^    logging:\n      driver: json-file\n      options:\n        max-size: \"10m\"\n        max-file: \"3\"$", caddy)
PY
  RUNTIMELOG=yes
  echo "  0267: filtered runtime error log + caddy json-file log capped 3 × 10m, from the template"
fi
# step 2 validates with the caddy image the NEW compose runs. A floating caddy:2-alpine on the box can be a v2.7
# that silently drops `mode` and rejects `log_append` (0265 C-4).
# DOD-3 L-3: it is interpolated into a sudo command on the box, so it must be ONE strict image reference.
CADDY_IMAGE="$(sed -n 's/^ *image: \(caddy:[^ ]*\).*/\1/p' "$STAGE/docker-compose.yml")"
[[ -n "$CADDY_IMAGE" ]] || fail "no caddy image in $STAGE/docker-compose.yml"
[[ "$CADDY_IMAGE" != *$'\n'* && "$CADDY_IMAGE" =~ ^caddy:[A-Za-z0-9._-]+(@sha256:[0-9a-f]{64})?$ ]] \
  || fail "the compose's caddy image is not one image reference caddy:<tag>[@sha256:<digest>] ('$(tr '\n' ' ' <<<"$CADDY_IMAGE")')"
N_REDIR="$(grep -c '^\s*redir' "$STAGE/Caddyfile" || true)"
# Tailor 0387 — every host the rendered Caddyfile serves over TLS (apex, aliases, www) must hold a certificate in the
# store NEW's Caddy starts on. 2026-10-06: NEW started on an empty ./caddy-data, Caddy began issuing at the swap, and
# Cloudflare answered 525 for about 20 minutes. The store is carried in step 5; here OLD's is READ (it is what will be
# carried), so a missing or expiring certificate is found while OLD still serves and nothing has been touched.
if [[ "$EDGE_SITE" == 1 ]]; then
  TLS_HOSTS="$HOST"   # 0445: the rewrite serves plain http, so there's no host to read from it; the edge holds this one
else
TLS_HOSTS="$(python3 "$SCRIPTS/tls-gate.py" hosts --caddyfile "$STAGE/Caddyfile" 2>&1)" || fail "0387: $TLS_HOSTS"
TLS_HOSTS="$(tr '\n' ' ' <<<"$TLS_HOSTS" | sed 's/ *$//')"
fi
if [[ "$EDGE_SITE" == 0 ]] && step 5; then
  OLDSTORE="$(obox "sudo -n python3 - store /srv/$OLD/caddy-data $TLS_HOSTS --min-days 7" < "$SCRIPTS/tls-gate.py" 2>&1)" || {
    grep -v '^TLS GATE FAIL' <<<"$OLDSTORE" >&2
    fail "0387: OLD's certificate store has no valid certificate for every host NEW serves ($(sed -n 's/^TLS GATE FAIL: //p' <<<"$OLDSTORE")) — nothing touched; renew it on $OLD (it is serving) or drop the host from $EDGE"; }
  echo "  0387: OLD's certificate store (read-only): $(tail -1 <<<"$OLDSTORE")"
fi
# WHERE the noindex applies — not just whether one exists. A host-scoped `X-Robots-Tag` must not be demanded of the
# apex (a false-negative gate with the new containers already up, 2026-09-21). NOINDEX_HOST is the matched host,
# `*` when the header is unscoped, empty when there is none.
NOINDEX_HOST="$(awk '$2=="host" && $1 ~ /^@/ {m[$1]=$3} /X-Robots-Tag/ { if ($1=="header" && $2 ~ /^@/) print (($2 in m) ? m[$2] : "?"); else print "*"; exit }' "$STAGE/Caddyfile")"
[[ "$NOINDEX_HOST" != "?" ]] || fail "Caddyfile: X-Robots-Tag is on a matcher with no \`@name host …\` line — inspect $STAGE"
# The www block: its own site, one permanent redirect to the apex, URI kept (T-0). Asserted in step 8 when present.
WWW_REDIR="$(awk -v h="$HOST" '($1=="www."h && $2=="{") || ($1=="http://www."h"," && $2=="https://www."h && $3=="{") {inblk=1} inblk && /redir .*permanent/ {print "yes"; exit} inblk && /^}/ {inblk=0}' "$STAGE/Caddyfile")"; WWW_REDIR="${WWW_REDIR:-no}"
# 0445: on a shared box the www route is the edge's, written by `edge.sh add --www` or not at all. Step 8 asserts what's there.
if [[ "$EDGE_SITE" == 1 ]]; then box "grep -qxF 'http://www.$HOST, https://www.$HOST {' /srv/_edge/sites/$HOST.caddy" && WWW_REDIR=yes; fi
# The new instance's .env goes up as the BASE, minus the LOCAL_* lines; the carry happens on the box (step 2).
grep -vE '^LOCAL_(WEB|PG)_PORT=' "$I/.env" > "$STAGE/.env.base"; chmod 600 "$STAGE/.env.base"
for k in SLUG DATABASE_URL POSTGRES_PASSWORD JWT_SECRET ADMIN_PASSWORD_HASH PUBLIC_TAILOR_VERSION; do grep -qE "^$k=." "$STAGE/.env.base" || fail "new .env lacks $k"; done
[[ "$(grep -E '^SLUG=' "$STAGE/.env.base" | cut -d= -f2)" == "$NEW" ]] || fail "new .env SLUG is not $NEW"
gate "staged in $STAGE: compose · Caddyfile ($HOST, $N_REDIR redir, noindex: $([[ -z "$NOINDEX_HOST" ]] && echo none || { [[ "$NOINDEX_HOST" == "*" ]] && echo "GLOBAL — the apex will not index" || echo "scoped to $NOINDEX_HOST"; }), www→apex redirect: $WWW_REDIR, TLS hosts: $TLS_HOSTS, file access log: $ACCESSLOG, filtered runtime log: $RUNTIMELOG) · .env.base ($(wc -l < "$STAGE/.env.base" | tr -d ' ') lines, LOCAL_* dropped)"

[[ -n "$ESP_FILE" ]] && CRED_LINE="ORIGIN_TUNNEL=$BOX:/srv/$NEW CRED=$([[ "$CREDENTIAL" == new ]] && echo "$SECRETS/prod-$NEW-admin.env" || echo '<the admin credential file>') ESP=$ESP_FILE $I/scripts/set-esp.sh"
if [[ "$DRY" == 1 ]]; then
  # Steps a box does not run (no ecom, no new credential, no carried sender, no ESP) are left out of the plan, not
  # listed as skipped: the plan is what WILL happen (AC-4).
  rm -f "$STAGE/.env.base"   # a dry run uploads nothing, so it keeps no copy of the instance's secrets (0320 O-1)
  TLSPLAN="carry /srv/$OLD/caddy-data → /srv/$NEW/caddy-data (owner + modes) → NEW's store holds every TLS host, > 7 days → throwaway: NEW's Caddy (no network) on a copy of the carried store answers a verified handshake per host → "
  [[ "$EDGE_SITE" == 0 ]] || TLSPLAN="no certificate carry (the edge holds $HOST's) → "
  cat <<PLAN | awk 'NR == 1 || NF'

DRY RUN — nothing touched on $BOX. The plan from here:
$([[ "$FIRST_RUN" == yes ]] && echo "FIRST RUN for $HOST: no completed run of this script put $OLD on $BOXNAME (no /srv/$OLD/.deploy-box-complete) — every step past 1 runs on this site for the first time" || echo "  last completed run on this site: $LAST_RUN")
$([[ "$MOVE" == 1 ]] && echo "  MOVE (0443): the site is down from OLD's Caddy stop to the DNS flip; the export crosses this workstation's link (the build export was $(du -sh "$EXPORT" 2>/dev/null | cut -f1)) — time the window by it.")
$([[ "$MOVE" == 1 ]] && echo "  MOVE (0443): OLD $OLD on $OLD_IP → NEW $NEW on $NEW_IP. Read on $OLD_IP: services, carry keys, DOMAIN, version $OLD_VERSION, the certificate store, the Caddyfile. $NEW_IP: no /srv/$NEW, nothing on 443.")
  2. ssh: sudo mkdir -p /srv/$NEW && chown deploy; scp compose Caddyfile scripts/ .env.base; on the box: .env = .env.base
     + [${CARRY[*]}] from /srv/$OLD/.env$([[ "$MOVE" == 1 ]] && echo " (on $OLD_IP: the carry lines go box → box over one ssh pipe into /srv/$NEW/.env.carry, 0600, removed once .env is assembled)")$([[ " ${CARRY[*]} " == *" APP_BASE_URL "* ]] || echo " + APP_BASE_URL=ORIGIN") + INSTANCE_REPO_SHA=$SHA + BACKEND_IMAGE@${BE_DIGEST:0:19}… + FRONTEND_IMAGE@${FE_DIGEST:0:19}…; 0600
     $([[ "$IMAGES" == local ]] && echo "images (BUILT HERE by this dry run; the real run reuses them): docker save | ssh docker load, $BE_REF + $FE_REF; the box's org.tailor.build labels == ${BE_BUILD#*.} / ${FE_BUILD#*.}; ")$([[ "$ACCESSLOG" == yes ]] && echo "scripts/access-log.sh setup $HOST (root:tailor-logs 2750, before up); ")docker compose config --quiet; caddy validate; docker compose pull$([[ "$IMAGES" == local ]] && echo " (caddy + postgres only)")
$([[ "$ECOM" == yes ]] && echo "  3. ./scripts/set-authnet-env.sh $OLD_ENV  (stack down: rewrites AUTHNET_ENV + the four CSP lines from csp-env.json)")
  4. $([[ "$SHIP" == instance ]] && echo "scp $EXPORT → /tmp/export-in-$NEW; counts on the box == $EXP_MEDIA/$EXP_PAGES/$EXP_ALTS, $EXP_FILES files" || echo "SHIP=production: nothing uploaded — step 5 exports $OLD on the box with its Caddy stopped")
  5. $([[ "$ACCESSLOG" == yes ]] && echo "count /var/log/tailor/$HOST lines (AC-5); ")$([[ "$SHIP" == instance ]] && echo "$OLD caddy stop → $TLSPLAN$OLD's export == $(basename "$BUILD_SOURCE") (compare_exports identical, else caddy back up, stop)" || echo "$OLD caddy stop → ${TLSPLAN}export on the box$([[ "$ECOM" == yes ]] && echo " (orders · lines · reviews · consents counted)")") → audit trail (0312) → cd /srv/$OLD && docker compose down  →  cd /srv/$NEW && docker compose up -d backend (postgres, migrate, backend: no Caddy, N-1)  →  migrate Exited (0), backend healthy  →  importer --replace$([[ ${#FEATURE_TAGS[@]} -gt 0 ]] && echo "  →  FEATURE_TAGS flagged (${FEATURE_TAGS[*]}, 0403)")  →  baseline  →  counts$([[ "$ACCESSLOG" == yes ]] && echo "  →  crontab: ONE traffic catch-up line, for /srv/$NEW (0265)  →  first catch-up")  →  docker compose up -d (frontend + Caddy, after the baseline)  →  live TLS on the box's 127.0.0.1:443 per host (0388)
$([[ "$EDGE_SITE" == 1 ]] && echo "  EDGE (0445): $OLD runs behind the box's shared edge: the Caddyfile rewritten by behind-edge.py · $EDGE_OVERRIDE written from Tailor v$VERSION's templates/edge/site-override.yml (alias edge-${HOST//./-}, cap_drop NET_RAW) and COMPOSE_FILE set · the route: the alias leaves with $OLD and arrives with $NEW · edge.sh check and $NEW's Caddy read after the swap; a rollback brings the alias back to $OLD and reads it again")
$([[ "$CREDENTIAL" == new ]] && echo "  6. set-admin-password.sh → $SECRETS/prod-$NEW-admin.env  (must not exist yet)")
$([[ "$EMAILV" == yes ]] && echo "  7. core.email_verify --to $EMAIL_VERIFY_TO")
  8. $SITE: ${#ROUTES[@]} routes 200 · /workbench 302 · noindex $([[ -z "$NOINDEX_HOST" ]] && echo ABSENT || { [[ "$NOINDEX_HOST" == "*" ]] && echo GLOBAL || echo "on $NOINDEX_HOST only + apex clean"; })$([[ "$WWW_REDIR" == yes ]] && echo " · www→apex 30x") · health v$VERSION$([[ "$ECOM" == yes ]] && echo "/$OLD_ENV · CSP · ItemList $ECOM_ITEMLIST · PDP parity vs ${LOCAL:-(skipped)}") · no dev host · .env guard answers (0338) · own-origin POST 405, foreign 400 (0402)$([[ ${#FEATURE_TAGS[@]} -gt 0 ]] && echo " · feature tags ${FEATURE_TAGS[*]} flagged after the import, before the baseline; served on, one post each renders the feature template (0403)")$([[ -n "$SITE_CHECK" ]] && echo " · site check bad ≤ $SITE_CHECK_MAX_BAD") · live hop table (0229: every entry point ≤ 1 hop, noindex scoped)$([[ "$ACCESSLOG" == yes ]] && echo " · access log: probe logged, canary filtered, 0640, backend reads it and cannot write it, nobody else can read it")$([[ "$RUNTIMELOG" == yes ]] && echo " · runtime log: caddy's json-file cap 10m × 3, a dead-upstream canary in a throwaway caddy (no network) is 0 in its docker logs")
$([[ "$MOVE" == 1 ]] && echo "  5 (MOVE). on $OLD_IP: caddy stop → caddy-data$([[ "$ACCESSLOG" == yes ]] && echo " + /var/log/tailor/$HOST") tar → $NEW_IP (root, owners + modes, digest-compared) → export on $OLD_IP → one archive to $NEW_IP, sha256 both ends → $OLD down on $OLD_IP. NEW up on $NEW_IP as below.
  8 (MOVE). first: on $NEW_IP, health v$VERSION/${SHA:0:7} + home + ${#ROUTES[@]} routes over --resolve $HOST:443:127.0.0.1; then WAIT ≤ ${DNS_WAIT}s for a person to point $HOST$([[ "$WWW_REDIR" == yes ]] && echo " + www") at $NEW_IP, until $SITE/api/health answers commit ${SHA:0:7}; then the gates below. A timeout is a step-8 failure (0389 decides).")
$([[ "$MOVE" == 1 ]] && echo "  10. retire: nothing on $NEW_IP (it holds only $NEW); $OLD_IP keeps $OLD stopped as the rollback — its retirement is OWED (a person's, after the rollback window)" || echo "  10. retire (OPS-4): scripts/retire-box-stacks.sh $BOX $NEW $OLD → /srv holds exactly $NEW + $OLD; older stacks, their volumes, images$([[ -n "$SECRETS" ]] && echo " and prod-<slug>-admin.env") removed")
$([[ -n "$CRED_LINE" ]] && echo "  9. OWED (John, from the workstation): $CRED_LINE")
$(grep -qE '^CLOUDFLARE_PROXY=yes' "$EDGE" 2>/dev/null && echo "  9b. CHANGES THE HOST FIREWALL: origin-firewall.sh install-unit /srv/$NEW (80/443 from Cloudflare only, a boot unit) → through Cloudflare 200 · the backend's own outbound HTTPS · direct to the origin refused · 127.0.0.1:443 200; the first two off → the rules come off again (0444)")
$([[ "$BLOG" == yes ]] && echo "  9c. the blog's covers rendered on $NEW before anyone asks (0486: modules.blog.backend.warm; a miss never fails the release)")
PLAN
  # Tailor 0390 — a green dry run proves steps 0 and 1. On 2026-10-06 it read as a green deploy, and the go was given on
  # it; the swap and TLS had never been exercised on that site. So the plan ends with what it did NOT test.
  cat <<NOT_TESTED | awk 'NR == 1 || NF'

NOT TESTED by this dry run — it only read $BOXNAME and printed the plan; each line runs for the first time on the real run:
  · step 2: the upload to /srv/$NEW, the .env assembled from /srv/$OLD/.env, compose config, caddy validate, the image $([[ "$IMAGES" == local ]] && echo "load" || echo "pull")
  · $([[ "$SHIP" == production ]] && echo "the box export of $OLD with its Caddy stopped (what ships)" || echo "the identity gate: $OLD's export (Caddy stopped) == $(basename "$BUILD_SOURCE")")
  · the swap: $OLD's Caddy stop, $OLD down, $NEW up (step 5)
$([[ "$MOVE" == 1 ]] && echo "  · the move (0443): every OLD_BOX → BOX transfer (the carry lines, caddy-data, the access-log history, the export), the origin check on $NEW_IP, the DNS wait and the person's flip, and a rollback's origin proof on $OLD_IP")
  · $([[ "$EDGE_SITE" == 1 ]] && echo "edge mode (0445): $NEW joining the edge's network under the alias, the live handshake through the edge, the route read after the swap; this dry run read the route as it is today" || echo "the certificate carry and TLS: the copy into /srv/$NEW/caddy-data, the throwaway handshake on it, the live handshake after the swap (0387, 0388; this dry run read $OLD's store only)")
  · migrations on production data, and the import (--replace) with its counts
  · $([[ "$CREDENTIAL" == new ]] && echo "the credential: set-admin-password.sh → $SECRETS/prod-$NEW-admin.env (step 6)" || echo "the credential: CREDENTIAL=none — the imported production admin hash; nothing here signs in with it")
$([[ "$EMAILV" == yes ]] && echo "  · the carried sender: core.email_verify (step 7)")
  · the public gates on $SITE (step 8)
  · retire (step 10)
NOT_TESTED
  exit 0
fi

if step 2; then
STEP_NOW=2; echo "==> 2. box: /srv/$NEW"
box "sudo mkdir -p /srv/$NEW && sudo chown deploy:deploy /srv/$NEW && chmod 750 /srv/$NEW"
S2_FILES=("$STAGE/docker-compose.yml" "$STAGE/Caddyfile"); [[ "$EDGE_SITE" == 0 ]] || S2_FILES+=("$STAGE/$EDGE_OVERRIDE")   # 0497 item 7
scp -q "${SSH_OPTS[@]}" "${S2_FILES[@]}" "$BOX:/srv/$NEW/"
scp -q -r "${SSH_OPTS[@]}" "$SCRIPTS" "$BOX:/srv/$NEW/scripts"   # the verified copies (N-7 b); /srv/NEW/scripts is new (step 2 refuses an existing /srv/NEW)
scp -q "${SSH_OPTS[@]}" "$STAGE/.env.base" "$BOX:/srv/$NEW/.env.base"
rm -f "$STAGE/.env.base"   # the instance's own secrets: on the box now, so not left in a folder beside the repo (0320 O-1)
if [[ "$IMAGES" == local ]]; then
  # 0375: the images go straight to the box (no registry), and the box must hold the very image IDs built in step 0.
  boxlabel() { box "docker image inspect -f '{{index .Config.Labels \"org.tailor.build\"}}' $1 2>/dev/null" || true; }
  for pair in "backend $BE_REF $BE_BUILD" "frontend $FE_REF $FE_BUILD"; do
    read -r c ref build <<<"$pair"
    if [[ "$(boxlabel "$ref")" != "$build" ]]; then
      docker save "$ref" | gzip -1 | box "gunzip | docker load" >/dev/null || fail "could not send the $c image to $BOX"
    fi
    [[ "$(boxlabel "$ref")" == "$build" ]] || fail "the box's $c image is not build $build (the one built here from ${SHA:0:12})"
  done
fi
# Assemble .env ON THE BOX: base + carried lines (file → file, no value passes through this shell) + pins.
# APP_BASE_URL builds the password-reset link and has an EMPTY default: carried when CARRY names it, else ORIGIN.
OLDENVF="/srv/$OLD/.env"
if [[ "$MOVE" == 1 ]]; then
  # BACKLOG-0443: OLD's .env is on OLD_BOX. Only the CARRY lines travel, OLD_BOX → BOX over one ssh pipe into a 0600 file
  # beside NEW's (the keys are [A-Z][A-Z0-9_]*, checked at box.conf). The values pass through this process's pipe and
  # nowhere else: never a variable, a file or the terminal here. The file goes once .env is assembled.
  CARRY_RE="^($(tr ' ' '|' <<<"${CARRY[*]}"))="
  MOVE_CLEAN_NEW="/srv/$NEW/.env.carry"   # gone on any exit (M2); the assembly below removes it on success
  pipe_boxes "grep -E '$CARRY_RE' /srv/$OLD/.env" "umask 077; cat > /srv/$NEW/.env.carry" \
    || fail "0443: the carry lines did not travel $OLD_IP → $NEW_IP"
  OLDENVF="/srv/$NEW/.env.carry"
fi
box "set -e; cd /srv/$NEW; umask 077
[ '$MOVE' = 0 ] || trap 'rm -f /srv/$NEW/.env.carry' EXIT
[ '$EDGE_SITE' = 0 ] || { test -s /srv/$NEW/$EDGE_OVERRIDE; grep -q '^COMPOSE_FILE=' .env.base && sed -i '/^COMPOSE_FILE=/d' .env.base; echo '$EDGE_COMPOSE_FILE' >> .env.base; }
python3 - '$OLDENVF' '$SHA' '$BE_REF' '$FE_REF' ${CARRY[*]} <<'PY'
import sys
oldf, sha, be, fe, *carry = sys.argv[1:]
base = open('.env.base').read().rstrip('\n').split('\n')
oldenv = {}
for line in open(oldf):
    line = line.rstrip('\n')
    if '=' in line and not line.startswith('#'):
        k, v = line.split('=', 1); oldenv[k] = v
derive_base_url = 'APP_BASE_URL' not in carry
out = []
for line in base:
    k = line.split('=', 1)[0] if '=' in line and not line.startswith('#') else None
    if k in carry:
        out.append(f'{k}={oldenv[k]}'); carry.remove(k)
    elif k in ('INSTANCE_REPO_SHA', 'BACKEND_IMAGE', 'FRONTEND_IMAGE') or (k == 'APP_BASE_URL' and derive_base_url):
        continue
    else:
        out.append(line)
for k in carry:                       # carried keys the new .env did not have a line for
    out.append(f'{k}={oldenv[k]}')
if derive_base_url:
    out.append(f'APP_BASE_URL={oldenv[\"ORIGIN\"]}')
out += [f'INSTANCE_REPO_SHA={sha}',
        f'BACKEND_IMAGE={be}',
        f'FRONTEND_IMAGE={fe}']
open('.env', 'w').write('\n'.join(out) + '\n')
PY
chmod 600 .env; rm -f .env.base
for k in ${CARRY[*]} APP_BASE_URL INSTANCE_REPO_SHA BACKEND_IMAGE FRONTEND_IMAGE SLUG DATABASE_URL JWT_SECRET; do
  [ \"\$(grep -c \"^\$k=.\" .env)\" = 1 ] || { echo \"assembled .env: \$k not exactly once\" >&2; exit 1; }; done
for k in ${CARRY[*]}; do
  [ \"\$(grep \"^\$k=\" .env)\" = \"\$(grep \"^\$k=\" $OLDENVF)\" ] || { echo \"assembled .env: \$k differs from /srv/$OLD\" >&2; exit 1; }; done
rm -f /srv/$NEW/.env.carry
grep -q '^LOCAL_' .env && { echo 'LOCAL_* leaked into the box .env' >&2; exit 1; }
[ \"\$(sed -n 's/^APP_BASE_URL=//p' .env)\" = \"\$(sed -n 's/^ORIGIN=//p' .env)\" ] || { echo 'APP_BASE_URL is not ORIGIN: reset emails would link nowhere' >&2; exit 1; }
[ '$EDGE_SITE' = 0 ] || [ \"\$(grep -cx '$EDGE_COMPOSE_FILE' .env)\" = 1 ] || { echo 'edge: COMPOSE_FILE is not in the assembled .env exactly once' >&2; exit 1; }
[ '$ACCESSLOG' = no ] || ./scripts/access-log.sh setup '$HOST' >/dev/null
[ \"\$(tr -cd '\r' < .env | wc -c)\" = 0 ] || { echo 'CRLF in .env' >&2; exit 1; }
docker compose config --quiet
docker run --rm -v /srv/$NEW/Caddyfile:/etc/caddy/Caddyfile:ro $CADDY_IMAGE caddy validate --config /etc/caddy/Caddyfile >/dev/null
if [ '$IMAGES' = local ]; then
  imgs=\$(docker compose config --images) || { echo 'docker compose config --images failed' >&2; exit 1; }
  for img in \$(printf '%s\\n' \"\$imgs\" | grep -v '^tailor-local/' | sort -u); do docker pull -q \"\$img\" >/dev/null; done
else
  docker compose pull --quiet
fi
echo \"env lines: \$(wc -l < .env)\""
MOVE_CLEAN_NEW=""
gate "/srv/$NEW: .env assembled (carry ${#CARRY[@]} keys == $OLD$([[ "$MOVE" == 1 ]] && echo " on $OLD_IP, box → box"), APP_BASE_URL = ORIGIN, pins appended, 0600) · compose config OK · Caddyfile valid · images $([[ "$IMAGES" == local ]] && echo "loaded (build labels == step 0's), caddy + postgres pulled" || echo pulled)$([[ "$ACCESSLOG" == yes ]] && echo " · /var/log/tailor/$HOST ready (root:tailor-logs 2750)")"
fi

if step 3 && [[ "$ECOM" == yes ]]; then
STEP_NOW=3; echo "==> 3. gateway environment = $OLD_ENV, one input"
box "cd /srv/$NEW && ./scripts/set-authnet-env.sh $OLD_ENV" | grep -v '^$' | sed 's/^/  /'
box "cd /srv/$NEW && grep -q '^AUTHNET_ENV=$OLD_ENV\$' .env" || fail "AUTHNET_ENV did not take"
# Every source the module table lists for this environment is on its CSP_MODULE_* line — read on the box, from the
# box's own files (scripts/csp-env.json is the one input the scaffold shipped, 0183). Not two hosts typed here.
CSP_N="$(box "cd /srv/$NEW && python3 - $OLD_ENV" <<'PY'
import json, sys
env = sys.argv[1]
lines = dict(l.rstrip("\n").split("=", 1) for l in open(".env") if l.startswith("CSP_MODULE_") and "=" in l)
n, missing = 0, []
for mod in json.load(open("scripts/csp-env.json"))["modules"].values():
    for directive, sources in mod.get(env, {}).items():
        var = "CSP_MODULE_" + directive.upper().replace("-", "_")
        for src in sources:
            n += 1
            if src not in lines.get(var, "").split():
                missing.append(f"{var} lacks {src}")
if missing or n == 0:
    sys.exit("; ".join(missing) or f"csp-env.json lists nothing for {env}")
print(n)
PY
)" || fail "the CSP lines on /srv/$NEW do not hold the module table's $OLD_ENV sources: $CSP_N"
gate "AUTHNET_ENV=$OLD_ENV and the CSP lines derived from csp-env.json — all $CSP_N $OLD_ENV source(s) present (keys untouched)"
fi

if step 4; then
STEP_NOW=4; echo "==> 4. export → box"
if [[ "$SHIP" == production ]]; then
  box "rm -rf /tmp/export-in-$NEW /tmp/export-in-$NEW.tgz"
  gate "SHIP=production: nothing uploaded — step 5 exports $OLD on the box with its Caddy stopped, then swaps"
else
# One archive, checksummed, retried — not `scp -r`. 2026-09-30: `scp -r` of ~330 files died mid-copy with
# "Connection reset by peer" and left a partial directory. A single file either arrives whole (sha256 equal on both
# ends) or is sent again; keepalives stop an idle-looking link being cut.
COPYFILE_DISABLE=1 tar -C "$EXPORT" -czf "$WORK/export-in.tgz" .
SUM="$(shasum -a 256 "$WORK/export-in.tgz" | awk '{print $1}')"
box "rm -rf /tmp/export-in-$NEW /tmp/export-in-$NEW.tgz"
for try in 1 2 3 4 5; do
  scp -q "${SSH_OPTS[@]}" -o ServerAliveInterval=15 -o ServerAliveCountMax=8 -o ConnectTimeout=15 \
    "$WORK/export-in.tgz" "$BOX:/tmp/export-in-$NEW.tgz" \
    && [[ "$(box "sha256sum /tmp/export-in-$NEW.tgz" | awk '{print $1}')" == "$SUM" ]] && break
  echo "  export upload attempt $try did not arrive whole; retrying in 10s"; sleep 10
  [[ $try == 5 ]] && fail "export upload failed 5 times (sha256 $SUM never matched on the box)"
done
# DOD-3 L-7: unpacked 0600/0700 (umask 077): the export (hashes, orders, PII) is no one's but deploy's in the box's /tmp.
box "umask 077; mkdir -p /tmp/export-in-$NEW && tar -xzf /tmp/export-in-$NEW.tgz -C /tmp/export-in-$NEW && rm -f /tmp/export-in-$NEW.tgz"
rm -f "$WORK/export-in.tgz"
COUNTS="$(box "cd /tmp/export-in-$NEW && python3 -c \"import json; d=json.load(open('export.json')); c=d['content']; print(len(c['media']), len(c['pages']), len(c['alterations']))\"; find /tmp/export-in-$NEW -type f | wc -l")"
[[ "$COUNTS" == "$(printf '%s %s %s\n%s' "$EXP_MEDIA" "$EXP_PAGES" "$EXP_ALTS" "$EXP_FILES")" ]] || fail "export counts on the box ($COUNTS) ≠ local ($EXP_MEDIA $EXP_PAGES $EXP_ALTS / $EXP_FILES)"
gate "export on the box: $EXP_MEDIA / $EXP_PAGES / $EXP_ALTS, $EXP_FILES files — matched"
fi
fi

if step 5; then
STEP_NOW=5; echo "==> 5. SWAP $OLD → $NEW (old volume kept: the rollback)"
if [[ "$ACCESSLOG" == yes ]]; then
  # 0265 AC-5: the lines already in the file log (live + rolled) before the swap; step 8 proves none were lost.
  obox "zcat -f /var/log/tailor/$HOST/access*.log* 2>/dev/null | wc -l" | tr -d ' ' > "$WORK/al-before"
  echo "  0265: $(cat "$WORK/al-before") access line(s) on disk before the swap"
fi
# Stop the old Caddy first: no public request reaches the old backend after this line, so nothing can be written
# between what step 5 reads and the swap. If anything fails before `down`, Caddy is started again and the old stack
# serves exactly as before.
CADDY_STOPPED=1   # armed BEFORE the stop: a stop that half-happens is restarted too
obox "cd /srv/$OLD && docker compose stop caddy" 2>&1 | tail -1 | sed 's/^/  /'
# Tailor 0387 — the certificate store moves with the site: OLD's ./caddy-data (mounted at /data) is copied to NEW's
# BEFORE NEW's Caddy first starts, as root (cp -a: owner and modes kept, proved file by file), with OLD's Caddy stopped
# so no renewal is mid-write. Then the gate: NEW's store holds a certificate for every TLS host, valid > 7 days, or the
# swap is refused here and OLD's Caddy starts again.
if [[ "$EDGE_SITE" == 1 ]]; then
  echo "  0445: no certificate store to carry: the edge holds $HOST's certificate, and its route follows NEW's alias"
else
if [[ "$MOVE" == 1 ]]; then
  # BACKLOG-0443: the store crosses boxes as one root tar (owners by name, modes kept), and is proved the same on both ends:
  # a digest of every path's owner, group and mode and of every file's bytes. The keys inside never touch a disk here.
  pipe_boxes "sudo -n tar -C /srv/$OLD -cpf - caddy-data" "sudo -n rm -rf /srv/$NEW/caddy-data && sudo -n tar -C /srv/$NEW -xpf -" \
    || { restart_old; fail "0443: $OLD's certificate store did not travel $OLD_IP → $NEW_IP — nothing swapped (the Caddy line above says whether $OLD serves)"; }
  A="$(tree_digest oldbox "/srv/$OLD/caddy-data")"; B="$(tree_digest box "/srv/$NEW/caddy-data")"
  N="$(box "sudo -n find /srv/$NEW/caddy-data -type f | wc -l" | tr -d ' ' || true)"
  [[ -n "$A" && "$A" == "$B" ]] || { restart_old; fail "0443: the certificate store on $NEW_IP is not $OLD_IP's (tree digest ${A:0:12} ≠ ${B:0:12}) — nothing swapped"; }
  CARRY_OUT="carry OK: $N file(s), $OLD_IP → $NEW_IP, tree digest ${A:0:12} on both"
else
CARRY_OUT="$(box "sudo -n python3 - carry /srv/$OLD/caddy-data /srv/$NEW/caddy-data" < "$SCRIPTS/tls-gate.py" 2>&1)" \
  || { restart_old; fail "0387: could not carry $OLD's certificate store into $NEW ($(sed -n 's/^TLS GATE FAIL: //p' <<<"$CARRY_OUT")) — nothing swapped (the Caddy line above says whether $OLD serves)"; }
fi
if [[ "$MOVE" == 1 && "$ACCESSLOG" == yes ]]; then
  # BACKLOG-0443 (0265 AC-5): the access-log history outlives the slug, so it moves with the site. OLD's Caddy is stopped:
  # nothing writes it now. Step 2's access-log.sh setup made the directory on BOX; the files land beside it, by name.
  # H1 (cold review): counted again NOW, OLD's Caddy stopped — a request between the first count and the stop is history
  # too. The frozen count is what step 8's AC-5 compares against; the copy is proved by tree digest (owners, modes, bytes).
  obox "zcat -f /var/log/tailor/$HOST/access*.log* 2>/dev/null | wc -l" | tr -d ' ' > "$WORK/al-before"
  pipe_boxes "sudo -n tar -C /var/log/tailor -cpf - $HOST" "sudo -n tar -C /var/log/tailor -xpf -" \
    || { restart_old; fail "0443: the access-log history did not travel $OLD_IP → $NEW_IP — nothing swapped"; }
  A="$(tree_digest oldbox "/var/log/tailor/$HOST")"; B="$(tree_digest box "/var/log/tailor/$HOST")"
  [[ -n "$A" && "$A" == "$B" ]] || { restart_old; fail "0443: the access-log history on $NEW_IP is not $OLD_IP's (tree digest ${A:0:12} ≠ ${B:0:12}) — nothing swapped"; }
  echo "  0443: access-log history carried: $(cat "$WORK/al-before") line(s) (OLD's Caddy stopped), $OLD_IP → $NEW_IP, tree digest ${A:0:12} on both"
fi
STORE_OUT="$(box "sudo -n python3 - store /srv/$NEW/caddy-data $TLS_HOSTS --min-days 7" < "$SCRIPTS/tls-gate.py" 2>&1)" || {
  grep -v '^TLS GATE FAIL' <<<"$STORE_OUT" >&2; restart_old
  fail "0387: NEW's certificate store does not hold a valid certificate for every host ($(sed -n 's/^TLS GATE FAIL: //p' <<<"$STORE_OUT")) — nothing swapped (the Caddy line above says whether $OLD serves)"; }
gate "0387: certificate store carried (${CARRY_OUT#carry OK: }) · NEW's $(tail -1 <<<"$STORE_OUT")"
# Tailor 0388 — TLS proved before OLD goes down. NEW and OLD both bind the box's 443, so NEW cannot answer there yet.
# Instead NEW's own Caddy (the pinned image, the rendered Caddyfile) runs in a container with NO network on a COPY of
# the carried store: no host port, no ACME request leaves the box, nothing is written back to NEW's store. A probe in
# its network namespace (this instance's backend image, trusting the box's CA bundle) needs a verified handshake with
# SNI = each host. The live handshake on the box's own 443 is the first check after the swap, below.
TW_OUT="$(box "sudo -n python3 /srv/$NEW/scripts/tls-gate.py throwaway --caddyfile /srv/$NEW/Caddyfile --caddy-image $CADDY_IMAGE --probe-image $BE_REF --store /srv/$NEW/caddy-data --cafile /etc/ssl/certs/ca-certificates.crt $TLS_HOSTS" 2>&1)" || {
  grep -v '^TLS GATE FAIL' <<<"$TW_OUT" >&2; restart_old
  fail "0388: NEW's Caddy does not serve valid TLS on the carried store ($(sed -n 's/^TLS GATE FAIL: //p' <<<"$TW_OUT")) — nothing swapped (the Caddy line above says whether $OLD serves)"; }
gate "0388: $(tail -1 <<<"$TW_OUT")"
fi
IMP_PAGES="$EXP_PAGES"; IMP_MEDIA="$EXP_MEDIA"; IMP_ALTS="$EXP_ALTS"
if [[ "$SHIP" == production ]]; then
  # 2026-09-30: an order landed between a workstation export and the swap an hour later. Taking the export
  # HERE closes the window instead of detecting it: export inside the old backend, copy it out with `docker cp … -`
  # (lands deploy-owned), unpacked 0600/0700 (DOD-3 L-7); step 5 makes the container's copy readable to the importer.
  T="/tmp/ship-$NEW.tgz"
  if [[ "$MOVE" == 1 ]]; then
    # BACKLOG-0443: exported on OLD_BOX (OLD's Caddy stopped, as on one box), then ONE archive OLD_BOX → BOX through this
    # process's pipe, sha256-compared on both ends and retried, as step 4's upload is (2026-09-30: a multi-file copy died
    # mid-way). Unpacked 0600/0700 on BOX; OLD_BOX's copy goes once it has arrived whole.
    OT="/tmp/move-$NEW.tgz"; MOVE_CLEAN_OLD="$OT"; MOVE_CLEAN_NEW="/tmp/export-in-$NEW.tgz"   # both go on any exit (M2)
    MSUM="$(oldbox "set -e; cd /srv/$OLD; umask 077; docker compose exec -T backend python -m core.portability.export --out $T --tar >/dev/null </dev/null; \
docker cp \$(docker compose ps -q backend):$T - | tar -xOf - > $OT; docker compose exec -T backend rm -f $T </dev/null; test -s $OT; sha256sum $OT" | awk '{print $1}')" || MSUM=""
    [[ "$MSUM" =~ ^[0-9a-f]{64}$ ]] || { restart_old; fail "0443: the export of $OLD on $OLD_IP failed — nothing swapped (the Caddy line above says whether $OLD serves)"; }
    for try in 1 2 3 4 5; do
      pipe_boxes "cat $OT" "umask 077; cat > /tmp/export-in-$NEW.tgz" \
        && [[ "$(box "sha256sum /tmp/export-in-$NEW.tgz" | awk '{print $1}')" == "$MSUM" ]] && break
      [[ $try == 5 ]] && { restart_old; fail "0443: the export did not arrive whole on $NEW_IP in 5 tries (sha256 ${MSUM:0:12}) — nothing swapped"; }
      echo "  0443: export transfer attempt $try did not arrive whole; retrying in 10s"; sleep 10
    done
    MOVE_CLEAN_NEW="/tmp/export-in-$NEW /tmp/export-in-$NEW.tgz"   # a half-unpacked export goes too (re-review)
    box "umask 077; rm -rf /tmp/export-in-$NEW; mkdir -p /tmp/export-in-$NEW; tar -xzf /tmp/export-in-$NEW.tgz -C /tmp/export-in-$NEW; rm -f /tmp/export-in-$NEW.tgz" \
      || { restart_old; fail "0443: the export could not be unpacked on $NEW_IP — nothing swapped"; }
    oldbox "rm -f $OT" && MOVE_CLEAN_OLD="" || echo "  NOTE: 0443: $OT is still on $OLD_IP (0600) — on_exit tries again"
    MOVE_CLEAN_NEW="/tmp/export-in-$NEW"   # the unpacked export: the import removes it; any earlier exit does (M2)
    echo "  0443: export $OLD_IP → $NEW_IP, sha256 ${MSUM:0:12} on both ends"
  elif ! box "set -e; cd /srv/$OLD; umask 077; docker compose exec -T backend python -m core.portability.export --out $T --tar >/dev/null </dev/null; \
      docker cp \$(docker compose ps -q backend):$T - | tar -xOf - > /tmp/export-in-$NEW.tgz; \
      docker compose exec -T backend rm -f $T </dev/null; umask 077; rm -rf /tmp/export-in-$NEW; mkdir -p /tmp/export-in-$NEW; \
      tar -xzf /tmp/export-in-$NEW.tgz -C /tmp/export-in-$NEW; rm -f /tmp/export-in-$NEW.tgz"; then
    restart_old
    fail "the box export from $OLD failed — nothing swapped (the Caddy line above says whether $OLD serves)"
  fi
  read -r IMP_MEDIA IMP_PAGES IMP_ALTS BOX_VIS <<<"$(box "python3 - /tmp/export-in-$NEW/export.json" <<'PY2'
import json, sys
d = json.load(open(sys.argv[1])); c = d["content"]; m = d.get("modules", {}); e, em = m.get("ecom", {}), m.get("email", {})
print(len(c["media"]), len(c["pages"]), len(c["alterations"]),
      f'{len(e.get("transactions", []))}·{len(e.get("transaction_lines", []))}·{len(c.get("feed_review_submissions", []))}·{len(em.get("consent", []))}')
PY2
)"
  [[ -n "$IMP_PAGES" && "$IMP_PAGES" -gt 0 ]] || { restart_old; fail "box export unreadable — nothing swapped (the Caddy line above says whether $OLD serves)"; }
  echo "  box export of $OLD (Caddy stopped): $IMP_MEDIA media / $IMP_PAGES pages / $IMP_ALTS alterations · orders·lines·reviews·consents $BOX_VIS"
  [[ "$IMP_MEDIA $IMP_PAGES $IMP_ALTS" == "$EXP_MEDIA $EXP_PAGES $EXP_ALTS" ]] \
    && echo "  content counts == the build export's" \
    || echo "  NOTE: content counts differ from the build export ($EXP_MEDIA / $EXP_PAGES / $EXP_ALTS) — production was edited since; the box export is what ships, and step 8's checks will say if it matters"
else
  # SHIP=instance: what ships is THIS instance's export, so production must not have moved since the export it was
  # built from — `--replace` would erase anything written there since (an order, a sign-up, an edit). The check runs
  # with the old Caddy stopped; a difference restarts it and stops here with nothing swapped (jh.com, 2026-10-02).
  obox "cd /srv/$OLD && docker compose exec -T backend sh -c 'python -m core.portability.export --out /tmp/pf-$NEW >/dev/null && cat /tmp/pf-$NEW/export.json; rm -rf /tmp/pf-$NEW' </dev/null" > "$WORK/prod-now.json" \
    || { restart_old; fail "pre-flight export of $OLD failed — nothing swapped (the Caddy line above says whether $OLD serves)"; }
  # Which table, row and field moved is printed; the VALUES are not (Orly, 0320 O-2): a production diff can be a
  # password hash, an email or an address, and a terminal or a tool result is no place for one.
  if ! python3 "$TAILOR/tools/portability/compare_exports.py" "$BUILD_SOURCE/export.json" "$WORK/prod-now.json" > "$WORK/prod-compare.txt" 2>&1; then
    # awk reads its whole input and stops printing at 30: no early-closing reader, so no SIGPIPE under pipefail.
    awk '!/^[[:space:]]+(source|rebuild):/ && n < 30 {print "  " $0; n++}' "$WORK/prod-compare.txt"
    restart_old; fail "production changed since $(basename "$BUILD_SOURCE") — nothing swapped (the Caddy line above says whether $OLD serves); carry the change into $NEW, re-export, re-ship"
  fi
  echo "  production == the build source: $(head -1 "$WORK/prod-compare.txt")"
fi
# Tailor 0312. From Tailor 1.0.1 the export carries the audit trail and the importer MERGES it. An OLD instance before
# 1.0.1 exports no `audit_log`, and the new site would start with an empty trail. So while $OLD is still up, its trail is
# dumped here (box file → box file, 0600, never through this shell) and merged into $NEW after the import, insert-only.
AUDIT_COLS="id, occurred_at, action, actor, actor_ip, target_type, target_id, tenant, request_id, detail"
AUDIT_CARRY=no
if [[ "$SHIP" == instance ]] || ! box "python3 -c 'import json,sys; sys.exit(0 if \"audit_log\" in json.load(open(\"/tmp/export-in-$NEW/export.json\"))[\"content\"] else 1)'"; then
  [[ "$MOVE" == 0 ]] || { restart_old; fail "0443 (0312): the export from $OLD carries no audit trail, and a move cannot dump it across boxes — nothing swapped"; }
  AUDIT_SRC="$(box "bash -s -- $OLD $NEW '$AUDIT_COLS'" <<'AUDIT_DUMP'
set -euo pipefail
cd "/srv/$1"
umask 077
# stdin is /dev/null on BOTH execs: this script arrives on the stdin of bash -s, and docker compose exec reads
# stdin, so the first exec swallowed the rest of the script and the count never ran (2026-10-02).
docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v ON_ERROR_STOP=1 -c '\\copy (select $3 from audit_log order by occurred_at) TO STDOUT WITH (FORMAT csv, HEADER true)'" </dev/null > "/tmp/audit-carry-$2.csv"
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "select count(*) from audit_log"' </dev/null
AUDIT_DUMP
)" || { restart_old; fail "0312: could not dump $OLD's audit trail — nothing swapped (the Caddy line above says whether $OLD serves)"; }
  AUDIT_SRC="$(grep -E '^[0-9]+$' <<<"$AUDIT_SRC" | tail -1 || true)"
  [[ -n "$AUDIT_SRC" ]] || { restart_old; fail "0312: $OLD's audit row count never came back — nothing swapped (the Caddy line above says whether $OLD serves)"; }
  AUDIT_CARRY=yes
  echo "  0312: $AUDIT_SRC audit row(s) dumped from $OLD's database to carry$([[ "$SHIP" == production ]] && echo " (the export carries no audit trail: $OLD predates Tailor 1.0.1)")"
fi
# Tailor 0389 — the swap record (WRITES_FP), written while OLD still serves: if it cannot be written, nothing is swapped
# (DOD-3: a missing record read as "unknown" left the site down when a rollback was trivially safe).
swap_record swapping "v$VERSION" "$REL_SHA" || { restart_old; fail "0389: could not write the swap record on /srv/$NEW — nothing swapped (the Caddy line above says whether $OLD serves)"; }
obox "cd /srv/$OLD && docker compose down" 2>&1 | tail -1 | sed 's/^/  /'
CADDY_STOPPED=0; SWAPPED=1   # OLD is down: from here a failure rolls back (no write) or prints the rollback (on_exit)
# DOD-3 N-1 — NEW starts WITHOUT its Caddy. `up -d backend` starts the backend and what it depends on (postgres, then
# migrate, which must exit 0): no Caddy and no frontend, so no public request can reach NEW until step h below, after the
# baseline. Every failure from here to there is write-free by construction, and the write check says so (none: NEW's
# Caddy has never started), so it rolls back by itself. The importer reaches the backend by `docker compose exec`.
o="$(box "cd /srv/$NEW && docker compose up -d backend" 2>&1)" \
  || fail "N-1: NEW's postgres, migrate and backend did not come up ($(tail -1 <<<"$o")) — docker compose logs migrate backend on the box; NEW's Caddy never started"
tail -1 <<<"$o" | sed 's/^/  /'
MIG=""; for _ in $(seq 1 60); do
  MIG="$(box "cd /srv/$NEW && docker compose ps -a --format '{{.Service}} {{.Status}}' | grep '^migrate ' || true")"
  [[ "$MIG" == *Exited* ]] && break; sleep 3; done
[[ "$MIG" == *"Exited (0)"* ]] || fail "migrate: ${MIG:-never exited} — docker compose logs migrate on the box"
# Healthy, as Caddy's depends_on would have waited for: "unhealthy" is final (Docker does not restart it), a crash loop
# never reads healthy, and either stops here with NEW's Caddy never started.
BH=""; for _ in $(seq 1 60); do
  BH="$(box "cd /srv/$NEW && docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' \$(docker compose ps -q backend)" 2>/dev/null || true)"
  [[ "$BH" == "running healthy" || "$BH" == *unhealthy* ]] && break; sleep 3; done
[[ "$BH" == "running healthy" ]] || fail "N-1: NEW's backend did not turn healthy (${BH:-no backend container}) — docker compose logs backend on the box; NEW's Caddy never started"
# D-3: the migrated, empty schema's fingerprint goes with `swapped`. "No write" then means "NEW still holds exactly
# this", not "the record says swapped" — a NEW finished forward by hand is no longer mistaken for an empty one.
swap_record migrated || true
HEADS="$(box "cd /srv/$NEW && docker compose logs migrate 2>/dev/null | grep -oE '(email|ecom)[0-9]+|[0-9]{4}_[0-9]{4}' | sort -u | tr '\n' ' '")"
# The host copy is 0600/0700 (L-7) and `docker cp` lands it root-owned in the container, so inside the backend container
# — and only there — it is made readable to the importer's user.
box "cd /srv/$NEW && docker cp /tmp/export-in-$NEW \$(docker compose ps -q backend):/tmp/export-in && docker compose exec -T -u root backend chmod -R a+rX /tmp/export-in </dev/null"
# D-5: `importing` while the importer runs (a stop then reads as unknown); its exit 0 is followed AT ONCE by the
# baseline, before the count gates, so a gate that fails after the import compares against what the import wrote.
swap_record importing || true
box "cd /srv/$NEW && docker compose exec -T backend python -m core.portability.importer --from /tmp/export-in --replace </dev/null" > "$WORK/import.log" 2>&1 \
  || { cat "$WORK/import.log" >&2; swap_record import-failed || true; fail "importer exited non-zero"; }
# Tailor 0403 — the feature tags, flagged INSIDE the import: after the importer, before the baseline, while NEW's Caddy
# has never started. The export comes from OLD, which predates the flag (or carries it unset), so without this every
# feature post would serve the plain template from the swap until someone flagged it by hand, and that hand write would
# make any rollback John's (OPS-5). Here it is part of what the import wrote: a failure still reads "no write" and
# rolls back by itself. Every named tag must exist and end up flagged, or the deploy stops (a typo is not a no-op).
FT_LINE=""
if [[ ${#FEATURE_TAGS[@]} -gt 0 ]]; then
  # The slugs are [a-z0-9-]+ (checked at box.conf), passed as arguments and quoted into the SQL by the box-side script.
  FT_OUT="$(box "bash -s -- $NEW ${FEATURE_TAGS[*]}" <<'FEATURE_FLAG'
set -euo pipefail
cd "/srv/$1"; shift
list=""; for t in "$@"; do list="$list${list:+,}'$t'"; done
docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v ON_ERROR_STOP=1 -At \
  -c \"update tags set feature_layout = true where slug in ($list)\" \
  -c \"select count(*) from tags where slug in ($list) and feature_layout\"" </dev/null
FEATURE_FLAG
)" || { echo "$FT_OUT" >&2; fail "0403: could not flag FEATURE_TAGS on $NEW (needs Tailor 1.0.9, migration 0064) — NEW's Caddy never started"; }
  FT_N="$(grep -E '^[0-9]+$' <<<"$FT_OUT" | tail -1 || true)"
  [[ "$FT_N" == "${#FEATURE_TAGS[@]}" ]] || fail "0403: ${FT_N:-0} of ${#FEATURE_TAGS[@]} FEATURE_TAGS (${FEATURE_TAGS[*]}) are flagged on $NEW — a named tag does not exist; NEW's Caddy never started"
  FT_LINE=" · feature tags flagged: ${FEATURE_TAGS[*]}"
fi
baseline_new "the moment the importer exited 0$([[ -n "$FT_LINE" ]] && echo " and the feature tags were flagged")"
grep -E '^(imported|  DATA STEP|  (pages|media_bytes|alterations:applied|users):)' "$WORK/import.log" | sed 's/^/  /'
grep -qE "^  pages: $IMP_PAGES\$" "$WORK/import.log" || fail "importer did not report pages: $IMP_PAGES"
grep -qE "^  media_bytes: $IMP_MEDIA\$" "$WORK/import.log" || fail "importer did not report media_bytes: $IMP_MEDIA"
grep -qE "^  alterations:applied: $IMP_ALTS\$" "$WORK/import.log" || fail "importer did not report alterations:applied: $IMP_ALTS"
[[ "$(grep -c 'CARRIED BUT NOT APPLIED' "$WORK/import.log" || true)" == 0 ]] || fail "importer: CARRIED BUT NOT APPLIED"
box "rm -rf /tmp/export-in-$NEW /tmp/export-in-$NEW.tgz"; MOVE_CLEAN_NEW=""
gate "swapped: migrate Exited (0) [$HEADS] · imported pages $IMP_PAGES / media $IMP_MEDIA / alterations $IMP_ALTS$FT_LINE"
if [[ "$AUDIT_CARRY" == yes ]]; then
  # The carry (0312): merged by id, insert-only, the same rule the 1.0.1 importer applies to a trail that travels.
  AUDIT_IN="$(box "bash -s -- $NEW '$AUDIT_COLS'" <<'AUDIT_MERGE'
set -euo pipefail
cd "/srv/$1"
docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v ON_ERROR_STOP=1 -At \
  -c 'create temp table audit_carry (like audit_log)' \
  -c '\\copy audit_carry ($2) FROM pstdin WITH (FORMAT csv, HEADER true)' \
  -c 'insert into audit_log select * from audit_carry on conflict (id) do nothing' \
  -c 'select count(*) from audit_carry c join audit_log a on a.id = c.id'" < "/tmp/audit-carry-$1.csv"
rm -f "/tmp/audit-carry-$1.csv"
AUDIT_MERGE
)" || fail "0312: the audit carry into $NEW failed — the site is up on $NEW; its trail is short (rollback keeps $OLD's)"
  AUDIT_IN="$(grep -E '^[0-9]+$' <<<"$AUDIT_IN" | tail -1 || true)"
  [[ "$AUDIT_IN" == "$AUDIT_SRC" ]] || fail "0312: $AUDIT_IN of $AUDIT_SRC audit row(s) from $OLD are in $NEW"
  gate "0312: audit trail carried — all $AUDIT_IN row(s) from $OLD are in $NEW"
else
  grep -qE '^  audit_log: [0-9]+$' "$WORK/import.log" || { grep -E 'audit_log' "$WORK/import.log" >&2; fail "0312: the export carries an audit trail but the importer did not merge it"; }
  echo "  0312: $(grep -E '^  audit_log' "$WORK/import.log" | tr '\n' ' ')"
fi
# Tailor 0265 — the Traffic Ledger's daily catch-up. Every catch-up line is replaced by ONE for $NEW (a rollback
# re-points it — see the rollback line at the end); the first catch-up runs now. On a shared box only this site's lines go:
# a neighbour's is its own (0445, ADR-0051 condition 4).
if [[ "$ACCESSLOG" == yes ]]; then
  CRON_LINE="17 4 * * * cd /srv/$NEW && docker compose exec -T backend python -m core.traffic.ingest --catch-up >> /srv/$NEW/.traffic-catchup.log 2>&1"
  if [[ "$EDGE_SITE" == 1 ]]; then
    box "( crontab -l 2>/dev/null | grep -vE '/srv/($OLD|$NEW) .*core\.traffic\.ingest --catch-up'; echo '$CRON_LINE' ) | crontab -" || fail "0265: could not install the traffic catch-up crontab line"
    [[ "$(box "crontab -l | grep -cE '/srv/($OLD|$NEW) .*core\.traffic\.ingest --catch-up'")" == 1 ]] && box "crontab -l | grep -qF 'cd /srv/$NEW && '" \
      || fail "0265: the crontab does not hold exactly one catch-up line for this site, for /srv/$NEW"
  else
  box "( crontab -l 2>/dev/null | grep -v 'core.traffic.ingest --catch-up'; echo '$CRON_LINE' ) | crontab -" || fail "0265: could not install the traffic catch-up crontab line"
  [[ "$(box "crontab -l | grep -c 'core.traffic.ingest --catch-up'")" == 1 ]] && box "crontab -l | grep -qF 'cd /srv/$NEW && '" \
    || fail "0265: the crontab does not hold exactly one catch-up line, for /srv/$NEW"
  fi
  TI="$(box "cd /srv/$NEW && docker compose exec -T backend python -m core.traffic.ingest --catch-up </dev/null" 2>&1 | tail -1)" || fail "0265: the first catch-up failed: $TI"
  [[ "$TI" == *"state="* ]] || fail "0265: the first catch-up said nothing about its state: $TI"
  gate "traffic: daily catch-up 04:17 UTC for /srv/$NEW (one line) · first run: ${TI#traffic ingest: }"
fi
# DOD-3 N-1 (h) — only now NEW's frontend and Caddy: the baseline exists, so from the first public request on, the write
# check compares against it. Caddy starts on the store carried in b (0387). Then Tailor 0388's live check: NEW's Caddy
# answers a verified handshake for every host on the box's own 127.0.0.1:443, never through Cloudflare.
NEW_CADDY_UP=1   # from here NEW's Caddy may be serving: an unknown hold answer is treated as held (0404)
box "cd /srv/$NEW && docker compose up -d" 2>&1 | tail -1 | sed 's/^/  /'
LIVE_TLS="$(box "python3 - probe 127.0.0.1 443 $TLS_HOSTS --wait 90" < "$SCRIPTS/tls-gate.py" 2>&1)" || {
  grep -v '^TLS GATE FAIL' <<<"$LIVE_TLS" >&2
  fail "0388: NEW does not serve valid TLS on the box's 127.0.0.1:443 ($(sed -n 's/^TLS GATE FAIL: //p' <<<"$LIVE_TLS"))"; }
gate "0388: live TLS on the box's 127.0.0.1:443 — $(tail -1 <<<"$LIVE_TLS") · NEW's Caddy started after the baseline (N-1)"
[[ "$EDGE_SITE" == 0 ]] || edge_gate "$NEW" || fail "0445: the edge does not route $HOST to $NEW alone"
fi

if step 6 && [[ "$CREDENTIAL" == new ]]; then
STEP_NOW=6; echo "==> 6. admin credential → $SECRETS/prod-$NEW-admin.env"
CREDF="$SECRETS/prod-$NEW-admin.env"; [[ ! -e "$CREDF" ]] || fail "$CREDF already exists — never overwrite a credential file; move it aside on purpose"
CRED_WRITTEN=1   # armed before the write: a file half-written by a failed step 6 is this run's too
( umask 077; ssh -t "${SSH_OPTS[@]}" -o ServerAliveInterval=10 -o ServerAliveCountMax=6 "$BOX" "cd /srv/$NEW && ./scripts/set-admin-password.sh" < /dev/null > "$CREDF" 2>"$WORK/set-admin.err" ) || { grep -v Pseudo-terminal "$WORK/set-admin.err" >&2; fail "set-admin-password.sh failed"; }
grep -c 'VERIFY: ok' "$CREDF" >/dev/null || fail "no 'VERIFY: ok' in the credential output"
# The script's stdout is a boxed "STORE THIS NOW" block. A credential file is KEY=VALUE and nothing else
# (2026-09-21: a "key names only" cut on the raw block printed the production password).
# Normalise in place, in python, reading and writing the file — nothing to stdout, ever.
python3 - "$CREDF" <<'PY' || fail "could not normalise the credential file to KEY=VALUE"
import re, sys, os
f = sys.argv[1]; raw = open(f).read()
email = re.search(r'^\s*email\s+(\S+)\s*$', raw, re.M); pw = re.search(r'^\s*password\s+(\S+)\s*$', raw, re.M)
if not (email and pw): sys.exit(1)
tmp = f + ".tmp"; fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, f"ADMIN_EMAIL={email.group(1)}\nADMIN_PASSWORD={pw.group(1)}\n".encode()); os.close(fd); os.replace(tmp, f)
PY
[[ "$(grep -c '^ADMIN_EMAIL=' "$CREDF")" == 1 && "$(grep -c '^ADMIN_PASSWORD=' "$CREDF")" == 1 ]] || fail "credential file is not KEY=VALUE"
gate "admin credential written as KEY=VALUE (0600, never printed): $CREDF"
# No new baseline (DOD-3 D-1): the write check reads the admin row without the two columns this step writes, so the
# import's baseline still holds, and an order taken since the import — or since the swap, on a resume — stays a write.
fi

if step 7 && [[ "$EMAILV" == yes ]]; then
STEP_NOW=7; echo "==> 7. email"
# The OK line is followed by "Acceptance is not delivery — go confirm…": grep the whole output, not the last line.
box "cd /srv/$NEW && docker compose exec -T backend python -m core.email_verify --to '$EMAIL_VERIFY_TO' </dev/null" > "$WORK/email.log" 2>&1 || true
grep -c 'EMAIL VERIFY OK' "$WORK/email.log" >/dev/null || { cat "$WORK/email.log" >&2; fail "email_verify not OK"; }
gate "email_verify OK from the carried sender"
fi

if step 8; then
STEP_NOW=8; echo "==> 8. public gates on $SITE"
if [[ "$MOVE" == 1 ]]; then
  # BACKLOG-0443 (a) — the origin first, from NEW's box itself: HOST resolved to 127.0.0.1, so the box's own Caddy, its
  # carried certificate and NEW's backend answer, whatever the DNS says. Nothing here goes through Cloudflare.
  OH="$(box "curl -s -A '$UA' --resolve '$HOST:443:127.0.0.1' 'https://$HOST/api/health'" || true)"
  OWANT="$VERSION $SHA"; [[ "$ECOM" == yes ]] && OWANT="$VERSION $OLD_ENV $SHA"
  OGOT="$(python3 -c "import json,sys; d=json.loads(sys.argv[1]); print(*([d['version']] + ([d['payment_env']] if sys.argv[2]=='yes' else []) + [d['commit_sha']]))" "$OH" "$ECOM" 2>/dev/null || true)"
  [[ "$OGOT" == "$OWANT" ]] || fail "0443: NEW's origin on $NEW_IP answers health '${OH:0:160}', want $OWANT — before any DNS change"
  for p in / "${ROUTES[@]}"; do
    code="$(box "curl -s -A '$UA' -o /dev/null -w '%{http_code}' --resolve '$HOST:443:127.0.0.1' 'https://$HOST$p'" || true)"
    [[ "$code" == 200 ]] || fail "0443: NEW's origin on $NEW_IP: $p → $code — before any DNS change"
  done
  gate "0443: NEW's origin on $NEW_IP serves $HOST — health v$VERSION/${SHA:0:7}, home + ${#ROUTES[@]} route(s) 200 (from the box, --resolve 127.0.0.1)"
  # (b) — the one step that is a person's: the DNS. The run waits for the PUBLIC host to answer with NEW's commit.
  cat <<FLIP

  ===> NOW (a person, DNS): point $HOST$([[ "$WWW_REDIR" == yes ]] && echo " and www.$HOST") at $NEW_IP (Cloudflare: the A record$([[ "$WWW_REDIR" == yes ]] && echo "s"), proxied).
       Until then the site answers 5xx: $OLD's Caddy is stopped on $OLD_IP. Waiting up to ${DNS_WAIT}s for $SITE/api/health to answer ${SHA:0:7}.
       Not flipped in time: the run stops. It rolls back by itself only if the public host still does not answer from $NEW
       and no write reached $NEW (0389); if the public host answers from $NEW by then, $NEW keeps serving and the choice is John's.

FLIP
  DEADLINE=$(( $(date +%s) + DNS_WAIT )); LASTN=0
  while [[ "$(date +%s)" -lt "$DEADLINE" ]]; do
    PH="$(curl -s -m 10 -A "$UA" "$SITE/api/health" || true)"
    if [[ "$(python3 -c "import json,sys; print(json.loads(sys.argv[1]).get('commit_sha',''))" "$PH" 2>/dev/null || true)" == "$SHA" ]]; then
      # M3: with a www host, www must be flipped too: only NEW can answer it now (OLD is down), with its permanent redirect.
      [[ "$WWW_REDIR" != yes ]] && { FLIPPED=yes; break; }
      W="$(curl -s -m 10 -A "$UA" -o /dev/null -w '%{http_code}' "https://www.$HOST/tailor-check-www" || true)"
      [[ "$W" == 301 || "$W" == 308 ]] && { FLIPPED=yes; break; }
    fi
    N=$(( ($(date +%s) - DEADLINE + DNS_WAIT) / 60 )); [[ "$N" -gt "$LASTN" ]] && { LASTN=$N; echo "  … waiting for the DNS flip (${N} min)"; }
    sleep 10
  done
  [[ "$FLIPPED" == yes ]] || fail "0443: $SITE did not answer from $NEW within ${DNS_WAIT}s — the DNS was not pointed at $NEW_IP"
  gate "0443: $SITE$([[ "$WWW_REDIR" == yes ]] && echo " and www.$HOST") answer from $NEW on $NEW_IP (commit ${SHA:0:7}) — the DNS points at the new box"
fi
# Every request names itself. Behind Cloudflare's proxy a client signature on its Browser Integrity Check list (urllib's
# "Python-urllib/3.x" was) answers 403 "error code: 1010" (0339); curl's own UA passes, and so does this one.
for _ in $(seq 1 40); do curl -sf -A "$UA" -o /dev/null "$SITE/api/health" && break; sleep 3; done   # first ACME issuance on a new caddy volume
H="$(curl -s -A "$UA" "$SITE/api/health")"
if [[ "$ECOM" == yes ]]; then
  [[ "$(python3 -c "import json,sys; d=json.loads(sys.argv[1]); print(d['version'], d['payment_env'], d['commit_sha'])" "$H")" == "$VERSION $OLD_ENV $SHA" ]] || fail "health $H ≠ v$VERSION / $OLD_ENV / $SHA"
else
  [[ "$(python3 -c "import json,sys; d=json.loads(sys.argv[1]); print(d['version'], d['commit_sha'])" "$H")" == "$VERSION $SHA" ]] || fail "health $H ≠ v$VERSION / $SHA"
fi
for p in "${ROUTES[@]}"; do
  code="$(curl -s -A "$UA" -o /dev/null -w '%{http_code}' "$SITE$p")"; [[ "$code" == 200 ]] || fail "$p → $code"; done
[[ "$(curl -s -A "$UA" -o /dev/null -w '%{http_code}' "$SITE/workbench")" == 302 ]] || fail "/workbench not 302"
HDRPATH=/; [[ "$ECOM" == yes ]] && HDRPATH=/shop
HDR="$(curl -sI -A "$UA" "$SITE$HDRPATH")"
# noindex, where the Caddyfile says it is — and NOT where it says it isn't. Three shapes (stage computed which):
#   `*`      the whole site is noindex (a rebuild host): the apex must serve it.
#   a host   only that alias is noindex: the apex must serve NONE, the alias must serve it.
#   empty    nothing is noindex: the apex must serve none.
case "$NOINDEX_HOST" in
  '*') grep -ic 'x-robots-tag: noindex' <<<"$HDR" >/dev/null || fail "noindex expected on $HOST (Caddyfile is global) but not served" ;;
  '')  ! grep -ic 'x-robots-tag' <<<"$HDR" >/dev/null || fail "$HOST serves X-Robots-Tag but the Caddyfile has none" ;;
  *)   ! grep -ic 'x-robots-tag' <<<"$HDR" >/dev/null || fail "$HOST serves X-Robots-Tag — the noindex is meant for $NOINDEX_HOST only; the apex would drop out of the index"
       AHDR="$(curl -sI -A "$UA" "https://$NOINDEX_HOST/" || true)"
       grep -ic 'x-robots-tag: noindex' <<<"$AHDR" >/dev/null || fail "$NOINDEX_HOST does not serve noindex (the alias would be indexed as a duplicate)" ;;
esac
if [[ "$WWW_REDIR" == yes ]]; then
  loc="$(curl -s -A "$UA" -o /dev/null -w '%{http_code} %{redirect_url}' "https://www.$HOST/tailor-check-www")"
  [[ "$loc" == "308 https://$HOST/tailor-check-www" || "$loc" == "301 https://$HOST/tailor-check-www" ]] || fail "www.$HOST → apex: got '$loc', want a permanent redirect with the URI kept"
fi
if [[ "$TSLASH" == yes ]]; then
  # 0222 / 0223 over the wire: one hop each, URI kept.
  loc="$(curl -s -A "$UA" -o /dev/null -w '%{http_code} %{redirect_url}' "$SITE/tailor-check-slash/")"
  [[ "$loc" == "301 $SITE/tailor-check-slash" ]] || fail "0222: $SITE/tailor-check-slash/ → got '$loc', want '301 $SITE/tailor-check-slash'"
  if [[ "$EDGE_SITE" == 0 || "$WWW_REDIR" == yes ]]; then
    loc="$(curl -s -A "$UA" -o /dev/null -w '%{http_code} %{redirect_url}' "http://www.$HOST/tailor-check-www")"
    [[ "$loc" == "301 $SITE/tailor-check-www" || "$loc" == "308 $SITE/tailor-check-www" ]] || fail "0223: http://www.$HOST → got '$loc', want ONE permanent hop to $SITE/tailor-check-www"
  fi
  [[ "$(curl -s -A "$UA" -o /dev/null -w '%{http_code}' "$SITE/api/health/")" != "301" ]] || fail "0222: /api/ must not be slash-redirected"
fi
CSPLINE=""
if [[ "$ECOM" == yes ]]; then
  # The served header carries every source the module table lists for this environment, directive by directive.
  CSP="$(grep -i '^content-security-policy' <<<"$HDR" || true)"
  python3 - "$SCRIPTS/csp-env.json" "$OLD_ENV" "$CSP" <<'PY' || fail "the served CSP on $SITE/shop lacks the module table's $OLD_ENV sources (above)"
import json, sys
table, env, header = sys.argv[1], sys.argv[2], sys.argv[3].split(":", 1)[-1]
served = {}
for part in header.split(";"):
    words = part.split()
    if words:
        served[words[0].lower()] = set(words[1:])
missing = [f"{d} {s}" for mod in json.load(open(table))["modules"].values()
           for d, srcs in mod.get(env, {}).items() for s in srcs if s not in served.get(d, set())]
if missing or not served:
    sys.exit("served CSP lacks: " + (", ".join(missing) or "the whole header"))
PY
  curl -s -A "$UA" "$SITE/shop" | grep -c "\"numberOfItems\":$ECOM_ITEMLIST" >/dev/null || fail "/shop ItemList numberOfItems ≠ $ECOM_ITEMLIST"
  CSPLINE=" · CSP $OLD_ENV · ItemList $ECOM_ITEMLIST"
fi
# No page may carry a DEV HOST (Madi's U-1, 2026-09-24): a hand edit pasted `http://localhost:8627/api/media/…` into a
# page; on the local instance it loaded, on the apex the browser blocks it. Every sitemap URL, served — `grep -c …
# >/dev/null`, never `-q`, under pipefail.
# Nor a PLACEHOLDER video id (0393 review): the demo films' ids are TLR-DEMO-…, TLR-SHRT-…, TLR-REEL-…, each ending in a
# character no real YouTube id can end in; one on a served page is an example block that shipped. Home + every URL.
PLACEHOLDER_RE='TLR-(DEMO|SHRT|REEL)-'
DEVHOST=""; PLACEHOLDER=""; NURL=0
for u in "$SITE/" $(curl -s -A "$UA" "$SITE/sitemap.xml" | grep -oE '<loc>[^<]+' | sed 's/<loc>//' || true); do
  [[ "$u" == "$SITE/" ]] || NURL=$((NURL + 1))
  body="$(curl -s -A "$UA" "$u" || true)"
  grep -cE 'https?://(localhost|127\.0\.0\.1)([:/"]|$)' <<<"$body" >/dev/null && DEVHOST="$DEVHOST $u"
  grep -cE "$PLACEHOLDER_RE" <<<"$body" >/dev/null && PLACEHOLDER="$PLACEHOLDER $u"
done
[[ "$NURL" -gt 0 ]] || fail "the dev-host scan checked 0 URLs: $SITE/sitemap.xml listed none (an empty scan is not a pass)"
[[ -z "$DEVHOST" ]] || fail "a dev host (localhost / 127.0.0.1) is served on:$DEVHOST — make those URLs relative on the source instance and re-export"
[[ -z "$PLACEHOLDER" ]] || fail "a placeholder video id (TLR-DEMO/SHRT/REEL-…) is served on:$PLACEHOLDER — replace the example films with the site's own, re-export"
PDPLINE=""
if [[ "$ECOM" == yes ]]; then
  if [[ -n "$LOCAL" ]]; then
    sig() { curl -s -A "$UA" "$1" | sed -n '/<main/,/<\/main>/p' | grep -o '<h2[^>]*>[^<]*\|data-float-width="[0-9]*"' | python3 -c 'import hashlib,sys; print(hashlib.md5(sys.stdin.buffer.read()).hexdigest())'; }
    for s in ${ECOM_PDPS[@]+"${ECOM_PDPS[@]}"}; do
      [[ "$(sig "$SITE/shop/$s")" == "$(sig "$LOCAL/shop/$s")" ]] || fail "PDP parity with $LOCAL: /shop/$s differs"; done
  fi
  PDPLINE=" · ${#ECOM_PDPS[@]} PDPs == ${LOCAL:-skipped}"
fi
AL=""
if [[ "$ACCESSLOG" == yes ]]; then
  # One request to a path nothing serves, carrying our own tailor-check/ marker; the box must show that exact request in
  # the file, every file 0640 root:tailor-logs, and the running backend able to read it (Tailor 0265 S1). Then a made-up
  # canary secret in the query and in the headers the write-time filter must drop (Orly O-2 / C-6).
  PROBE="/tailor-check-log-$(date +%s)"
  CANARY="tailor-canary-$(date +%s)-$RANDOM$RANDOM"
  curl -s -o /dev/null -A "tailor-check/deploy-box" "$SITE$PROBE" || true
  curl -s -o /dev/null -A "tailor-check/deploy-box" -H "Cookie: c=$CANARY" -H "X-Api-Key: $CANARY" \
    -H "Referer: $SITE/reset-password?token=$CANARY" "$SITE/robots.txt?tailor_canary=$CANARY" || true
  ALCHECK="cd /srv/$NEW && ./scripts/access-log.sh check $HOST --probe $PROBE --canary $CANARY --backend"
  for _ in 1 2 3 4 5; do box "$ALCHECK" >/dev/null 2>&1 && break; sleep 1; done
  AL="$(box "$ALCHECK" 2>&1)" || fail "0265: $AL"
  box "sudo -u nobody test ! -r /var/log/tailor/$HOST/access.log" || fail "0265: a user outside tailor-logs can read the access log"
  [[ "$(box "find /srv/$NEW -name 'access*.log*' 2>/dev/null | wc -l" | tr -d ' ')" == 0 ]] || fail "0265: an access log file sits under /srv/$NEW — it belongs in /var/log/tailor/$HOST only"
  AFTER="$(box "zcat -f /var/log/tailor/$HOST/access*.log* 2>/dev/null | wc -l" | tr -d ' ')"
  if [[ -f "$WORK/al-before" ]]; then
    [[ "$AFTER" -ge "$(cat "$WORK/al-before")" ]] || fail "0265 AC-5: $AFTER access lines on disk now < $(cat "$WORK/al-before") before the swap — history was lost"
    AL="$AL · $(cat "$WORK/al-before") → $AFTER lines across the swap"
  else
    AL="$AL · AC-5 not measured (resumed after step 5)"
  fi
fi
RT=""
if [[ "$RUNTIMELOG" == yes ]]; then
  # Tailor 0267 on the box. (a) The running caddy's Docker log is capped as the compose says.
  LC="$(box "cd /srv/$NEW && docker inspect -f '{{.HostConfig.LogConfig.Type}} {{index .HostConfig.LogConfig.Config \"max-size\"}} {{index .HostConfig.LogConfig.Config \"max-file\"}}' \$(docker compose ps -q caddy)")"
  [[ "$LC" == "json-file 10m 3" ]] || fail "0267: the running caddy's log config is '$LC', want 'json-file 10m 3'"
  # (b) The live caddy's runtime log holds none of the access-log canary above (belt: that request had no error).
  if [[ -n "${CANARY:-}" ]]; then
    [[ "$(box "cd /srv/$NEW && docker compose logs --no-color caddy 2>&1 | grep -cF -- '$CANARY'" | tr -d ' ' || true)" == 0 ]] \
      || fail "0267: the access-log canary is in docker compose logs caddy"
  fi
  # (c) The dead-upstream canary. Never against the live stack: a THROWAWAY caddy on the box, the pinned image,
  # --network none, the carried Caddyfile's own runtime-log blocks byte for byte, one reverse_proxy to a port nothing
  # listens on. The error line must be there (so this is not vacuous), query values x, the secret 0 times.
  RT_CANARY="tailor-canary-rt-$(date +%s)-$RANDOM$RANDOM"
  RT_OUT="$(box bash -s -- "/srv/$NEW/Caddyfile" "$CADDY_IMAGE" "$RT_CANARY" <<'REMOTE'
set -euo pipefail
CF="$1"; IMAGE="$2"; C="$3"; N="tailor-0267-canary-$$"; T="$(mktemp -d)"
trap 'docker rm -f "$N" >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
{ printf '{\n\tadmin off\n\tauto_https off\n'
  awk '/^\tlog (default|runtime_errors) \{/{on=1} on{print} on && /^\t}$/{on=0}' "$CF"
  printf '}\n\n:8080 {\n\thandle /api/* {\n\t\treverse_proxy 127.0.0.1:9\n\t}\n\thandle {\n\t\trespond "ok" 200\n\t}\n}\n'
} > "$T/Caddyfile"
chmod 755 "$T"; chmod 644 "$T/Caddyfile"
docker run -d --name "$N" --network none -v "$T/Caddyfile:/etc/caddy/Caddyfile:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do docker exec "$N" wget -q -O /dev/null http://127.0.0.1:8080/ 2>/dev/null && break; sleep 0.5; done
docker exec "$N" wget -q -O /dev/null --header "Cookie: c=$C" --header "X-Api-Key: $C" \
  --header "Referer: https://example.invalid/reset-password?token=$C" \
  "http://127.0.0.1:8080/api/tailor-dead-upstream?token=$C" 2>/dev/null || true
sleep 1
L="$(docker logs "$N" 2>&1)"
printf '%s %s\n' "$(grep -cF -- "$C" <<<"$L" || true)" "$(grep -cF '"uri":"/api/tailor-dead-upstream?token=x"' <<<"$L" || true)"
REMOTE
)" || fail "0267: the dead-upstream canary run on the box failed: $RT_OUT"
  [[ "$RT_OUT" == "0 1" ]] || fail "0267: dead-upstream canary on the box → '$RT_OUT' (want '0 1': the secret 0 times, the filtered error line once)"
  RT=" · runtime log: caddy json-file 10m × 3 · dead-upstream canary 0 in docker logs, error line filtered"
fi
# Tailor 0338 AC-3 — the .env guard ANSWERS on the served host: Caddy's empty-body 404 for every variant, not the
# frontend's page. Read-only GET with plain curl.
HOPS_LIVE="$HOST" "$TAILOR/tools/caddy-hops/prove-dotenv.sh" > "$WORK/dotenv" 2>&1 \
  || { cat "$WORK/dotenv" >&2; fail "0338: the served edge does not refuse every .env variant itself"; }
# Tailor 0402 — a browser's own POST reaches the action layer (405 from the root route, /_.data, which has no action) and a foreign
# Origin is still refused (400). Every gate above is a GET; v1.0.6 shipped with every sign-in and Workbench save
# answering 400 and passed them all. Nothing is written: root.tsx is the document shell and has no action.
HOPS_LIVE="$HOST" HOPS_UA="$UA" "$TAILOR/tools/caddy-hops/prove-action-origin.sh" > "$WORK/actionorigin" 2>&1 \
  || { cat "$WORK/actionorigin" >&2; fail "0402: the served site refuses its own origin's POST (sign-in and every Workbench save are down)"; }
# Tailor 0403 — every FEATURE_TAGS flag is on as SERVED (the public tag list), and one published post carrying it
# renders the feature template (`tlr-post--feature`) through the whole edge. Read-only GETs.
FTG=""
for t in ${FEATURE_TAGS[@]+"${FEATURE_TAGS[@]}"}; do
  curl -s -A "$UA" "$SITE/api/tags" | python3 -c "import json,sys; t=[x for x in json.load(sys.stdin) if x['slug']==sys.argv[1]]; sys.exit(0 if t and t[0].get('feature_layout') is True else 1)" "$t" \
    || fail "0403: tag '$t' is not served with feature_layout on"
  # A failed fetch or a body that is not the tag's page list is a FAIL, never "(no published post)": that skip used to
  # read as a pass (cold read, 0404). Only a real, empty list of blog posts skips the page proof, and says so.
  FURL="$(curl -sf -A "$UA" "$SITE/api/tags/$t/pages" | python3 -c "import json,sys; p=[x for x in json.load(sys.stdin)['pages'] if x.get('parent_module_key')=='blog']; print(p[0]['url'] if p else '')")" \
    || fail "0403: could not read $SITE/api/tags/$t/pages (the proof that a '$t' post renders the feature template)"
  if [[ -n "$FURL" ]]; then
    # The body is CAPTURED, then counted (BACKLOG-0404). `curl | grep -q` under pipefail is a false red on any page that
    # streams: grep exits at its first match, curl's next write gets EPIPE, curl exits 56 (measured 5/5 on the
    # first live run, 2026-10-09), and the pipeline reports a MISS. That rolled a release back, with the site down 13
    # minutes, on a page that was right. The same trap is cicd-pipeline Step 4's; test-step8-pipes.sh lints this file for it.
    FBODY="$(curl -s -A "$UA" "$SITE$FURL" || true)"
    [[ "$(grep -c 'tlr-post--feature' <<<"$FBODY" || true)" -ge 1 ]] || fail "0403: $FURL carries '$t' but does not render the feature template"
    FTG="$FTG $t($FURL)"
  else
    FTG="$FTG $t(no published post)"   # honest: a tag with no post yet has nothing to render
  fi
done
[[ -z "$FTG" ]] || FTG=" · feature layout:$FTG"
# Tailor 0229 AC-3 — the edge that now SERVES, counted: read-only GET/HEAD with plain curl, no POST.
NI=""; [[ -n "$NOINDEX_HOST" && "$NOINDEX_HOST" != "*" ]] && NI="$NOINDEX_HOST"
HOPS_LIVE="$HOST" HOPS_WWW="$WWW_REDIR" HOPS_ECOM="$ECOM" HOPS_NOINDEX="$NI" "$TAILOR/tools/caddy-hops/prove-hops.sh" > "$WORK/hops" 2>&1 \
  || { cat "$WORK/hops" >&2; fail "0229: live hop table — the served edge is not the rendered one"; }
SC=""
if [[ -n "$SITE_CHECK" ]]; then
  ( cd "$CONF_DIR" && BASE="$SITE" "$BASH" -c "$SITE_CHECK" ) > "$WORK/sitecheck" 2>&1 || true
  BAD="$(grep -oE '· bad: [0-9]+' "$WORK/sitecheck" | grep -oE '[0-9]+$' | tail -1 || true)"; [[ -n "$BAD" ]] || { cat "$WORK/sitecheck" >&2; fail "SITE_CHECK produced no '· bad: <n>' count"; }
  [[ "$BAD" -le "$SITE_CHECK_MAX_BAD" ]] || { grep '^BAD' "$WORK/sitecheck" >&2; fail "SITE_CHECK: $BAD misses (> $SITE_CHECK_MAX_BAD)"; }
  SC=" · site check misses $BAD"
fi
gate "$SITE: ${#ROUTES[@]} routes 200 · /workbench 302 · noindex $([[ -z "$NOINDEX_HOST" ]] && echo off || { [[ "$NOINDEX_HOST" == "*" ]] && echo global || echo "on $NOINDEX_HOST only, apex clean"; })$([[ "$WWW_REDIR" == yes ]] && echo " · www→apex 30x")$([[ "$TSLASH" == yes ]] && echo " · slash 301 · http://www one hop") · health v$VERSION$([[ "$ECOM" == yes ]] && echo "/$OLD_ENV")/${SHA:0:7}$CSPLINE · no dev host or placeholder video ($NURL URLs + home)$PDPLINE · .env guard answers · own-origin POST 405, foreign 400$FTG$SC · live hop table$([[ -n "$AL" ]] && echo " · ${AL#ACCESS LOG OK: }")$RT"
fi

# Tailor 0390 — this site has now completed a run of this script; the next deploy's dry run reads it from /srv/<NEW>.
# DOD-3 N-8: written the moment step 8's public gates pass, BEFORE retire: from here a rollback is past a completed
# release (John's, --after-complete), whatever happens in step 10. STEP_NOW=9 first, so a failure here never rolls back
# by itself. A marker that cannot be written is a stop: --rollback could not see that this release completed.
STEP_NOW=9
DBX_SUM="$(shasum -a 256 "$0" | cut -c1-12)"
box "printf '%s\\n' 'completed $(date -u +%Y-%m-%dT%H:%M:%SZ) · $NEW from $OLD · $ORG/$REPO@${SHA:0:12} · deploy-box.sh $DBX_SUM' > /srv/$NEW/.deploy-box-complete" \
  || fail "N-8: every public gate passed, but /srv/$NEW/.deploy-box-complete was not written, so --rollback cannot see that this release completed. Remove the allow pair now (the deploy + its --rollback, BACKLOG-0391), as at exit 0; then resume with --from 9"

# Tailor 0444 — a proxied site's origin answers 80/443 from Cloudflare only (Orly: DOCKER-USER for v4, INPUT for v6;
# scripts/origin-firewall.sh says why ufw cannot). AFTER the completion marker: STEP_NOW stays 9, so a firewall that does
# not take never rolls a completed release back. Cloudflare is never left locked out: if the site stops answering
# through it, the rules come straight off before the run stops.
if grep -qE '^CLOUDFLARE_PROXY=yes' "$EDGE" && step 9; then
  echo "==> 9b. origin: 80/443 from Cloudflare only (0444)"
  ORIGIN_IP="${BOX#*@}"
  box "sudo -n /srv/$NEW/scripts/origin-firewall.sh install-unit /srv/$NEW" > "$WORK/fw" 2>&1 \
    || { cat "$WORK/fw" >&2; fail "0444: the origin firewall did not apply (above); apply refuses before changing anything, so the box is as it was. The release is live and complete; resume with --from 9 once the box is understood"; }
  if ! curl -sf -m 15 -A "$UA" -o /dev/null "$SITE/api/health"; then
    box "sudo -n /srv/$NEW/scripts/origin-firewall.sh remove" >&2 || true
    fail "0444: $SITE stopped answering through Cloudflare with the origin firewall on — it was removed again; check scripts/cloudflare-ips.txt against Cloudflare's lists (scripts/cloudflare-ips.sh --check)"
  fi
  # The site's own outbound HTTPS (the payment gateway, email, Caddy's certificate renewals) comes back on the public
  # interface too. A host NOT behind Cloudflare proves its replies are not judged by the list (the v1.1.4 cold review).
  if ! box "cd /srv/$NEW && docker compose exec -T backend python -c \"import urllib.request as u; u.urlopen('https://api.github.com', timeout=15)\" </dev/null" >&2; then
    box "sudo -n /srv/$NEW/scripts/origin-firewall.sh remove" >&2 || true
    fail "0444: with the origin firewall on, the backend could not reach https://api.github.com (not behind Cloudflare): payments, email and certificate renewals would be cut — it was removed again"
  fi
  # Refused means curl could not connect: a timeout (28, the DROP) or a refusal (7). Any other failure (TLS, a bad
  # --resolve) also prints 000 and proves nothing.
  DIRECT="$(curl -s -m 8 -A "$UA" -o /dev/null -w '%{http_code}' --resolve "$HOST:443:$ORIGIN_IP" "https://$HOST/api/health")" && DRC=0 || DRC=$?
  [[ "$DIRECT" == 000 && ( "$DRC" == 28 || "$DRC" == 7 ) ]] || fail "0444: the origin $ORIGIN_IP answered $DIRECT (curl exit $DRC) from this (non-Cloudflare) address with the firewall on; refused is a timeout (28) or a refusal (7)"
  LOCAL="$(box "curl -s -A '$UA' -o /dev/null -w '%{http_code}' --resolve '$HOST:443:127.0.0.1' 'https://$HOST/api/health'" || true)"
  [[ "$LOCAL" == 200 ]] || fail "0444: the box's own 127.0.0.1:443 probe (0388) answers $LOCAL with the firewall on"
  gate "0444: $(tail -1 "$WORK/fw") · through Cloudflare 200 · the backend's outbound HTTPS ok · direct to $ORIGIN_IP refused · the box's 127.0.0.1:443 probe 200"
fi

# Tailor 0486 — the blog's covers, rendered before anyone asks. The import carries originals only, so on a new instance
# every cover is cropped and encoded on its first view: the Posts console's first 50 took 6.3s on a live client blog
# (2026-10-30), 0.9s once cached. Run here, with the site live, because before NEW's Caddy starts the old site is already
# down and the warm would lengthen the outage. A cache, so a warm that does not run never fails a completed release:
# each cover then renders on its first view, as it always did.
if [[ "$BLOG" == yes ]] && step 9; then
  echo "==> 9c. blog covers rendered ahead of the first visitor (0486)"
  # Bounded: a hung exec must not hold the run between the completion marker and retire.
  if box "cd /srv/$NEW && timeout 900 docker compose exec -T backend python -m modules.blog.backend.warm </dev/null" > "$WORK/warm" 2>&1; then
    gate "0486: $(grep '^blog cover warm:' "$WORK/warm" | tail -1)"
    grep '^  not renderable' "$WORK/warm" || true
  else
    cat "$WORK/warm" >&2
    echo "  0486: the cover warm did not run (above). The release is live and complete; each cover renders on its first view"
  fi
fi

if step 10 && [[ "$MOVE" == 1 ]]; then
  STEP_NOW=10; echo "==> 10. retire: a move — $NEW_IP holds only $NEW; $OLD_IP keeps $OLD stopped (its volume) as the rollback"
  echo "  OWED (a person, after the rollback window): retire $OLD_IP — $OLD's stack, then the box itself"
elif step 10; then
  STEP_NOW=10; echo "==> 10. retire (OPS-4): the box keeps $NEW (live) and $OLD (rollback), nothing else"
  SECRETS="$SECRETS" SSH_IDENTITY="$SSH_IDENTITY" SSH_KNOWN_HOSTS="$SSH_KNOWN_HOSTS" "$BASH" "$SCRIPTS/retire-box-stacks.sh" "$BOX" "$NEW" "$OLD" || fail "retire: see above. The deploy itself is live; resume with --from 10 once the box is understood"
fi


cat <<END_OWED

DEPLOYED: $NEW on $SITE (box $BOXNAME) from $ORG/$REPO@${SHA:0:12}, images ${BE_DIGEST:7:12}/${FE_DIGEST:7:12}, export $(basename "$EXPORT") (SHIP=$SHIP).
Rollback (John's: this release completed, OPS-5): $I/scripts/deploy-box.sh --rollback --after-complete --box-conf $CONF
  over a write it refuses; then: $I/scripts/deploy-box.sh --rollback --after-write --after-complete --box-conf $CONF (exports $NEW first)
  by hand: $(byhand)
$([[ "$MOVE" == 1 ]] && echo "  a move (0443): $OLD stays on $OLD_IP, stopped, with its volume — the rollback. Owed: the reverse DNS of $NEW_IP; retiring $OLD_IP after the rollback window, with its crontab's traffic catch-up line for /srv/$OLD (it fails daily while $OLD is stopped)")
$([[ "$ACCESSLOG" == yes && "$MOVE" == 0 ]] && echo "  after a rollback, re-point the traffic catch-up: ssh $BOX \"crontab -l | sed -E 's#/srv/$NEW(/| |\\\$)#/srv/$OLD\\1#g' | crontab -\"")
$([[ -n "$PUSH_OWED" ]] && echo "OWED: $PUSH_OWED")
END_OWED
if [[ -n "$CRED_LINE" ]]; then
  cat <<END_ESP

OWED — the one thing that never travels (keystore, ADR-0068). John runs, FROM THE WORKSTATION (the credential files live
only in the secrets directory — the box has none; set-esp.sh works through the site's API, reached by an SSH tunnel to
the backend container, never the public URL — Tailor 0339):
  $CRED_LINE
  expects: 'email config: {… "configured": true, "default_list_ref": …, "checkout_list_ref": …}' and 'VERIFY: ok'.
END_ESP
fi
