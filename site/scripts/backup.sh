#!/usr/bin/env bash
# backup.sh — one night's complete backup of this instance, encrypted, to Backblaze B2.
#
# Produces ONE artifact per run, not three, because a restore needs all of it and a
# set of three files is a set that can be two files by the time you need it:
#
#     <slug>-<UTC timestamp>.tar.age
#       ├── db.dump            pg_dump -Fc of the instance database
#       ├── media.tar.gz       the media-data VOLUME (see below — this is the part
#       │                      a directory backup silently misses)
#       ├── env                the .env, which no restore can proceed without
#       └── MANIFEST           repo sha, pinned image digests, sizes, sha256s
#
# The MANIFEST is what makes this a Path R artifact rather than just a dump: with the
# repo sha and the image digests recorded alongside the data, the exact site can be
# rebuilt (ADR-0053). Without them you can restore the content and still not know
# which build served it.
#
# WHY THE MEDIA VOLUME NEEDS ITS OWN STEP: client uploads live in a Docker NAMED
# VOLUME (`media-data`, mounted at /data/media), not under /srv/<slug>. A tar of the
# instance directory captures the database and the config and NOT ONE IMAGE. This is
# the single most dangerous gap in a naive backup of a Tailor instance, and it stays
# dangerous because everything looks fine until a restore.
#
# ENCRYPTION: the archive is encrypted with `age` to a recipient PUBLIC key. The box
# holds only the public key, so it can encrypt backups and cannot read them. The
# private key lives in JHC custody (disaster-recovery.md, Master key custody) — a
# compromised box therefore cannot decrypt its own history, which is the point.
#
# DESTINATION: Backblaze B2 via its S3-compatible API, using the aws CLI. B2 is the
# decision (Curation precedent); the S3 client is a robustness choice — `aws s3` has
# a stable command surface, while the native b2 CLI renamed its verbs between v3 and
# v4 and a backup script that breaks on a CLI upgrade is worse than no script.
#
# Usage:
#   ./scripts/backup.sh                    # normal run (this is what cron calls)
#   ./scripts/backup.sh --dry-run          # do everything except upload and prune
#   ./scripts/backup.sh --dry-run --out .  # ...and keep the archive, mode 600
#
# --out is what makes a credential-free restore rehearsal possible: without it the
# archive lives only in a temp dir the EXIT trap deletes (DEPLOY-11).
#
# Required in .env (see .env.template):
#   B2_BUCKET, B2_ENDPOINT, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
#   BACKUP_AGE_RECIPIENT
#
# Exit codes: 0 ok · 1 failure · 2 succeeded but the size check wants a human.

set -euo pipefail

DRY_RUN=0
OUT_DIR=""
# `die` is not defined yet (it needs the instance dir), so argument errors exit directly.
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --out)
      OUT_DIR="${2:-}"
      [[ -n "$OUT_DIR" ]] || { printf 'BACKUP FAILED: --out needs a directory\n' >&2; exit 1; }
      shift 2 ;;
    *) printf 'BACKUP FAILED: unknown argument %s\n' "$1" >&2; exit 1 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."
INSTANCE_DIR="$PWD"

