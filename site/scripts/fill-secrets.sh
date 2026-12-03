#!/usr/bin/env bash
# fill-secrets.sh — generate the three secrets and write a working .env.
#
# Replaces the manual `openssl rand` × N + bcrypt-by-hand workflow with one
# command. Three distinct values, four placeholder positions: the DB password
# is placed in BOTH DATABASE_URL and POSTGRES_PASSWORD with the same bytes
# (which is what the running stack requires). Operators running this script
# never have to think about the constraint — it's mechanical.
#
# Usage: from inside the instance directory:
#   ./scripts/fill-secrets.sh
#   ./scripts/fill-secrets.sh --out ~/jhc/secrets/<site>/prod-<slug>.env \
#       --generated-admin ~/jhc/secrets/<site>/prod-<slug>-admin.env
#
# --out writes the file there instead of ./.env (BACKLOG-0520): a box's .env is born in the secrets store and shipped
# from it (provision-site.sh --env-file), so the local instance's .env is never moved to make room for it.
# --generated-admin makes the admin password instead of asking for one: 40 characters of [A-Za-z0-9] minus the
# lookalikes (set-admin-password.sh's alphabet, ~238 bits, so there is nothing to breach-screen), written into that file
# as ADMIN_EMAIL= / ADMIN_PASSWORD= lines, mode 0600, and never printed. A file that already holds one is reused; a file
# in any other shape is refused, never replaced (it may be the only record of a live box's password).
#
# Refuses to overwrite an existing output file. Remove it first to regenerate.
# Mode 0600 on the resulting file. Verifies grep -c '<' returns 0.

set -euo pipefail

# Operate from the instance root regardless of where the script is invoked.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTANCE_DIR="$(dirname "$SCRIPT_DIR")"
cd "$INSTANCE_DIR"

OUT=".env"
GEN_ADMIN=""
while [ $# -gt 0 ]; do
    case "$1" in
        --out) OUT="$2"; shift 2 ;;
        --generated-admin) GEN_ADMIN="$2"; shift 2 ;;
        *) echo "error: unknown argument: $1" >&2; exit 2 ;;
    esac
done
umask 077

if [ ! -f .env.template ]; then
    echo "error: .env.template not found in $INSTANCE_DIR" >&2
    echo "       run this script from inside an instance directory scaffolded by Tailor" >&2
    exit 2
fi

if [ -f "$OUT" ]; then
    echo "error: $OUT already exists — refusing to overwrite" >&2
    echo "       remove it first if you intentionally want to regenerate secrets" >&2
    echo "       (rotating secrets without coordinating the change is a real footgun)" >&2
    exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
    echo "error: python3 is required for password hashing." >&2
    exit 2
fi

if ! command -v openssl >/dev/null 2>&1; then
    echo "error: openssl is required for this script." >&2
    exit 2
fi

# bcrypt is the load-bearing dependency. If missing, offer to install it for
# the operator — modern macOS / Linux Pythons all ship pip; one prompt + one
# pip install gets us through. The operator can decline if they prefer to
# manage their Python environment manually (Tailor doesn't pollute it without
# consent). Falls back through --user (preferred) and --break-system-packages
# (PEP 668 systems) before giving up.
if ! python3 -c "import bcrypt" 2>/dev/null; then
    if ! python3 -m pip --version >/dev/null 2>&1; then
        echo "error: Python's bcrypt module is missing AND pip is not available." >&2
        echo "       enable pip first: python3 -m ensurepip --user" >&2
        echo "       then install bcrypt: python3 -m pip install --user bcrypt" >&2
        exit 2
    fi
    cat <<'EOF'
Python's bcrypt module is missing — required to hash the admin password.
I can install it for you with:
  python3 -m pip install --user bcrypt

This puts bcrypt in your user site-packages; nothing system-wide changes,
no other dependencies pulled in. (Or decline and install it yourself;
this script will exit and you can re-run when ready.)

