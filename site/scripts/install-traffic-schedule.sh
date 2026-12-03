#!/usr/bin/env bash
# install-traffic-schedule.sh — the Traffic Ledger's one daily catch-up, installed by the DEPLOY.
# BACKLOG-0265 S2 (contract §2.5). Run on the box, in the instance directory the deploy brought up:
#
#   ./scripts/install-traffic-schedule.sh [--replaces /srv/<old>] [--run-now]
#
# WHY A SCHEDULE AT ALL (compute restraint). The ingest is event-driven: it runs when someone
# opens the Traffic tab. But the access log keeps 90 days, and a site whose owner doesn't look
# for three months would lose the oldest days unread, and a month would close only on the first
# visit after it ended. So one line, once a day, runs the same ingest with no byte budget:
#
#   docker compose exec -T backend python -m core.traffic.ingest --catch-up
#
# When the cursor is current it reads nothing and writes nothing (`hours=0`): that is the normal
# night. It runs at 00:20 UTC, after the day's last hour has finalized (hour end + 5 minutes), so
# on the 1st the previous month closes whether or not anyone opens the tab.
#
#   1. refuses unless crontab and docker are on the box and the instance is where it says.
#   2. installs ONE line for this directory, replacing an earlier one and each --replaces line
#      (every rebuild deploys to a new /srv/<slug>; a line left on a retired directory would run
#      against a stopped stack forever).
#   3. leaves every other line alone, and NAMES any other traffic line it finds.
#   4. --run-now runs the catch-up once, so the first pass happens before anyone relies on it.
#   5. reads the crontab back: exactly one line for this directory.
#
# The last run's one-line report is in .traffic-catchup.log (counts and state only: the CLI never
# prints a path, an address or a log line). Idempotent. Exit 0 installed · 1 refused or failed.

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
[[ -f .env && -f docker-compose.yml ]] || die "$DIR has no .env or docker-compose.yml"
SLUG="$(sed -n 's/^SLUG=//p' .env | tail -n1 | sed 's/^"\(.*\)"$/\1/')"
[[ -n "$SLUG" ]] || die "$DIR/.env has no SLUG"
for t in crontab docker; do
  command -v "$t" >/dev/null 2>&1 || die "$t is not installed on this box"
done
# cron runs with a short PATH; a docker found only through this login's PATH passes here and
# fails every night.
case ":/usr/local/bin:/usr/bin:/bin:" in *":$(dirname "$(command -v docker)"):"*) ;; *)
  echo "WARNING: docker resolves to $(command -v docker), which cron's PATH does not search." \
    "The line will fail every night until docker is on /usr/bin or /usr/local/bin." ;;
esac
# cron turns an unescaped % into a newline; a directory or slug carrying one would install a line
# that runs something else.
case "$DIR$SLUG" in *%*|*' '*) die "the instance path or slug contains % or a space — cron would mangle the line" ;; esac

MARK="# tailor-traffic:$SLUG"
CMD="docker compose exec -T backend python -m core.traffic.ingest --catch-up"
LINE="20 0 * * * cd $DIR && $CMD > .traffic-catchup.log 2>&1 $MARK"

current="$(crontab -l 2>/dev/null || true)"
kept=""; removed=""; others=""
while IFS= read -r l; do
  [[ -z "$l" ]] && continue
  drop=0
  case "$l" in *"cd $DIR &&"*core.traffic.ingest*) drop=1 ;; esac
  for r in ${REPLACES[@]+"${REPLACES[@]}"}; do
    case "$l" in *"cd $r &&"*core.traffic.ingest*) drop=1 ;; esac
  done
  if [[ "$drop" == 1 ]]; then removed+="$l"$'\n'; continue; fi
  case "$l" in \#*) ;; *core.traffic.ingest*) others+="$l"$'\n' ;; esac
  kept+="$l"$'\n'
done <<< "$current"

printf '%s%s\n' "$kept" "$LINE" | crontab -

[[ -n "$removed" ]] && printf 'replaced:\n%s' "$(printf '%s' "$removed" | sed 's/^/  /')"$'\n'
if [[ -n "$others" ]]; then
  echo "WARNING: another traffic catch-up is on this box and was left alone:"
  printf '%s' "$others" | sed 's/^/  /'
  echo "  If it points at a stopped instance it fails every night. Remove it on purpose (crontab -e)."
fi

n="$(crontab -l | grep -cF "cd $DIR && $CMD" || true)"
[[ "$n" == 1 ]] || die "read back $n catch-up line(s) for $DIR, want exactly 1"
echo "installed: $LINE"

if [[ "$RUN_NOW" == 1 ]]; then
  rc=0; out="$($CMD 2>&1)" || rc=$?
  printf '%s\n' "$out" | tail -n 2 | sed 's/^/  /'
  [[ "$rc" == 0 ]] || die "the first catch-up exited $rc — the schedule is installed, the ingest is not working"
  echo "first catch-up OK"
fi
