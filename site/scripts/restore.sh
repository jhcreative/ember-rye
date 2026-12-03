#!/usr/bin/env bash
# restore.sh — bring this instance back from one backup archive (Path R, ADR-0053).
#
# The counterpart to backup.sh, and the half that actually matters: `pg_dump` working
# is not the same as `pg_restore` working. Dumps that cannot restore are a documented
# industry-wide failure mode — format mismatch, wrong target schema, encoding — and
# the only way to know which side you are on is to have done it (DEPLOY-11's drill).
#
# What it restores, from the single encrypted archive backup.sh writes:
#   db.dump       → pg_restore --clean --if-exists into the instance database
#   media.tar.gz  → the media-data VOLUME (client uploads; nothing else holds them)
#   env           → optional (--with-env), and usually correct on a rebuilt box
#   MANIFEST      → printed before anything is touched: repo sha + image digests
#
# The private age key is NOT on this box by design (backup.sh encrypts to a public
# key only). Fetch the identity from JHC custody, pass it with --identity, and remove
# it when you are done. If the key is sitting on the box being restored, the
# encryption bought you nothing.
#
# Usage:
#   ./scripts/restore.sh --identity ~/age-key.txt --from s3://bucket/slug/slug-<stamp>.tar.age
#   ./scripts/restore.sh --identity ~/age-key.txt --from ./slug-<stamp>.tar.age [--with-env]
#   ./scripts/restore.sh --identity ~/age-key.txt --latest
#
# This script STOPS the stack and OVERWRITES data. It asks first, every time, and
# `--yes` is the only way to skip the prompt (for the drill's scripted run).

set -euo pipefail

FROM=""
IDENTITY=""
WITH_ENV=0
LATEST=0
ASSUME_YES=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) FROM="$2"; shift 2 ;;
    --identity) IDENTITY="$2"; shift 2 ;;
    --with-env) WITH_ENV=1; shift ;;
    --latest) LATEST=1; shift ;;
    --yes) ASSUME_YES=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."
INSTANCE_DIR="$PWD"

log() { printf '%s  %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { printf 'RESTORE FAILED: %s\n' "$*" >&2; exit 1; }

[[ -f .env ]] || die "no .env in ${INSTANCE_DIR} — a restore needs the instance checked out and configured first (first-deploy.md B5)."
[[ -n "$IDENTITY" ]] || die "--identity <age key file> is required. The key lives in JHC custody, not on this box."
[[ -f "$IDENTITY" ]] || die "identity file not found: ${IDENTITY}"

env_get() { sed -n "s/^$1=//p" .env | tail -n1 | sed 's/^"\(.*\)"$/\1/'; }

SLUG="$(env_get SLUG)"
DATABASE_URL="$(env_get DATABASE_URL)"
B2_BUCKET="$(env_get B2_BUCKET)"
B2_ENDPOINT="$(env_get B2_ENDPOINT)"
AWS_ACCESS_KEY_ID="$(env_get AWS_ACCESS_KEY_ID)"
AWS_SECRET_ACCESS_KEY="$(env_get AWS_SECRET_ACCESS_KEY)"
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY

# The OWNER, never the app role (BACKLOG-0237; v0.9.96 cold review). On a two-role instance
# DATABASE_URL is the least-privilege app role: it owns no table, cannot DROP or CREATE, and on a
# fresh box does not exist until migrate runs. MIGRATION_DATABASE_URL is the owner's; a legacy
# one-role .env has none, and there DATABASE_URL IS the owner. compose up runs migrate, which
# re-provisions the app role and its grants after a restore (core/db_roles.py).
OWNER_URL="$(env_get MIGRATION_DATABASE_URL)"
[[ -n "$OWNER_URL" ]] || OWNER_URL="$DATABASE_URL"
DB_USER="$(printf '%s' "$OWNER_URL" | sed -n 's|.*://\([^:]*\):.*|\1|p')"
DB_NAME="$(printf '%s' "$OWNER_URL" | sed -n 's|.*/\([^/?]*\)$|\1|p')"
[[ -n "$DB_USER" && -n "$DB_NAME" ]] || die "could not parse DB user/name from MIGRATION_DATABASE_URL / DATABASE_URL"

# `aws` is NOT checked here. It is needed only to FETCH an archive from S3 (--latest,
# or --from s3://…), and it is checked at that step. Demanding it up front made a
# restore from a local file impossible on a machine without the CLI — which is a
# recovery-time failure mode, not an inconvenience: the case where you are holding the
# archive on a laptop and the box is gone is exactly the case this script exists for.
# Found by DEPLOY-11's drill, which restores from a local file by design.
for tool in docker age; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed on this box."
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/tailor-restore-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# ---- Locate the archive ----------------------------------------------------

if [[ "$LATEST" -eq 1 ]]; then
  command -v aws >/dev/null 2>&1 || die "aws is not installed on this box (needed for --latest)."
  [[ -n "$B2_BUCKET" && -n "$B2_ENDPOINT" ]] || die "--latest needs B2_BUCKET / B2_ENDPOINT in .env"
  newest="$(aws --endpoint-url "$B2_ENDPOINT" s3 ls "s3://${B2_BUCKET}/${SLUG}/" \
    | awk '{print $4}' | grep -E '\.tar\.age$' | sort | tail -n1 || true)"
  [[ -n "$newest" ]] || die "no archives found under s3://${B2_BUCKET}/${SLUG}/"
  FROM="s3://${B2_BUCKET}/${SLUG}/${newest}"
  log "latest archive: ${FROM}"