EOF
    read -r -p "Install bcrypt now? [Y/n]: " consent
    case "${consent:-Y}" in
        [Yy]*|"")
            echo "  Installing bcrypt..."
            installed=0
            if python3 -m pip install --quiet --user bcrypt 2>/dev/null; then
                installed=1
            elif python3 -m pip install --quiet --break-system-packages --user bcrypt 2>/dev/null; then
                installed=1
            fi
            if [ "$installed" -ne 1 ] || ! python3 -c "import bcrypt" 2>/dev/null; then
                echo "error: failed to install bcrypt automatically." >&2
                echo "       try manually:" >&2
                echo "         python3 -m pip install --user bcrypt" >&2
                echo "         python3 -m pip install --break-system-packages --user bcrypt" >&2
                echo "       or in a venv:" >&2
                echo "         python3 -m venv .venv && .venv/bin/pip install bcrypt" >&2
                echo "         then rerun: .venv/bin/python -c 'import bcrypt' && ./scripts/fill-secrets.sh" >&2
                exit 2
            fi
            echo "  ✓ bcrypt installed."
            echo
            ;;
        *)
            echo "  Skipping. Install bcrypt and re-run ./scripts/fill-secrets.sh when ready." >&2
            exit 2
            ;;
    esac
fi

# Breach screening for the bootstrap admin password (BACKLOG-0001).
#
# The running app screens every password chosen through the reset flow
# (core/password_screening.py). The bootstrap admin password does NOT go through
# that flow — it arrives here, is bcrypted, and lands in .env as a hash. Without
# this function the single most privileged credential on a client's site would be
# the one password nobody checked.
#
# Same k-anonymity contract as the backend: SHA-1 the candidate, send only the
# first five hex characters, compare the suffix locally. The password never leaves
# this machine, and neither does a full hash of it. Written with `printf` into a
# pipe rather than passed as an argument, so it never appears in the process list.
#
# Exit codes: 0 breached · 1 clean · 2 could not check.
screen_password_breach() {
    local candidate="$1" digest prefix suffix response line count sha_cmd

    if command -v shasum >/dev/null 2>&1; then
        sha_cmd="shasum -a 1"
    elif command -v sha1sum >/dev/null 2>&1; then
        sha_cmd="sha1sum"
    else
        return 2
    fi
    command -v curl >/dev/null 2>&1 || return 2

    digest=$(printf '%s' "$candidate" | $sha_cmd | cut -d' ' -f1 | tr '[:lower:]' '[:upper:]')
    prefix="${digest:0:5}"
    suffix="${digest:5}"

    # --fail so an HTTP error is a non-zero exit rather than an error page we would
    # then scan for suffixes and, finding none, call clean. Add-Padding keeps the
    # response size from narrowing the bucket for anyone watching the wire.
    response=$(curl -sS --fail --max-time 5 \
        -H 'Add-Padding: true' \
        -H 'User-Agent: tailor-fill-secrets' \
        "https://api.pwnedpasswords.com/range/${prefix}" 2>/dev/null) || return 2

    while IFS= read -r line; do
        line="${line%$'\r'}"
        [ "${line%%:*}" = "$suffix" ] || continue
        count="${line#*:}"
        # Padding entries come back with a count of ZERO and are not breaches.
        # Matching the suffix alone would reject a password that was never leaked.
        [ "$count" -gt 0 ] 2>/dev/null && return 0
    done <<EOF
$response
EOF
    return 1
}

# Step 1 — admin password.
# TAILOR_DEV_PASSWORD env var bypasses the interactive prompt for local dev
# (re-scaffold without stopping to type). Never set this in production.
#
# ADMIN_PASS is accepted as a fallback because that is the name the JHC dev
# credential file actually uses (`~/jhc/secrets/tailor-dev.env`). Sourcing that file
# and running this script LOOKS like it should work and silently does not: the
# variable this script reads is never set, so it falls through to the interactive
# path, hits the `! -t 0` guard below, and exits 2 with the error on stderr. Run
# through any non-TTY wrapper, that error is invisible and the symptom is "nothing
# happened" — which cost a build most of an evening on 2026-08-11.
#
# The fix belongs here rather than in the credential file: this script is the thing
# that keeps meeting that file, and a second copy of a secret's name in a second
# place is one more thing to keep in sync.
DEV_PASSWORD="${TAILOR_DEV_PASSWORD:-${ADMIN_PASS:-}}"
if [ -n "$GEN_ADMIN" ]; then
    # Generated, for a box (BACKLOG-0520). The password goes from the CSPRNG into the file and from the file into
    # the hash below; it is never on a screen or in argv.
    # Orly N-3: defends a credential file this script did not write. set-admin-password.sh's banner shape
    # (`email …` / `password …`) is one set-esp.sh accepts, and it may be the only record of a live box's password;
    # replacing it with a new one would lose that. Refused and named, as provision-site.sh Phase 4d does.
    if [ -s "$GEN_ADMIN" ] && ! grep -q '^ADMIN_PASSWORD=[A-Za-z0-9]\{40\}$' "$GEN_ADMIN" 2>/dev/null; then
        echo "error: $GEN_ADMIN exists but holds no generated ADMIN_PASSWORD line — refusing to replace it" >&2
        echo "       it may be the only record of a live box's password; move it aside by hand if it is not" >&2
        exit 1
    fi
    if [ ! -s "$GEN_ADMIN" ]; then
        GEN_EMAIL="$(sed -n 's/^ADMIN_EMAIL=//p' .env.template | tail -n1)"
        mkdir -p "$(dirname "$GEN_ADMIN")"
        python3 -c '
