#!/usr/bin/env bash
# retire-box-stacks.sh — OPS-4 (canon, John 2026-09-30): a production box holds the live stack and ONE rollback,
# nothing else. deploy-box.sh runs this as step 10, after every public gate has passed (BACKLOG-0320: moved here from
# the first client's repo, where it was written after that box collected 13 stopped stacks over 13 deploys — 12 GB,
# one holding a leaked credential — because "retire the old stacks" was owed in carry-forward after carry-forward).
#
#   scripts/retire-box-stacks.sh <deploy@box> <live_slug> <rollback_slug>
#   SECRETS=<dir>   the workstation's credential directory: a retired slug's prod-<slug>-admin.env is removed from it
#
# Every other /srv/<prefix>* stack (the prefix is the live slug's up to its first "-": "site-104" → "site-") is retired: compose
# down -v, its media volume, its own backend/frontend images, its /srv folder. It REFUSES a stack that is running, and
# removes nothing past that point. The shared /var/log/tailor/<domain> access log is never touched (ADR-0103). It ends
# by proving the box holds exactly <live> and <rollback> among those stacks, or exits 1. A rollback slug outside the
# prefix (a rollback slug named before the site's slug scheme) is kept and counted, never retired.
set -euo pipefail
BOX="${1:?deploy@box}"; LIVE="${2:?live slug}"; ROLLBACK="${3:?rollback slug}"
[[ "$LIVE" =~ ^[a-z0-9-]+$ && "$ROLLBACK" =~ ^[a-z0-9-]+$ ]] || { echo "RETIRE FAIL: slugs must be [a-z0-9-]+" >&2; exit 1; }
[[ "$LIVE" != "$ROLLBACK" ]] || { echo "RETIRE FAIL: live and rollback are the same slug" >&2; exit 1; }
PREFIX="${LIVE%%-*}-"
SECRETS="${SECRETS:-}"
# DOD-3 N-3: no ssh config (no ProxyCommand or LocalCommand from ~/.ssh/config), as deploy-box.sh, which passes its
# box.conf's SSH_IDENTITY / SSH_KNOWN_HOSTS here (unset: ssh's default keys and ~/.ssh/known_hosts).
SSH_OPTS=(-F /dev/null -o ProxyCommand=none -o PermitLocalCommand=no -o BatchMode=yes -o "UserKnownHostsFile=${SSH_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}")
[[ -z "${SSH_IDENTITY:-}" ]] || SSH_OPTS+=(-o "IdentityFile=$SSH_IDENTITY" -o IdentitiesOnly=yes)
box() { ssh "${SSH_OPTS[@]}" -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=6 "$BOX" "$@"; }   # BACKLOG-0404: a dead link fails in ~60 s, not TCP's 15 min

# The box is the one to check: both kept stacks must exist, and the live one must be serving.
box "test -d /srv/$LIVE && test -d /srv/$ROLLBACK" || { echo "RETIRE FAIL: /srv/$LIVE or /srv/$ROLLBACK is missing, so nothing is retired" >&2; exit 1; }
[[ "$(box "docker ps --format '{{.Names}}' | grep -c '^$LIVE-' || true")" -gt 0 ]] || { echo "RETIRE FAIL: $LIVE is not running, so nothing is retired" >&2; exit 1; }

RETIRED="$(box bash -s -- "$PREFIX" "$LIVE" "$ROLLBACK" <<'REMOTE'
set -u
PREFIX="$1"; LIVE="$2"; ROLLBACK="$3"
for d in /srv/"$PREFIX"*; do
  [ -d "$d" ] || continue
  s="$(basename "$d")"
  [ "$s" = "$LIVE" ] || [ "$s" = "$ROLLBACK" ] && continue
  if [ "$(docker ps --format '{{.Names}}' | grep -c "^$s-")" != 0 ]; then echo "RUNNING $s" >&2; exit 1; fi
  (cd "$d" && docker compose down -v --remove-orphans >/dev/null 2>&1 </dev/null) || true
  docker volume rm -f "${s}_media-data" >/dev/null 2>&1 || true
  imgs="$(docker images --format '{{.Repository}}@{{.ID}}' | grep "/$s-\(backend\|frontend\)@" | cut -d@ -f2 || true)"
  [ -z "$imgs" ] || docker rmi -f $imgs >/dev/null 2>&1 || true
  sudo -n rm -rf "$d"
  echo "$s"
done
REMOTE
)" || { echo "RETIRE FAIL: a stack other than $LIVE/$ROLLBACK is running; nothing after it was removed. Look before retrying." >&2; exit 1; }

# The names come from the box's output: each is checked here before it names a local file (Orly, 2026-11-09).
if [[ -n "$SECRETS" ]]; then for s in $RETIRED; do
  [[ "$s" =~ ^[a-z0-9-]+$ && "$s" == "$PREFIX"* && "$s" != "$LIVE" && "$s" != "$ROLLBACK" ]] || { echo "RETIRE FAIL: the box named '$s' as retired; no local file was removed for it" >&2; exit 1; }
  rm -f "$SECRETS/prod-$s-admin.env" "$SECRETS/prod-$s-admin.env".rolled-back-*;
done; fi

LEFT="$(box "ls /srv | grep -E '^($PREFIX|$ROLLBACK\$)' | sort | tr '\n' ' '")"
WANT="$(printf '%s\n' "$LIVE" "$ROLLBACK" | sort | tr '\n' ' ')"
[[ "$LEFT" == "$WANT" ]] || { echo "RETIRE FAIL: /srv holds '$LEFT', want exactly '$WANT'" >&2; exit 1; }
echo "GATE OK: retired: $(echo ${RETIRED:-none} | tr '\n' ' ')· /srv = ${LEFT}(live + rollback, OPS-4)"
