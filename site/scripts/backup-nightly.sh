#!/usr/bin/env bash
# backup-nightly.sh — what the schedule runs: backup.sh, then one heartbeat ping carrying its
# exit code. BACKLOG-0038.
#
# WHY A WRAPPER, AND WHY A PING: a cron job that stops is indistinguishable from one that
# works. backup.sh is honest when it RUNS (exit 1 on failure, exit 2 on a >20% size drop), but
# a removed crontab, a rebuilt box, an expired B2 key or a full disk all produce SILENCE — and
# cron's mail goes nowhere on a box with no MTA. So the absence has to be noticed by something
# that is not this box: every run pings an external dead-man's switch (the healthchecks.io
# protocol, BACKUP_HEARTBEAT_URL in .env), and the SWITCH alerts when no successful ping has
# arrived inside its grace window. A box checking itself would be circular; this box only
# reports, and only when it runs (event-driven — ADR-0053's nightly run is the only schedule).
#
#   ping  <url>/0        backup succeeded
#   ping  <url>/1 or /2  backup failed, or succeeded with a size alert — both reach a human
#   no ping at all       the switch's grace window lapses and IT alerts
#
# The ping body is the tail of this run's log, so the alert says why. The log holds timestamps,
# sizes and the object key — never a credential (backup.sh prints none).
#
# Exit code: backup.sh's own. A ping that cannot be delivered is logged and does not change it:
# the switch will notice the missing ping by itself, which is the point.

set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
LOG=".backup.log"
env_get() { sed -n "s/^$1=//p" .env | tail -n1 | sed 's/^"\(.*\)"$/\1/'; }

# CRON'S PATH IS /usr/bin:/bin. awscli v2's installer (first-deploy.md B11) puts `aws` in
# /usr/local/bin, so a wrapper that trusts the inherited PATH fails every scheduled run with
# "aws is not installed" — while the installer's check and --run-now, run from a login shell,
# pass (v0.9.95 cold review). The standard dirs are APPENDED — an inherited PATH keeps its order —
# and cover the standard installs; BACKUP_TOOL_PATH in
# .env (colon-separated) covers a box whose tools live elsewhere. The installer warns when one is
# needed.
TOOL_PATH="$(env_get BACKUP_TOOL_PATH)"
export PATH="${TOOL_PATH:+$TOOL_PATH:}${PATH:+$PATH:}/usr/local/bin:/usr/local/sbin:/usr/bin:/bin:/usr/sbin:/sbin"

RUN_LOG="$(mktemp "${TMPDIR:-/tmp}/tailor-backup-run-XXXXXX")"
trap 'rm -f "$RUN_LOG"' EXIT

./scripts/backup.sh > "$RUN_LOG" 2>&1
rc=$?
( umask 077; { printf '==== %s  backup.sh exit %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$rc"; cat "$RUN_LOG"; } >> "$LOG" )
# Bounded: a nightly append forever is a disk-full the backup itself would eventually report.
if [[ "$(wc -l < "$LOG")" -gt 5000 ]]; then tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"; fi

URL="$(env_get BACKUP_HEARTBEAT_URL)"
if [[ -z "$URL" ]]; then
  printf '%s  NO HEARTBEAT: BACKUP_HEARTBEAT_URL is empty — nothing outside this box will notice if backups stop\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$LOG"
  exit "$rc"
fi
if ! tail -n 50 "$RUN_LOG" | curl -fsS -m 10 --retry 5 -o /dev/null --data-binary @- "${URL%/}/${rc}"; then
  printf '%s  heartbeat ping FAILED (exit %s not delivered) — the switch will alert on the missing ping\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$rc" >> "$LOG"
fi
exit "$rc"
