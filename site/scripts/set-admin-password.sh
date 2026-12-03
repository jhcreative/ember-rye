#!/usr/bin/env bash
# set-admin-password.sh — set this instance's workbench admin credential in BOTH
# `.env` and the database, record the plaintext, and PROVE the login works.
#
# Why this exists (BACKLOG-0089). `importer --replace` reloads the `users` table from
# the export, so after any import the admin row carries the SOURCE instance's password
# — not the one this box's `.env` declares. `first-deploy.md` B10 says to log in with
# `ADMIN_EMAIL` and the `.env` password, and on an imported instance that instruction is
# silently false. Correcting it by hand is worse: on curationapp.com the row was set to
# `.env`'s hash, whose plaintext had never been written down anywhere, which locked the
# operator out of a live client-facing box whose `/forgot-password` was unconfigured and
# which had no backup. Every automated gate passed.
#
# So this script is deliberately the ONE path, and it does all four things together —
# because doing three of them is what caused the incident:
#   1. writes the hash to `.env`, SINGLE-QUOTED (see the trap below)
#   2. writes the same hash to the `users` row
#   3. hands you the plaintext, once, to store
#   4. verifies a real login against the real auth path before it claims success
#
# THE QUOTING TRAP, paid for once already. `.env`'s value MUST be single-quoted.
# Written bare, docker compose reads `$2b$12$…` as variable interpolation and injects a
# mangled hash (`The "dAGNARHbv4hYdG" variable is not set`). A running container keeps
# its start-time environment, so the damage is invisible until the next restart — the
# login then fails with no recent change to blame.
#
# Usage, from the instance directory on the box:
#   ./scripts/set-admin-password.sh                 # generate a strong password and set it
#   ./scripts/set-admin-password.sh --stdin         # read the password from stdin instead
#   ./scripts/set-admin-password.sh --verify-only   # B10's gate — prove a login SUCCEEDS
#
# The password is never passed on the command line: argv is world-readable in `ps` and
# lands in shell history. `--stdin` or generated, nothing else.
#
# Requires: the instance up (`postgres` and `backend` healthy). bcrypt comes from the
# backend image, so the box needs no python packages of its own.

set -euo pipefail

MODE="generate"
case "${1:-}" in
  "") ;;
  --stdin) MODE="stdin" ;;
  --verify-only) MODE="verify" ;;
  *) printf 'SET-ADMIN-PASSWORD FAILED: unknown argument %s\n' "$1" >&2; exit 1 ;;
esac

cd "$(dirname "${BASH_SOURCE[0]}")/.."