fi

[[ -n "$FROM" ]] || die "one of --from or --latest is required"

ARCHIVE="${WORK}/archive.tar.age"
if [[ "$FROM" == s3://* ]]; then
  command -v aws >/dev/null 2>&1 || die "aws is not installed on this box (needed to fetch ${FROM})."
  log "download ${FROM}"
  aws --endpoint-url "$B2_ENDPOINT" s3 cp "$FROM" "$ARCHIVE" --only-show-errors \
    || die "download failed"
else
  [[ -f "$FROM" ]] || die "archive not found: ${FROM}"
  cp "$FROM" "$ARCHIVE"
fi

# ---- Decrypt and inspect BEFORE touching anything --------------------------

log "decrypt + unpack"
age -d -i "$IDENTITY" -o "${WORK}/archive.tar" "$ARCHIVE" \
  || die "decryption failed — wrong identity file, or a corrupted archive."
tar xzf "${WORK}/archive.tar" -C "$WORK" || die "archive did not unpack"

for f in db.dump media.tar.gz MANIFEST; do
  [[ -f "${WORK}/${f}" ]] || die "archive is missing ${f} — do not proceed on a partial backup."
done

# Verify the recorded checksums. A corrupted dump discovered here is an inconvenience;
# discovered after --clean has dropped the schema it is an outage.
log "verify checksums"
current_file=""
while IFS= read -r line; do
  case "$line" in
    *"- file: "*) current_file="${line##*- file: }" ;;
    *"sha256: "*)
      want="${line##*sha256: }"
      got="$(shasum -a 256 "${WORK}/${current_file}" | awk '{print $1}')"
      [[ "$want" == "$got" ]] || die "checksum mismatch on ${current_file} (manifest ${want}, actual ${got})"
      ;;
  esac
done < "${WORK}/MANIFEST"
log "checksums OK"

echo
echo "=============== MANIFEST ==============="
cat "${WORK}/MANIFEST"
echo "========================================"
echo

# ---- Confirm ---------------------------------------------------------------

if [[ "$ASSUME_YES" -eq 0 ]]; then
  cat <<EOF
This will, in ${INSTANCE_DIR}:
  1. stop the stack (docker compose down — WITHOUT -v)
  2. DROP and reload every table in the '${DB_NAME}' database from db.dump
  3. DELETE the current contents of the media volume and replace them from media.tar.gz
$( [[ "$WITH_ENV" -eq 1 ]] && echo "  4. OVERWRITE .env with the archived copy" )

