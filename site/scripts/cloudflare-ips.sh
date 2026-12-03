#!/usr/bin/env bash
# cloudflare-ips.sh — refresh scripts/cloudflare-ips.txt from Cloudflare's published lists (HOST-03).
#
#   scripts/cloudflare-ips.sh            # fetch; print the diff; write the file only if it changed
#   scripts/cloudflare-ips.sh --check    # fetch; exit 1 if the file is stale (a gate, not a fix)
#
# WHY A FILE AND A SCRIPT, NOT A CADDY PLUGIN. Stock Caddy has no `trusted_proxies cloudflare`
# (that is a third-party module, and the image is stock by rule, ADR-0103). The list changes
# rarely but it does change, and a range Cloudflare adds that we do not trust means every visitor
# arriving through it is logged and rate-limited as one Cloudflare address. So the list is data,
# re-read by render-caddyfile.py at each deploy, and this checks it against the source.
#
# Refuses to write an empty or malformed list: a fetch that failed must never untrust the edge.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; out="$here/cloudflare-ips.txt"
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
v4="$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v4)"
v6="$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v6)"
ranges="$(printf '%s\n%s\n' "$v4" "$v6" | sed '/^[[:space:]]*$/d')"
n="$(printf '%s\n' "$ranges" | wc -l | tr -d ' ')"
bad="$(printf '%s\n' "$ranges" | grep -cvE '^[0-9a-f:.]+/[0-9]{1,3}$' || true)"
[[ "$n" -ge 10 && "$bad" == 0 ]] || { echo "cloudflare-ips: fetched $n ranges, $bad malformed — refusing" >&2; exit 2; }
# A range, never the internet (Orly DOD-3): IPv4 narrower than /8, IPv6 narrower than /16, and a real network.
printf '%s\n' "$ranges" | python3 -c '
import ipaddress, sys
for r in sys.stdin.read().split():
    n = ipaddress.ip_network(r, strict=True)
    assert n.prefixlen >= (8 if n.version == 4 else 16), r
' || { echo "cloudflare-ips: a fetched range is malformed or far too wide — refusing" >&2; exit 2; }
{
  echo "# Cloudflare's published edge ranges (https://www.cloudflare.com/ips-v4, /ips-v6), fetched $(date -u +%Y-%m-%d)."
  echo "# Read by render-caddyfile.py when a box sets CLOUDFLARE_PROXY=yes (HOST-03): Caddy trusts"
  echo "# CF-Connecting-IP from these addresses ONLY. Refresh with scripts/cloudflare-ips.sh; never hand-edit."
  printf '%s\n' "$ranges"
} > "$tmp"
if diff <(grep -v '^#' "$out") <(grep -v '^#' "$tmp") >/dev/null; then echo "cloudflare-ips: current ($n ranges)"; exit 0; fi
diff <(grep -v '^#' "$out") <(grep -v '^#' "$tmp") || true
[[ "${1:-}" == "--check" ]] && { echo "cloudflare-ips: STALE — run scripts/cloudflare-ips.sh" >&2; exit 1; }
cp "$tmp" "$out"; echo "cloudflare-ips: updated ($n ranges) — re-render the Caddyfile at the next deploy"
