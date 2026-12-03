#!/usr/bin/env bash
# access-log.sh — the box side of the access log that outlives a deploy. BACKLOG-0265 S1.
#
#   ./scripts/access-log.sh setup <domain>
#   ./scripts/access-log.sh check <domain> [--probe <path>] [--canary <token>] [--backend]
#
# WHY IT EXISTS: Caddy's access log went to stdout, and `docker compose down` on every deploy
# threw it away. On 2026-09-28 five deploys had left 22 hours of rockstarblends.com's traffic,
# and the owner read a Cloudflare chart that had stopped measuring her as a traffic collapse.
# The Caddyfile now writes /var/log/tailor/access.log inside the container, and the compose file
# mounts the host's /var/log/tailor/<domain>/ there: keyed by the DOMAIN, so every slug a
# rebuild deploys to writes the same history.
#
# WHAT THE PERMISSIONS DEFEND: the log holds client IPs, which are personal data. So:
#   - the directory is root:tailor-logs 2750. The setgid bit makes every file Caddy creates
#     (and every file it rolls) inherit the group, with no chown after the fact.
#   - Caddy writes each file 0640 (`mode 0640` in the Caddyfile).
#   - the backend reads through compose `group_add: 47470`, on a read-only mount. That gives
#     its non-root `app` user this one group and nothing else, and no uid has to match
#     between the image and the box.
#   - the deploy user is added to the group so the reference counts (RSB-OPS-01 AC4) run
#     without sudo. Nobody else on the box can read the file.
#
# setup  is idempotent and needs sudo: the group (gid 47470; a DIFFERENT group already holding
#        that gid is refused, never taken over), the deploy user in it, the directory, and
#        existing files brought to 0640 root:47470. It ends by running `check`.
# check  is the gate a deploy runs (a command, not a README line). It needs no sudo:
#          the directory is 2750 root:47470;
#          every file in it is 0640 root:47470;
#          --probe <path>   access.log holds a request for <path> (curl a unique path first);
#          --canary <token> the write-time filter held: <token> appears NOWHERE in access.log, and
#                           the `tailor_canary=x` it was sent as does. The caller first sends the
#                           token in the query, Cookie, X-Api-Key and a reset-password Referer
#                           (0265 C-6; Orly's O-2 filter is what this proves on the live box);
#          --backend        run in the instance directory: the running backend can read access.log,
#                           CANNOT write it (read-only in fact, not only in the YAML), the frontend
#                           cannot see it, and no container but caddy (rw) and backend (one :ro
#                           mount of the dir) reaches the log: by destination (/var/log/tailor) OR
#                           by host source (the dir, a file in it, or any parent up to /; Orly
#                           R-2). Exited one-shots (migrate) are inspected too.
#
# Exit 0 OK · 1 check failed · 2 usage or refused. Prints no log line: the lines hold IPs.
#
# Tests override: ACCESS_LOG_ROOT (/var/log/tailor), ACCESS_LOG_UID (0), ACCESS_LOG_GID (47470).

set -euo pipefail

ROOT="${ACCESS_LOG_ROOT:-/var/log/tailor}"
WANT_UID="${ACCESS_LOG_UID:-0}"
WANT_GID="${ACCESS_LOG_GID:-47470}"
GROUP_NAME="tailor-logs"

usage() { echo "usage: $0 setup <domain> | check <domain> [--probe <path>] [--canary <token>] [--backend]" >&2; exit 2; }
fail() { echo "ACCESS LOG FAIL: $*" >&2; exit 1; }

