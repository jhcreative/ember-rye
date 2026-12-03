#!/usr/bin/env bash
# backup-status.sh — is there a recent backup of THIS instance, and will there be another?
# BACKLOG-0038. Run on the box, in the instance directory. Read-only.
#
#   ./scripts/backup-status.sh [--max-age-hours 48]
#
# The question the B11 gate asked once, askable at any moment — and asked by a deploy BEFORE it
# swaps (event-driven: the moment you most need a backup is the moment before you replace the
# thing it backs up). Answers from the bucket itself, not from local state: the newest archive
# under BUCKET/SLUG/, its age from the timestamp backup.sh names it with.
#
# Exit: 0 fresh · 3 stale (older than the limit) · 4 no archive at all · 1 cannot check
# (keys/tools missing, or the bucket cannot be listed). Prints no credential.

set -euo pipefail

MAX_H=48
while [[ $# -gt 0 ]]; do
  case "$1" in
    --max-age-hours) MAX_H="${2:?}"; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 1 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."
DIR="$PWD"
env_get() { sed -n "s/^$1=//p" .env | tail -n1 | sed 's/^"\(.*\)"$/\1/'; }
[[ -f .env ]] || { echo "BACKUP STATUS: cannot check — no .env in $DIR" >&2; exit 1; }
SLUG="$(env_get SLUG)"; B2_BUCKET="$(env_get B2_BUCKET)"; B2_ENDPOINT="$(env_get B2_ENDPOINT)"
AWS_ACCESS_KEY_ID="$(env_get AWS_ACCESS_KEY_ID)"; AWS_SECRET_ACCESS_KEY="$(env_get AWS_SECRET_ACCESS_KEY)"
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
[[ -n "$SLUG" && -n "$B2_BUCKET" && -n "$B2_ENDPOINT" && -n "$AWS_ACCESS_KEY_ID" && -n "$AWS_SECRET_ACCESS_KEY" ]] \
  || { echo "BACKUP STATUS: cannot check — B2 keys are not in $DIR/.env (no backup has ever been configured here)" >&2; exit 1; }
command -v aws >/dev/null 2>&1 || { echo "BACKUP STATUS: cannot check — aws is not installed" >&2; exit 1; }

sched="none"
if command -v crontab >/dev/null 2>&1 && crontab -l 2>/dev/null | grep -qF "cd $DIR && ./scripts/backup-nightly.sh"; then sched="installed"; fi
hb="absent"; [[ -n "$(env_get BACKUP_HEARTBEAT_URL)" ]] && hb="configured"

# awscli v2 exits 1 WITH NO MESSAGE when a prefix matches nothing — that is "none". A bad or
# expired key, a wrong endpoint or no network exits non-zero WITH a message — that is "cannot
# check", and reporting it as "no backup" would send a pre-swap check after the wrong problem
# (v0.9.95 cold review). awscli's messages name the failing call, never a key value.
ERR="$(mktemp "${TMPDIR:-/tmp}/tailor-backup-status-XXXXXX")"; trap 'rm -f "$ERR"' EXIT
rc=0
listing="$(aws --endpoint-url "$B2_ENDPOINT" s3 ls "s3://${B2_BUCKET}/${SLUG}/" 2>"$ERR")" || rc=$?
if [[ "$rc" -ne 0 && -s "$ERR" ]]; then
  echo "BACKUP STATUS: cannot check — listing s3://${B2_BUCKET}/${SLUG}/ failed (exit $rc): $(head -n1 "$ERR")" >&2
  exit 1
fi
newest="$(printf '%s\n' "$listing" | awk '{print $4}' | grep -E "^${SLUG}-[0-9]{8}T[0-9]{6}Z\.tar\.age$" | sort | tail -n1 || true)"
if [[ -z "$newest" ]]; then
  echo "BACKUP STATUS: NONE — no archive under s3://${B2_BUCKET}/${SLUG}/ · schedule ${sched} · heartbeat ${hb}"
  exit 4
fi
stamp="${newest#"${SLUG}"-}"; stamp="${stamp%.tar.age}"
age_h="$(python3 - "$stamp" <<'PY'
import sys, datetime as dt
t = dt.datetime.strptime(sys.argv[1], "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc)
print(int((dt.datetime.now(dt.timezone.utc) - t).total_seconds() // 3600))
PY
)"
if [[ "$age_h" -gt "$MAX_H" ]]; then
  echo "BACKUP STATUS: STALE — newest ${newest} is ${age_h}h old (limit ${MAX_H}h) · schedule ${sched} · heartbeat ${hb}"
  exit 3
fi
echo "BACKUP STATUS: OK — newest ${newest} is ${age_h}h old · schedule ${sched} · heartbeat ${hb}"