Any content authored since this backup was taken will be gone.
EOF
  # `read` returns non-zero at EOF, and under `set -e` that exits the script HERE —
  # silently, before the refusal message below. Someone running this from a pipeline or
  # a cron shell would see a destructive tool stop with no explanation and no clue
  # whether it had already done something. Handle EOF explicitly and say so.
  if ! read -r -p "Type the slug ('${SLUG}') to proceed: " confirm; then
    die "no answer on stdin (not a terminal?) — not confirmed, nothing was changed."
  fi
  [[ "$confirm" == "$SLUG" ]] || die "not confirmed — nothing was changed."
fi

# ---- Restore ---------------------------------------------------------------

log "stopping the stack (no -v: that would delete the very volume we are restoring into)"
docker compose down

if [[ "$WITH_ENV" -eq 1 ]]; then
  cp .env ".env.pre-restore-$(date -u +%Y%m%dT%H%M%SZ)"
  cp "${WORK}/env" .env
  chmod 600 .env
  log ".env replaced (previous copy kept alongside)"
fi

log "starting postgres alone"
docker compose up -d postgres
until docker compose exec -T postgres pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; do
  sleep 2
done

# Resolve the media volume BEFORE the database is touched.
#
# This step creates the backend container to ask what is mounted at /data/media —
# asking rather than guessing `<project>_media-data`, because compose derives the
# project name from the directory and a guess breaks the first time a box uses a
# different path. But creating that container can PULL, and a pull can fail:
# registry outage, revoked credential, no network — precisely the conditions of a
# real disaster. Run after pg_restore, that failure strands the instance with a
# restored database and no media, which is the worst of the three possible states.
# Run first, the same failure costs nothing: the database is still untouched.
# Found by DEPLOY-11's drill, where the pull failed for a mundane local reason and
# left exactly that half-restored instance.
log "resolving the media volume"
docker compose create backend >/dev/null \
  || die "could not create the backend container to resolve the media volume — if this is a registry/pull failure, fix that first. NOTHING has been restored yet."
BACKEND_CID="$(docker compose ps -aq backend)"
MEDIA_VOL="$(docker inspect "$BACKEND_CID" \
  --format '{{range .Mounts}}{{if eq .Destination "/data/media"}}{{.Name}}{{end}}{{end}}')"
[[ -n "$MEDIA_VOL" ]] || die "no volume mounted at /data/media — cannot restore uploads. NOTHING has been restored yet."
log "media volume: ${MEDIA_VOL}"

# --clean --if-exists so a restore onto a populated database works; without them
# pg_restore fails on every existing object and leaves a half-restored schema.
log "pg_restore into ${DB_NAME}"
docker compose exec -T postgres pg_restore \
  --clean --if-exists --no-owner --no-privileges \
  -U "$DB_USER" -d "$DB_NAME" < "${WORK}/db.dump" \
  || die "pg_restore failed — the database is in an indeterminate state. Do NOT start the stack; investigate."

log "restoring the media volume"
docker run --rm \
  -v "${MEDIA_VOL}:/data" \
  -v "${WORK}:/in:ro" \
  alpine:3 sh -c 'rm -rf /data/* /data/..?* /data/.[!.]* 2>/dev/null; tar xzf /in/media.tar.gz -C /data' \
  || die "media restore failed"

log "starting the full stack"
docker compose up -d

attempt=0
until docker compose exec -T backend python -c \
    "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health').status==200 else 1)" \
    2>/dev/null; do
  attempt=$((attempt + 1))
  if [[ $attempt -ge 24 ]]; then
    die "backend health did not go green after restore. Check: docker compose logs migrate backend"
  fi
  sleep 5
done

cat <<EOF

$(log "restore complete")

Verify by hand before calling this done — a green health check is not a restored site:
  - https://\$(sed -n 's/^DOMAIN=//p' .env) renders, with its images
  - log in at /login with the credentials that were current AT BACKUP TIME
    (the archived .env carries the bcrypt hash from then; if you did not use
    --with-env, the password is whatever the CURRENT .env says)
  - /workbench lists the pages you expect, at the counts you expect

Record the measured RTO in the deploy record. If it exceeds the 4h claim in
disaster-recovery.md, change the claim — not the measurement.
EOF