log() { printf '%s  %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { printf 'BACKUP FAILED: %s\n' "$*" >&2; exit 1; }

[[ -f .env ]] || die "no .env in ${INSTANCE_DIR}"

# Read .env without sourcing it: the file contains a bcrypt hash full of $ and
# other characters a shell would happily interpret.
env_get() { sed -n "s/^$1=//p" .env | tail -n1 | sed 's/^"\(.*\)"$/\1/'; }

SLUG="$(env_get SLUG)"
DATABASE_URL="$(env_get DATABASE_URL)"
B2_BUCKET="$(env_get B2_BUCKET)"
B2_ENDPOINT="$(env_get B2_ENDPOINT)"
AGE_RECIPIENT="$(env_get BACKUP_AGE_RECIPIENT)"
AWS_ACCESS_KEY_ID="$(env_get AWS_ACCESS_KEY_ID)"
AWS_SECRET_ACCESS_KEY="$(env_get AWS_SECRET_ACCESS_KEY)"
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY

[[ -n "$SLUG" ]] || die "SLUG missing from .env"

# Fail closed on a missing recipient rather than uploading plaintext. An unencrypted
# backup that nobody noticed is the failure this check exists to prevent.
[[ -n "$AGE_RECIPIENT" ]] || die "BACKUP_AGE_RECIPIENT is not set — refusing to write an unencrypted backup."

# `aws` is checked with the upload, not here: a --dry-run builds and encrypts the
# archive and never invokes it, so demanding it up front made the one run that needs
# no credentials impossible on a machine without the CLI. Found by DEPLOY-11's drill,
# which is exactly the run that has no bucket to talk to.
for tool in docker age; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed on this box."
done

if [[ "$DRY_RUN" -eq 0 ]]; then
  command -v aws >/dev/null 2>&1 || die "aws is not installed on this box."
  [[ -n "$B2_BUCKET" && -n "$B2_ENDPOINT" ]] || die "B2_BUCKET / B2_ENDPOINT missing from .env"
  [[ -n "$AWS_ACCESS_KEY_ID" && -n "$AWS_SECRET_ACCESS_KEY" ]] || die "B2 application key missing from .env"
fi

# DB name and user come out of DATABASE_URL so there is exactly one source of truth
# for them. Shape: postgresql+asyncpg://USER:PASSWORD@postgres:5432/DBNAME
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

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_NAME="${SLUG}-${STAMP}.tar.age"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/tailor-backup-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

log "backup ${SLUG} → ${ARCHIVE_NAME}"

# ---- 1. Database ------------------------------------------------------------
# -Fc (custom format) because pg_restore can then be selective and parallel. A plain
# SQL dump restores only as a whole.
log "pg_dump (-Fc) ${DB_NAME}"
docker compose exec -T postgres pg_dump -U "$DB_USER" -Fc "$DB_NAME" > "${WORK}/db.dump" \
  || die "pg_dump failed — is the postgres service up?"
[[ -s "${WORK}/db.dump" ]] || die "pg_dump produced an empty file"

# ---- 2. Media volume -------------------------------------------------------
# Resolve the volume by asking the running container what is mounted at /data/media,
# rather than guessing "<project>_media-data". Compose derives the project name from
# the directory, so a guess breaks the first time a box uses a different path.
BACKEND_CID="$(docker compose ps -q backend || true)"
[[ -n "$BACKEND_CID" ]] || die "backend container is not running — cannot resolve the media volume"
MEDIA_VOL="$(docker inspect "$BACKEND_CID" \
  --format '{{range .Mounts}}{{if eq .Destination "/data/media"}}{{.Name}}{{end}}{{end}}')"
[[ -n "$MEDIA_VOL" ]] || die "no volume mounted at /data/media — client uploads would NOT be backed up"

log "tar media volume ${MEDIA_VOL}"
docker run --rm \
  -v "${MEDIA_VOL}:/data:ro" \
  -v "${WORK}:/out" \
  alpine:3 tar czf /out/media.tar.gz -C /data . \
  || die "media volume tar failed"

# ---- 3. .env ---------------------------------------------------------------
cp .env "${WORK}/env"

# ---- 4. Manifest -----------------------------------------------------------
# The box holds deployment ARTIFACTS, not a git checkout — it never builds
# (ADR-0052), and the org disables deploy keys so it cannot clone a private repo
# anyway (found on the DEPLOY-11 drill). The deploy writes the sha into .env;
# `git rev-parse` is the fallback for a box that does happen to have a checkout.
REPO_SHA="$(env_get INSTANCE_REPO_SHA)"
[[ -z "$REPO_SHA" ]] && REPO_SHA="$(git rev-parse HEAD 2>/dev/null || echo unknown)"
{
  echo "slug: ${SLUG}"
  echo "taken_at: ${STAMP}"
  echo "repo_sha: ${REPO_SHA}"
  echo "backend_image: $(env_get BACKEND_IMAGE)"
  echo "frontend_image: $(env_get FRONTEND_IMAGE)"
  echo "media_volume: ${MEDIA_VOL}"
  echo "db_name: ${DB_NAME}"
  echo "contents:"
  for f in db.dump media.tar.gz env; do
    size="$(wc -c < "${WORK}/${f}" | tr -d ' ')"
    sha="$(shasum -a 256 "${WORK}/${f}" | awk '{print $1}')"
    echo "  - file: ${f}"
    echo "    bytes: ${size}"
    echo "    sha256: ${sha}"
  done
} > "${WORK}/MANIFEST"

# A backup whose image digests are unknown can restore the content but not the build.
# Warn rather than fail: an instance deployed before the pin step still deserves a backup.
if ! grep -q '^backend_image: .\+' "${WORK}/MANIFEST"; then
  log "WARNING: no pinned image digests in .env — run ./scripts/check-images.sh --pin (B6)."
fi

# ---- 5. One archive, encrypted ---------------------------------------------
log "encrypt to age recipient"
tar czf - -C "$WORK" db.dump media.tar.gz env MANIFEST \
  | age -r "$AGE_RECIPIENT" -o "${WORK}/${ARCHIVE_NAME}" \
  || die "age encryption failed"

ARCHIVE_BYTES="$(wc -c < "${WORK}/${ARCHIVE_NAME}" | tr -d ' ')"
log "archive ${ARCHIVE_BYTES} bytes"

# ---- 5b. Keep a local copy, if asked ---------------------------------------
# WORK is a mktemp dir removed by the EXIT trap. Without this, the archive that a
# --dry-run just built and encrypted is deleted on the way out — so the one run that
# needs no credentials left nothing to restore FROM, and the credential-free rehearsal
# was impossible. Found by DEPLOY-11's drill.
#
# Mode 600: the archive contains the instance .env (JWT_SECRET) and every bcrypt hash.
# It is the highest-value single artifact this system produces (threat model T-I9) and
# it must not land group- or world-readable because someone ran the script in /tmp.
if [[ -n "$OUT_DIR" ]]; then
  mkdir -p "$OUT_DIR" || die "cannot create --out directory ${OUT_DIR}"
  cp "${WORK}/${ARCHIVE_NAME}" "${OUT_DIR}/${ARCHIVE_NAME}" \
    || die "could not write the archive to ${OUT_DIR}"
  chmod 600 "${OUT_DIR}/${ARCHIVE_NAME}"
  log "archive kept at ${OUT_DIR}/${ARCHIVE_NAME}"
fi

# ---- 6. Size-drop check (AC-06.3) -----------------------------------------
# A backup that silently shrank is the classic silent failure: it keeps succeeding,
# and the thing it stopped capturing is only discovered at restore time.
STATE_FILE="${INSTANCE_DIR}/.backup-state"
SIZE_ALERT=0
if [[ -f "$STATE_FILE" ]]; then
  PREV_BYTES="$(sed -n 's/^last_bytes=//p' "$STATE_FILE" | tail -n1)"
  if [[ -n "$PREV_BYTES" && "$PREV_BYTES" -gt 0 ]]; then
    # >20% smaller than last time. Integer arithmetic: bytes*100 < prev*80.
    if (( ARCHIVE_BYTES * 100 < PREV_BYTES * 80 )); then
      log "SIZE ALERT: ${ARCHIVE_BYTES} bytes is >20% smaller than the previous ${PREV_BYTES}."
      log "  This is what a backup looks like when it has quietly stopped capturing"
      log "  something. Do not dismiss it without finding the cause."
      SIZE_ALERT=1
    fi
  fi
fi

# ---- 7. Upload -------------------------------------------------------------
S3_URI="s3://${B2_BUCKET}/${SLUG}/${ARCHIVE_NAME}"
if [[ "$DRY_RUN" -eq 1 ]]; then
  log "DRY RUN — would upload to ${S3_URI}"
else
  log "upload → ${S3_URI}"
  aws --endpoint-url "$B2_ENDPOINT" s3 cp "${WORK}/${ARCHIVE_NAME}" "$S3_URI" --only-show-errors \
    || die "upload to B2 failed"

  # Verify by asking the remote what it has, not by trusting cp's exit code.
  remote_bytes="$(aws --endpoint-url "$B2_ENDPOINT" s3 ls "$S3_URI" | awk '{print $3}' | tail -n1)"
  [[ "$remote_bytes" == "$ARCHIVE_BYTES" ]] \
    || die "uploaded size ${remote_bytes:-none} != local ${ARCHIVE_BYTES}"
  log "upload verified"

  printf 'last_bytes=%s\nlast_run=%s\nlast_object=%s\n' \
    "$ARCHIVE_BYTES" "$STAMP" "$S3_URI" > "$STATE_FILE"
fi

# ---- 8. Retention ----------------------------------------------------------
# 30 dailies, plus the first backup of each month for 12 months. Pruning runs AFTER
# a verified upload, never before: the newest good copy must exist before an old one
# is deleted.
if [[ "$DRY_RUN" -eq 0 ]]; then
  log "prune (keep 30 daily + first-of-month × 12)"
  all_keys="$(aws --endpoint-url "$B2_ENDPOINT" s3 ls "s3://${B2_BUCKET}/${SLUG}/" \
    | awk '{print $4}' | grep -E '\.tar\.age$' | sort || true)"

  keep_file="${WORK}/keep"
  : > "$keep_file"
  printf '%s\n' "$all_keys" | tail -n 30 >> "$keep_file"
  # First archive of each month, newest 12 months.
  printf '%s\n' "$all_keys" | awk -F'-' '{print substr($NF,1,6), $0}' \
    | sort -k1,1 -k2,2 | awk '!seen[$1]++ {print $2}' | tail -n 12 >> "$keep_file"
  sort -u "$keep_file" -o "$keep_file"

  pruned=0
  while read -r key; do
    [[ -z "$key" ]] && continue
    grep -qxF "$key" "$keep_file" && continue
    aws --endpoint-url "$B2_ENDPOINT" s3 rm "s3://${B2_BUCKET}/${SLUG}/${key}" --only-show-errors
    pruned=$((pruned + 1))
  done <<< "$all_keys"
  log "pruned ${pruned} old archive(s)"
fi

log "done"
if [[ "$SIZE_ALERT" -eq 1 ]]; then
  echo "BACKUP SUCCEEDED WITH A SIZE ALERT — see above. Exit 2 so cron mails a human." >&2
  exit 2
fi