import secrets, string, sys
alphabet = "".join(c for c in string.ascii_letters + string.digits if c not in "0O1lI")
pw = "".join(secrets.choice(alphabet) for _ in range(40))
sys.stdout.write("ADMIN_EMAIL=" + sys.argv[1] + "\n" + "ADMIN_PASSWORD=" + pw + "\n")
' "$GEN_EMAIL" > "$GEN_ADMIN"
        chmod 0600 "$GEN_ADMIN"
        echo "  Generated the admin password into $GEN_ADMIN (mode 0600, not shown)."
    else
        echo "  Reusing the admin password in $GEN_ADMIN."
    fi
    ADMIN_PASSWORD="$(sed -n 's/^ADMIN_PASSWORD=//p' "$GEN_ADMIN")"
elif [ -n "$DEV_PASSWORD" ]; then
    ADMIN_PASSWORD="$DEV_PASSWORD"
    if [ "${#ADMIN_PASSWORD}" -lt 12 ]; then
        echo "error: dev password too short (got ${#ADMIN_PASSWORD} chars; min 12)" >&2
        exit 2
    fi
    echo "  Using TAILOR_DEV_PASSWORD (dev mode — never set this in production)."
    # Deliberately NOT screened, and deliberately noisy about it. The documented dev
    # password is in every public breach corpus — that is fine for a disposable local
    # instance and unacceptable anywhere else, so the exemption is stated out loud
    # rather than left as a silent gap somebody discovers in production (John's call,
    # 2026-08-06: screen the real path, keep the dev credential, say so every time).
    echo "  ! Not breach-screened. This path is for disposable local instances only;" >&2
    echo "    a real deployment must run this script interactively." >&2
else
    # Interactive path — requires a real terminal.
    if [ ! -t 0 ]; then
        echo "error: stdin is not a terminal." >&2
        echo "       Set TAILOR_DEV_PASSWORD (or ADMIN_PASS) in the environment," >&2
        echo "       or run this script from a real terminal." >&2
        exit 2
    fi

    cat <<'BANNER'
Tailor instance — generating secrets.

Three distinct values will be written to .env:
  • DB password         — random 32-byte hex; placed in BOTH DATABASE_URL and POSTGRES_PASSWORD
  • JWT signing secret  — random 64-byte hex
  • Admin password hash — bcrypt(your password, cost=12); the password is bcrypted, then forgotten

The plaintext admin password is never stored. Type it carefully — there's no recovery
without losing access to /workbench and /ops.
BANNER
    echo

    read -r -s -p "  Admin password (min 12 chars): " ADMIN_PASSWORD
    echo
    if [ "${#ADMIN_PASSWORD}" -lt 12 ]; then
        echo "error: password too short (got ${#ADMIN_PASSWORD} chars; min 12)" >&2
        unset ADMIN_PASSWORD
        exit 2
    fi
    read -r -s -p "  Confirm admin password:        " ADMIN_PASSWORD_CONFIRM
    echo
    if [ "$ADMIN_PASSWORD" != "$ADMIN_PASSWORD_CONFIRM" ]; then
        echo "error: passwords do not match" >&2
        unset ADMIN_PASSWORD ADMIN_PASSWORD_CONFIRM
        exit 2
    fi
    unset ADMIN_PASSWORD_CONFIRM

    # Screen it. Fails OPEN, exactly like the running app's reset path: an operator
    # standing up a site on a bad connection must not be blocked by a corpus they
    # cannot reach — but they are told the check did not happen, because a silent
    # skip would read as a pass.
    echo
    echo "  Checking the password against known breaches (only 5 characters of its"
    echo "  hash are sent — the password itself never leaves this machine)..."
    # Capture the code with ||: under set -e a bare call exits on 1 (clean) or 2 (unchecked),
    # silently and before .env is written (jessicasiemens.com first deploy, 2026-11-11).
    breach_rc=0
    screen_password_breach "$ADMIN_PASSWORD" || breach_rc=$?
    case "$breach_rc" in
        0)
            echo >&2
            echo "error: that password appears in a known data breach." >&2
            echo "       It is the site's most privileged credential, and credential" >&2
            echo "       stuffing is the attack it would be handed to. Choose another" >&2
            echo "       and re-run ./scripts/fill-secrets.sh." >&2
            unset ADMIN_PASSWORD
            exit 2
            ;;
        1) echo "  ✓ Not found in the breach corpus." ;;
        *) echo "  ! Could not reach the breach corpus — password NOT screened." >&2 ;;
    esac
