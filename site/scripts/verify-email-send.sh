#!/usr/bin/env bash
# verify-email-send.sh — prove outbound email actually WORKS, not just that the
# keys are present (BACKLOG-0094 item 2).
#
# Why this exists. first-deploy.md's old email step (B2) only checked that
# RESEND_API_KEY / RESEND_FROM_EMAIL were non-empty strings in .env.
# curationapp.com had exactly that — a correct key, for Resend's shared
# `onboarding@resend.dev` sender, which delivers ONLY to the Resend account
# owner's own inbox. Every password-reset email to an actual client user was
# refused with HTTP 403, and nothing in the deploy gate could have caught it:
# the keys were genuinely present and genuinely correct, for exactly one
# recipient. It mailed the operator all afternoon, which is exactly why it
# looked configured.
#
# This script sends ONE real email, through the real running credentials, to
# an address YOU supply on the command line — which must be someone other
# than the Resend account owner, or this proves nothing at all.
#
# Usage, from the instance directory on the box:
#   ./scripts/verify-email-send.sh someone-else@example.com
#
# Requires: the instance up (backend healthy) and real RESEND_API_KEY /
# RESEND_FROM_EMAIL already in .env (first-deploy.md B2). This script does not
# set those up — it proves whether they actually work.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

TO_ADDR="${1:-}"
if [[ -z "$TO_ADDR" ]]; then
  cat >&2 <<'USAGE'
usage: ./scripts/verify-email-send.sh <recipient-email>

  <recipient-email> must NOT be the Resend account owner's own address — that
  address is the one recipient that ALWAYS succeeds regardless of domain
  verification, and using it is exactly what hid this bug on curationapp.com.
  Use a real, different mailbox you can actually check.
USAGE
  exit 1
fi

docker compose ps --status running --services 2>/dev/null | grep -qx backend \
  || { echo "EMAIL VERIFY FAILED: the backend service is not running." >&2; exit 1; }

echo "Sending a real test email to ${TO_ADDR} via this instance's configured Resend credentials..."
if docker compose exec -T backend python -m core.email_verify --to "$TO_ADDR"; then
  echo
  echo "PASSED — Resend accepted the send. Now go check ${TO_ADDR}'s inbox (and its"
  echo "spam folder) for actual delivery — acceptance and delivery are not the same thing."
  exit 0
else
  echo
  echo "FAILED — Resend refused the send. See the reason printed above. Common causes:" >&2
  echo "  - RESEND_FROM_EMAIL's domain is not verified in Resend" >&2
  echo "  - RESEND_API_KEY is wrong, revoked, or belongs to a different Resend account" >&2
  echo "  - this is still the shared onboarding@resend.dev sender (test-only, one recipient)" >&2
  echo "Do not mark first-deploy email as done until this passes (first-deploy.md B10a)." >&2
  exit 1
fi
