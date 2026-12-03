#!/usr/bin/env bash
# install-backup-schedule.sh — the nightly backup, installed by the DEPLOY, not by a person.
# BACKLOG-0038. Run on the box, in the instance directory the deploy just brought up:
#
#   ./scripts/install-backup-schedule.sh [--replaces /srv/<old>] [--run-now]
#
# first-deploy.md B11 used to end on one `crontab -` line typed by a human, once. A step a
# human can forget on client seven is not a control, and a crontab left pointing at a retired
# /srv/<old> (every rebuild deploys to a new directory) runs a backup of a STOPPED stack every
# night and fails into cron mail nobody reads. So this:
#
#   1. refuses unless everything a backup needs is on the box — the five B2/age keys AND
#      BACKUP_HEARTBEAT_URL (a schedule with no absence alarm is the silent failure this ticket
#      exists to end), plus age, aws, curl, crontab, docker. Names what is missing; prints no value.
#   2. installs ONE line — nightly 03:00 UTC (ADR-0053) → scripts/backup-nightly.sh — replacing
#      any earlier line for this directory, and the line for each --replaces directory.
#   3. leaves every other crontab line alone, but NAMES any other backup line it finds: it may
#      be a retired instance's, and deleting what it did not install is not this script's call.
#   4. --run-now: runs the first backup + heartbeat immediately, so the switch has its first ping
#      and the archive exists before anyone relies on it.
#   5. checks what it did: exactly one line for this directory, read back from crontab.
#
# Idempotent: run it twice, get one line. Exit 0 installed · 1 refused or failed.

set -euo pipefail

RUN_NOW=0
REPLACES=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --run-now) RUN_NOW=1; shift ;;
    --replaces)
      [[ -n "${2:-}" ]] || { echo "INSTALL FAILED: --replaces needs a directory" >&2; exit 1; }
      REPLACES+=("${2%/}"); shift 2 ;;
    *) echo "INSTALL FAILED: unknown argument $1" >&2; exit 1 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."
DIR="$PWD"
die() { echo "INSTALL FAILED: $*" >&2; exit 1; }
[[ -f .env ]] || die "no .env in $DIR"
env_get() { sed -n "s/^$1=//p" .env | tail -n1 | sed 's/^"\(.*\)"$/\1/'; }

missing=()
for k in SLUG BACKUP_AGE_RECIPIENT B2_BUCKET B2_ENDPOINT AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY BACKUP_HEARTBEAT_URL; do
  [[ -n "$(env_get "$k")" ]] || missing+=("$k")
done
[[ ${#missing[@]} -eq 0 ]] || die "$DIR/.env has no value for: ${missing[*]} (first-deploy.md B11)"
case "$(env_get BACKUP_HEARTBEAT_URL)" in
  https://*) ;;
  *) die "BACKUP_HEARTBEAT_URL must be an https:// ping URL" ;;
esac
for t in age aws curl crontab docker; do
  command -v "$t" >/dev/null 2>&1 || die "$t is not installed on this box (first-deploy.md B11)"
done
[[ -x scripts/backup.sh && -x scripts/backup-nightly.sh ]] || die "scripts/backup.sh or scripts/backup-nightly.sh is missing or not executable"

# The check above runs in THIS shell. The schedule runs under cron's PATH, which
# backup-nightly.sh widens to the standard dirs plus BACKUP_TOOL_PATH — a tool found only
# through this login's PATH would pass here and fail every night (v0.9.95 cold review).
CRON_DIRS=":$(env_get BACKUP_TOOL_PATH):/usr/local/bin:/usr/local/sbin:/usr/bin:/bin:/usr/sbin:/sbin:"
for t in age aws curl docker; do
  where="$(command -v "$t")"
  case "$CRON_DIRS" in *":$(dirname "$where"):"*) ;; *)
    echo "WARNING: $t resolves to $where, which the scheduled run will not search." \
      "Add BACKUP_TOOL_PATH=$(dirname "$where") to $DIR/.env (colon-separated for several dirs)." ;;
  esac
done

SLUG="$(env_get SLUG)"
# cron turns an unescaped % into a newline; a directory or slug carrying one would install a
# line that runs something else.
case "$DIR$SLUG" in *%*|*' '*) die "the instance path or slug contains % or a space — cron would mangle the line" ;; esac
LINE="0 3 * * * cd $DIR && ./scripts/backup-nightly.sh # tailor-backup:$SLUG"

current="$(crontab -l 2>/dev/null || true)"
kept=""; removed=""; others=""
while IFS= read -r l; do
  [[ -z "$l" ]] && continue
  drop=0
  # Only this directory's BACKUP line — any other job that happens to `cd` here is not ours to
  # remove (v0.9.95 cold review: the header promises every other line is left alone).
  case "$l" in *"cd $DIR &&"*backup*) drop=1 ;; esac
  for r in ${REPLACES[@]+"${REPLACES[@]}"}; do
    case "$l" in *"cd $r &&"*backup*) drop=1 ;; esac
  done
  if [[ "$drop" == 1 ]]; then removed+="$l"$'\n'; continue; fi
  case "$l" in \#*) ;; *backup.sh*|*backup-nightly.sh*) others+="$l"$'\n' ;; esac
  kept+="$l"$'\n'
done <<< "$current"

printf '%s%s\n' "$kept" "$LINE" | crontab -

[[ -n "$removed" ]] && printf 'replaced:\n%s' "$(printf '%s' "$removed" | sed 's/^/  /')"$'\n'
if [[ -n "$others" ]]; then
  echo "WARNING: another backup schedule is on this box and was left alone:"
  printf '%s' "$others" | sed 's/^/  /'
  echo "  If it points at a stopped instance it fails every night. Remove it on purpose (crontab -e)."
fi

n="$(crontab -l | grep -cF "cd $DIR && ./scripts/backup-nightly.sh" || true)"
[[ "$n" == 1 ]] || die "read back $n schedule line(s) for $DIR, want exactly 1"
echo "installed: $LINE"

if [[ "$RUN_NOW" == 1 ]]; then
  echo "first run (backup + heartbeat)…"
  rc=0; ./scripts/backup-nightly.sh || rc=$?
  tail -n 4 .backup.log | sed 's/^/  /'
  [[ "$rc" == 0 ]] || die "the first backup exited $rc — the schedule is installed, the backup is not working (see $DIR/.backup.log)"
  echo "first backup OK and the heartbeat pinged"
fi