fi

# Step 2 — bcrypt the password at production cost (~0.5s on M-series CPU).
echo
echo "  Hashing password (bcrypt cost=12)..."
ADMIN_HASH="$(
    ADMIN_PASSWORD="$ADMIN_PASSWORD" python3 -c '
import bcrypt, os, sys
pw = os.environ["ADMIN_PASSWORD"].encode("utf-8")
sys.stdout.write(bcrypt.hashpw(pw, bcrypt.gensalt(12)).decode("utf-8"))
'
)"
unset ADMIN_PASSWORD
if [ -z "$ADMIN_HASH" ]; then
    echo "error: bcrypt hashing produced no output (Python error?)" >&2
    exit 2
fi

# Step 3 — random secrets. ONE DB password, used in two places.
JWT_SECRET="$(openssl rand -hex 64)"
DB_PASSWORD="$(openssl rand -hex 32)"
APP_DB_PASSWORD="$(openssl rand -hex 32)"  # BACKLOG-0237: the app role's, never the owner's

# Step 4 — write .env from the template, substituting placeholders.
# awk is used over sed to avoid backslash-escape headaches with bcrypt's
# $-laden output. gsub replaces every occurrence of each pattern. The DB
# password placeholder appears TWICE in the template (DATABASE_URL inline +
# POSTGRES_PASSWORD); both get the same value — the constraint is honored
# mechanically, not by trust.
# Orly N-5: the values reach awk through its environment (ENVIRON), never as -v arguments. argv is in `ps` for every
# local user while awk runs; the environment is readable only by this user and root (set-admin-password.sh does the
# same). Hex and bcrypt carry no `&` or `\`, so gsub takes them literally.
TAILOR_FILL_JWT="$JWT_SECRET" \
TAILOR_FILL_DBPW="$DB_PASSWORD" \
TAILOR_FILL_APPPW="$APP_DB_PASSWORD" \
TAILOR_FILL_ADMIN="$ADMIN_HASH" awk '
BEGIN {
  jwt = ENVIRON["TAILOR_FILL_JWT"]; dbpw = ENVIRON["TAILOR_FILL_DBPW"]
  apppw = ENVIRON["TAILOR_FILL_APPPW"]; admin = ENVIRON["TAILOR_FILL_ADMIN"]
}
{
  gsub(/<openssl rand -hex 64>/, jwt)
  gsub(/<openssl rand -hex 32>/, dbpw)
  gsub(/<app-db-password>/, apppw)
  gsub(/<bcrypt-of-your-password>/, admin)
  print
}' .env.template > "$OUT.new"
mv "$OUT.new" "$OUT"
chmod 0600 "$OUT"

# Step 5 — clear the secrets from this shell's memory.
unset ADMIN_HASH JWT_SECRET DB_PASSWORD APP_DB_PASSWORD

# Step 6 — verify the AC-06.09 contract: no placeholders left.
remaining="$(grep -c '<' "$OUT" || true)"
if [ "$remaining" != "0" ]; then
    echo "error: $OUT still has $remaining unfilled placeholder(s)" >&2
    grep -n '<' "$OUT" >&2
    exit 1
fi

echo
echo "  ✓ $OUT written (mode 0600). Four distinct secrets in place;"
echo "    owner DB password in MIGRATION_DATABASE_URL + POSTGRES_PASSWORD,"
echo "    app DB password in DATABASE_URL + APP_DB_PASSWORD (BACKLOG-0237)."
echo
echo "Next:"
echo "  docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --wait --build"