[[ $# -ge 2 ]] || usage
CMD="$1"; DOMAIN="$2"; shift 2
# The domain becomes a path segment under $ROOT. A lowercase dotted hostname and nothing else:
# no `/`, no `..`, no leading dot, so it can never name a directory outside $ROOT.
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] \
  || { echo "refused: '$DOMAIN' is not a hostname" >&2; exit 2; }
DIR="$ROOT/$DOMAIN"

# The permission bits with the setgid bit, and owner and group as numbers, on Linux or macOS.
perms() {
  if stat -c '%a' / >/dev/null 2>&1; then stat -c '%a %u %g' "$1"
  else
    local p; p="$(stat -f '%p %u %g' "$1")"
    echo "$(echo "${p%% *}" | sed -E 's/.*(....)$/\1/; s/^0+//') ${p#* }"
  fi
}

check() {
  local probe="" canary="" backend=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --probe) [[ $# -ge 2 ]] || usage; probe="$2"; shift 2 ;;
      --canary) [[ $# -ge 2 && -n "$2" ]] || usage; canary="$2"; shift 2 ;;
      --backend) backend=1; shift ;;
      *) usage ;;
    esac
  done
  [[ -d "$DIR" ]] || fail "$DIR does not exist — run: $0 setup $DOMAIN"
  [[ "$(perms "$DIR")" == "2750 $WANT_UID $WANT_GID" ]] \
    || fail "$DIR is '$(perms "$DIR")', want '2750 $WANT_UID $WANT_GID' (mode uid gid)"
  local n=0 f
  for f in "$DIR"/*; do
    [[ -e "$f" ]] || continue
    [[ -f "$f" ]] || fail "$f is not a regular file"
    [[ "$(perms "$f")" == "640 $WANT_UID $WANT_GID" ]] \
      || fail "$f is '$(perms "$f")', want '640 $WANT_UID $WANT_GID' — it holds client IPs"
    n=$((n + 1))
  done
  local said="$DIR 2750 · $n file(s) 0640"
  if [[ -n "$probe" ]]; then
    [[ -f "$DIR/access.log" ]] || fail "no $DIR/access.log — Caddy is not writing the file log"
    # The JSON line carries the path as "uri":"<path>". Counted, never printed.
    [[ "$(grep -cF "\"uri\":\"$probe\"" "$DIR/access.log" || true)" -ge 1 ]] \
      || fail "access.log has no request for $probe — Caddy is not logging to $DIR"
    said="$said · probe $probe logged"
  fi
  if [[ -n "$canary" ]]; then
    [[ -f "$DIR/access.log" ]] || fail "no $DIR/access.log — Caddy is not writing the file log"
    # Both halves matter. The token absent alone would also pass if the canary request never
    # landed; `tailor_canary=x` present proves it landed AND the query value was replaced.
    # Counted, never printed: a hit means a secret is on disk, and echoing it would copy it.
    [[ "$(grep -cF -- "$canary" "$DIR/access.log" || true)" -eq 0 ]] \
      || fail "the canary secret is on disk in access.log — the write-time filter is missing or broken (0265 O-2)"
    [[ "$(grep -cF 'tailor_canary=x' "$DIR/access.log" || true)" -ge 1 ]] \
      || fail "no 'tailor_canary=x' in access.log — the canary request never landed, or its query value was not replaced"
    said="$said · canary filtered"
  fi
  if [[ "$backend" == 1 ]]; then
    docker compose exec -T backend sh -c 'test -r /var/log/tailor/access.log' \
      || fail "the backend cannot read /var/log/tailor/access.log (group_add 47470 + the read-only mount)"
    # Code execution in the internet-facing backend must not be able to rewrite or plant history
    # (Orly M-2). `:ro` in the YAML is a claim; a write that fails is the fact.
    docker compose exec -T backend sh -c '! test -w /var/log/tailor/access.log && ! touch /var/log/tailor/.w 2>/dev/null' \
      || fail "the backend can WRITE /var/log/tailor — the mount must be read-only"
    docker compose exec -T frontend test ! -e /var/log/tailor/access.log \
      || fail "the frontend can see /var/log/tailor/access.log — only caddy and backend may mount it"
    # Every mount of every container in this project, running or exited (the one-shot migrate
    # too), one line each: service, SOURCE on the host, destination, writable. Only caddy (rw)
    # and backend (ro) may hold the log.
    #
    # The SOURCE is read as well as the destination (Orly R-2). Matching the destination alone
    # passed a compose change that bind-mounts a PARENT of the log dir into another service
    # (`/var/log:/host-logs:ro` in frontend) or gives backend a second rw mount of it: the log is
    # then readable, or writable, under another name. So, for every service but caddy (which
    # writes the log), a mount FAILS when its source is $DIR, a path inside $DIR, or any ancestor
    # of $DIR up to `/`, or its destination is /var/log/tailor or inside it. The one exception is
    # backend's single read-only mount of exactly $DIR at /var/log/tailor. Named volumes live
    # under /var/lib/docker and are none of these. Tab-separated, one mount per line, so a path
    # with a space cannot shift a field (a shifted field could hide a mount: fail-open).
    local ids svc src dest rw saw_backend=0 hit
    ids="$(docker compose ps -a -q)" || fail "docker compose ps failed — run check from the instance directory"
    [[ -n "$ids" ]] || fail "no containers in this compose project — run check from the instance directory"
    # shellcheck disable=SC2016  # a Go template, not a shell expansion
    local fmt='{{$s := index .Config.Labels "com.docker.compose.service"}}{{range .Mounts}}{{$s}}{{"\t"}}{{.Source}}{{"\t"}}{{.Destination}}{{"\t"}}{{.RW}}{{"\n"}}{{end}}'
    # shellcheck disable=SC2086  # one id per word, by design
    while IFS=$'\t' read -r svc src dest rw; do
      [[ -n "$svc$src$dest" ]] || continue
      [[ "$svc" == caddy ]] && continue
      hit=0
      [[ "$dest" == /var/log/tailor || "$dest" == /var/log/tailor/* ]] && hit=1
      if [[ -n "$src" ]]; then
        # $DIR itself, anything inside it, or an ancestor ("/" or "$DIR" starting "$src/").
        [[ "$src" == "$DIR" || "$src" == "$DIR"/* || "$src" == / || "$DIR" == "$src"/* ]] && hit=1
      fi
      [[ "$hit" == 1 ]] || continue
      if [[ "$svc" == backend && "$src" == "$DIR" && "$dest" == /var/log/tailor && "$rw" == false && "$saw_backend" == 0 ]]; then
        saw_backend=1
        continue
      fi
      case "$svc:$rw" in
        backend:true) fail "the backend mounts ${src:-?} at $dest read-write — its one mount of the log must be :ro" ;;
        backend:*) fail "the backend mounts ${src:-?} at $dest — it may hold only ONE read-only mount of $DIR at /var/log/tailor" ;;
        *) fail "$svc mounts ${src:-?} at $dest — that reaches the log; only caddy and backend may" ;;
      esac
    done < <(docker inspect -f "$fmt" $ids)
    [[ "$saw_backend" == 1 ]] || fail "no read-only $DIR → /var/log/tailor mount on the backend"
    said="$said · backend reads it, cannot write it · no other service mounts it"
  fi
  echo "ACCESS LOG OK: $said"
}

setup() {
  [[ $# -eq 0 ]] || usage
  local sudo="sudo" holder
  [[ "$(id -u)" != 0 ]] || sudo=""   # root needs no sudo, and a minimal image has none
  holder="$(getent group "$WANT_GID" | cut -d: -f1 || true)"
  if [[ -z "$holder" ]]; then
    $sudo groupadd -g "$WANT_GID" "$GROUP_NAME"
  elif [[ "$holder" != "$GROUP_NAME" ]]; then
    echo "refused: gid $WANT_GID belongs to '$holder', not $GROUP_NAME — not taking it over" >&2; exit 2
  fi
  local me; me="$(id -un)"
  if [[ "$me" != root ]] && ! id -nG "$me" | tr ' ' '\n' | grep -cx "$GROUP_NAME" >/dev/null; then
    $sudo usermod -aG "$GROUP_NAME" "$me"
    echo "  $me added to $GROUP_NAME (takes effect at the next login)"
  fi
  $sudo install -d -o root -g root -m 0755 "$ROOT"
  $sudo install -d -o "$WANT_UID" -g "$WANT_GID" -m 2750 "$DIR"
  # Files written before this ran (or copied in) are brought to the same terms.
  $sudo find "$DIR" -maxdepth 1 -type f -exec chown "$WANT_UID:$WANT_GID" {} + -exec chmod 0640 {} +
  # `check` reads the directory, which the deploy user can do only once its new group applies.
  $sudo "$0" check "$DOMAIN"
}

case "$CMD" in
  setup) setup "$@" ;;
  check) check "$@" ;;
  *) usage ;;
esac