log() { printf '%s  %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { printf 'SET-ADMIN-PASSWORD FAILED: %s\n' "$*" >&2; exit 1; }

[[ -f .env ]] || die "no .env in $PWD — run this from the instance directory"

# Read .env without sourcing it: the file holds a bcrypt hash full of characters a shell
# would interpret. Strips BOTH quote styles — the hash is single-quoted (above) while
# other values may be double-quoted.
env_get() {
  sed -n "s/^$1=//p" .env | tail -n1 | sed "s/^\"\(.*\)\"$/\1/; s/^'\(.*\)'$/\1/"
}

ADMIN_EMAIL="$(env_get ADMIN_EMAIL)"
DATABASE_URL="$(env_get DATABASE_URL)"
[[ -n "$ADMIN_EMAIL" ]] || die "ADMIN_EMAIL missing from .env"
[[ -n "$DATABASE_URL" ]] || die "DATABASE_URL missing from .env"

# One source of truth for the DB identity, same derivation as backup.sh.
DB_USER="$(printf '%s' "$DATABASE_URL" | sed -n 's|.*://\([^:]*\):.*|\1|p')"
DB_NAME="$(printf '%s' "$DATABASE_URL" | sed -n 's|.*/\([^/?]*\)$|\1|p')"
[[ -n "$DB_USER" && -n "$DB_NAME" ]] || die "could not parse DB user/name from DATABASE_URL"

docker compose ps --status running --services 2>/dev/null | grep -qx backend \
  || die "the backend service is not running — bcrypt and the verify step both need it"

# Verify by driving the REAL auth path in-process: user lookup, status check, bcrypt
# verify, the lot. Deliberately not a curl at the public URL — that would make the gate
# depend on DNS and TLS, which have their own gates, and this one must be runnable
# before the domain resolves. Password arrives via env, never argv.
verify_login() {
  local pw="$1"
  TAILOR_VERIFY_PW="$pw" TAILOR_VERIFY_EMAIL="$ADMIN_EMAIL" \
  docker compose exec -T \
    -e TAILOR_VERIFY_PW -e TAILOR_VERIFY_EMAIL \
    backend python - <<'PY'
import asyncio, os, sys

from core.auth import authenticate_user
from core.db import async_session_factory

async def main() -> int:
    async with async_session_factory() as session:
        user = await authenticate_user(
            os.environ["TAILOR_VERIFY_EMAIL"], os.environ["TAILOR_VERIFY_PW"], session
        )
    if user is None:
        print("VERIFY: the credential does NOT authenticate", file=sys.stderr)
        return 1
    print(f"VERIFY: ok — {user.email} authenticates, role={user.role}, status={user.status}")
    return 0

raise SystemExit(asyncio.run(main()))
PY
}

if [[ "$MODE" == "verify" ]]; then
  # B10's gate. The old gate asserted only that /workbench REDIRECTS when logged out —
  # it passed on curationapp.com while the positive half was broken, which is the
  # "a gate that cannot fail is read as evidence" shape (BACKLOG-0040).
  printf 'Password for %s (input hidden): ' "$ADMIN_EMAIL" >&2
  read -rs VERIFY_PW; printf '\n' >&2
  [[ -n "$VERIFY_PW" ]] || die "no password given"
  verify_login "$VERIFY_PW" || die "B10 gate: this credential cannot log in"
  log "B10 gate passed — the admin credential authenticates."
  exit 0
fi

if [[ "$MODE" == "stdin" ]]; then
  IFS= read -r NEW_PW || true
  [[ -n "$NEW_PW" ]] || die "--stdin given but nothing was read"
else
  # 28 chars from the same CSPRNG the app trusts. Generated inside the container so the
  # box needs no python packages, and never written to a file we do not control.
  # LONGER, FROM A TRANSCRIBABLE ALPHABET — not shorter from a clever one (2026-08-13).
  #
  # This generated `!@#%^&*-_=+` at 28 chars on its first day and it went wrong twice, the
  # same way both times: the credential was CORRECT on the server — it authenticated over
  # the API — and failed when a human moved it into a masked browser field. A password box
  # shows dots, so a clipped or altered character is invisible exactly where you need to
  # see it, and the failure presents as "the password doesn't work", which sends the
  # operator hunting a login bug that is not there. That cost an hour today.
  #
  # 40 characters of [a-zA-Z0-9] is ~238 bits — MORE than 28 of the mixed set (~178), so
  # this is not a security trade. Punctuation was buying entropy we can get for free from
  # length, at the price of the one operation this password must survive: being copied,
  # once, by a person.
  #
  # Also removed: the lookalikes 0/O and 1/l/I. They are only read wrong when someone
  # types it by hand, which is the case we most need to keep working.
  NEW_PW="$(docker compose exec -T backend python -c "
import secrets, string
alphabet = ''.join(c for c in string.ascii_letters + string.digits if c not in '0O1lI')
print(''.join(secrets.choice(alphabet) for _ in range(40)))
" | tr -d '\r\n')"
  [[ ${#NEW_PW} -eq 40 ]] || die "password generation returned an unexpected value"
  # Shell-safe by construction now, but assert it rather than trust it: this value is
  # about to cross an ssh boundary and be written into a file docker compose interpolates.
  [[ "$NEW_PW" =~ ^[A-Za-z0-9]+$ ]] || die "generated password contains characters this script does not promise to carry"
fi

NEW_HASH="$(TAILOR_NEW_PW="$NEW_PW" docker compose exec -T -e TAILOR_NEW_PW backend python -c "
import bcrypt, os
print(bcrypt.hashpw(os.environ['TAILOR_NEW_PW'].encode(), bcrypt.gensalt(rounds=12)).decode())
" | tr -d '\r\n')"
case "$NEW_HASH" in
  # shellcheck disable=SC2016  # `$2b$` is the literal bcrypt prefix, not an expansion
  '$2b$'*) ;;
  *) die "hashing did not return a bcrypt hash" ;;
esac

# --- 1. .env, single-quoted ---------------------------------------------------------
# awk via ENVIRON rather than sed: the hash is full of `$`, `/` and `.`, every one of
# which sed would treat as syntax in either the pattern or the replacement.
TMP_ENV="$(mktemp)"
trap 'rm -f "$TMP_ENV"' EXIT
NEW_HASH="$NEW_HASH" awk '
  BEGIN { h = ENVIRON["NEW_HASH"]; q = sprintf("%c", 39); found = 0 }
  /^ADMIN_PASSWORD_HASH=/ { print "ADMIN_PASSWORD_HASH=" q h q; found = 1; next }
  { print }
  END { if (!found) exit 3 }
' .env > "$TMP_ENV" || die "ADMIN_PASSWORD_HASH is not present in .env — refusing to append blindly"

cat "$TMP_ENV" > .env          # preserve the original inode, ownership and mode
chmod 600 .env

# The trap that made this script necessary: prove compose reads the file cleanly rather
# than assuming the quoting worked.
if docker compose config 2>&1 >/dev/null | grep -q "variable is not set"; then
  die "docker compose is interpolating the new .env — the hash quoting is wrong. .env is now suspect; restore it before restarting anything."
fi

# --- 2. the users row ---------------------------------------------------------------
# Both halves or neither: an .env that disagrees with the database is exactly the state
# that produced the incident. `RETURNING` makes "matched no row" loud — a typo'd
# ADMIN_EMAIL would otherwise report success having changed nothing.
UPDATED="$(printf "update users set password_hash = '%s', updated_at = now() where email = '%s' returning email;" \
  "$NEW_HASH" "$ADMIN_EMAIL" \
  | docker compose exec -T postgres psql -U "$DB_USER" -d "$DB_NAME" -At -v ON_ERROR_STOP=1 -f - \
  | head -n1)"
[[ "$UPDATED" == "$ADMIN_EMAIL" ]] \
  || die "no users row matched ${ADMIN_EMAIL} — .env has been updated but the database has NOT. Fix the email and re-run."

# --- 3. prove it, before claiming anything ------------------------------------------
verify_login "$NEW_PW" || die "the credential was written but does NOT authenticate — do not log out"

# --- 4. hand it over -----------------------------------------------------------------
log "admin credential set for ${ADMIN_EMAIL} (.env + database, verified)"
if [[ "$MODE" == "generate" ]]; then
  cat <<BANNER

  ┌─ STORE THIS NOW — it is shown once and is recoverable from nowhere ─┐

    email     ${ADMIN_EMAIL}
    password  ${NEW_PW}

  Put it in your secrets store before you close this terminal. This
  instance's /forgot-password is only a recovery path if RESEND_API_KEY,
  RESEND_FROM_EMAIL and APP_BASE_URL are set — check, do not assume.

  └────────────────────────────────────────────────────────────────────┘

BANNER
fi
