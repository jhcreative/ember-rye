#!/usr/bin/env bash
# origin-firewall.sh — a proxied site's origin answers 80/443 from Cloudflare only (BACKLOG-0444).
#
#   sudo scripts/origin-firewall.sh apply <cloudflare-ips.txt>   # (re)apply the allow list; atomic swap
#   sudo scripts/origin-firewall.sh install-unit /srv/<instance>  # the boot unit, pointed at this instance; applies
#   sudo scripts/origin-firewall.sh remove                        # take every rule this script made off
#   sudo scripts/origin-firewall.sh status                        # what is in force
#
# WHY. HOST-03 put the site behind Cloudflare's proxy, and the Caddyfile trusts Cloudflare's ranges for the
# visitor's address. The origin still answered anyone who knew its IP on 80/443: a way around Cloudflare's WAF and
# rate limits, straight to the backend.
#
# WHY HERE AND NOT ufw (Orly's ruling, 2026-10-29, option 1 of the ticket). Docker publishes Caddy's ports through its
# own chains, which ufw's INPUT rules never see: a ufw allow-list is decorative. The provider's edge firewall differs
# per host (OVH's allows 20 rules and no IPv6; Hetzner's is another product), and a Caddy matcher still completes the
# TLS handshake. So: Docker's own DOCKER-USER chain for IPv4 (published ports are DNAT'd through FORWARD), and the
# host's INPUT chain for IPv6 (with the userland proxy, a v6 connection to a published port is the host's own socket).
# Only packets arriving on the box's public interface are judged, by their ORIGINAL destination port, so the box's own
# 127.0.0.1:443 probes (0388) and container-to-container traffic never meet the list. And only packets in the
# connection's ORIGINAL direction (`--ctdir ORIGINAL`): the REPLY to a container's own outbound HTTPS (the payment
# gateway, email, ACME renewals) also arrives on the public interface with an original port of 443, and without the
# direction it met the list and dropped (the v1.1.4 cold review, 2026-10-31).
#
# NEVER LOCK CLOUDFLARE OUT. `apply` refuses an empty, short or malformed list (a failed fetch must not become "drop
# everything"), builds the new chain completely, points the jumps at it, and only then removes the old chain: at no
# moment is there no allow list or a half one. A refresh is: cloudflare-ips.sh on the workstation, then a deploy.
set -euo pipefail

IPT="${IPTABLES:-iptables}"
IP6T="${IP6TABLES:-ip6tables}"
IPR="${IPROUTE:-ip}"
TAG="tailor-cf"                 # the comment on every jump this script makes, so it finds them again
UNIT="${ORIGIN_FW_UNIT:-/etc/systemd/system/tailor-origin-firewall.service}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"

die() { echo "origin-firewall: $*" >&2; exit 2; }

ranges() {  # $1 = the list; prints "4 <cidr>" / "6 <cidr>"; refuses a list that could drop Cloudflare
  [[ -f "$1" ]] || die "no range list at $1"
  python3 - "$1" <<'PY' || die "the range list at $1 is short, malformed or far too wide — nothing applied"
import ipaddress, sys
nets = [l.strip() for l in open(sys.argv[1]) if l.strip() and not l.lstrip().startswith("#")]
assert len(nets) >= 10, "short"
out = []
for r in nets:
    n = ipaddress.ip_network(r, strict=True)
    assert n.prefixlen >= (8 if n.version == 4 else 16), r   # a range, never the internet (cloudflare-ips.sh's rule)
    out.append(f"{n.version} {n}")
assert any(o.startswith("4 ") for o in out), "no IPv4"
print("\n".join(out))
PY
}

ext_if() {  # $1 = -4 | -6: the interface of the default route, or nothing
  "$IPR" "$1" -o route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}'
}

old_chains() {  # $1 = tool, $2 = prefix: chains this script made before
  "$1" -S 2>/dev/null | awk -v p="$2" '$1 == "-N" && index($2, p) == 1 { print $2 }'
}

drop_jumps_except() {  # $1 = tool, $2 = hook chain, $3 = the chain to keep
  local rules
  rules="$("$1" -S "$2" 2>/dev/null | grep -- "--comment $TAG" | grep -v -- "-j $3\$" || true)"
  [[ -n "$rules" ]] || return 0
  while read -r rule; do
    # shellcheck disable=SC2086 # the rule is iptables' own -S output, re-read as words on purpose
    "$1" ${rule/-A /-D } || true
  done <<<"$rules"
}

build_chain() {  # $1 = tool, $2 = new chain, $3 = family (4|6), $4 = the ranges
  "$1" -N "$2"
  while read -r fam net; do
    [[ "$fam" == "$3" ]] && "$1" -A "$2" -s "$net" -j RETURN
  done <<<"$4"
  "$1" -A "$2" -j DROP
}

apply() {
  local list all stamp c4 c6 if4 if6
  list="${1:-}"; [[ -n "$list" ]] || die "usage: apply <cloudflare-ips.txt>"
  all="$(ranges "$list")"
  stamp="$(date +%s)"; c4="TCF4-$stamp"; c6="TCF6-$stamp"
  if4="$(ext_if -4)"; [[ -n "$if4" ]] || die "no IPv4 default route — cannot tell the public interface"
  # IPv4: published ports are DNAT'd, so the judge is DOCKER-USER (FORWARD), on the ORIGINAL port.
  build_chain "$IPT" "$c4" 4 "$all"
  "$IPT" -N DOCKER-USER 2>/dev/null || true
  for port in 80 443; do
    "$IPT" -I DOCKER-USER 1 -i "$if4" -p tcp -m conntrack --ctdir ORIGINAL --ctorigdstport "$port" -m comment --comment "$TAG" -j "$c4"
  done
  drop_jumps_except "$IPT" DOCKER-USER "$c4"
  for old in $(old_chains "$IPT" TCF4-); do [[ "$old" == "$c4" ]] || { "$IPT" -F "$old"; "$IPT" -X "$old"; }; done
  # IPv6: the userland proxy answers on the host's own socket, so the judge is INPUT.
  if6="$(ext_if -6)"
  if [[ -n "$if6" ]] && grep -q '^6 ' <<<"$all"; then
    build_chain "$IP6T" "$c6" 6 "$all"
    "$IP6T" -I INPUT 1 -i "$if6" -p tcp -m multiport --dports 80,443 -m comment --comment "$TAG" -j "$c6"
    drop_jumps_except "$IP6T" INPUT "$c6"
    for old in $(old_chains "$IP6T" TCF6-); do [[ "$old" == "$c6" ]] || { "$IP6T" -F "$old"; "$IP6T" -X "$old"; }; done
  fi
  echo "origin-firewall: 80/443 on $if4${if6:+ and $if6} from Cloudflare only — $(grep -c '^4 ' <<<"$all") v4, $(grep -c '^6 ' <<<"$all" || true) v6 ranges ($c4)"
}

remove() {
  drop_jumps_except "$IPT" DOCKER-USER "-NONE-"
  drop_jumps_except "$IP6T" INPUT "-NONE-"
  for old in $(old_chains "$IPT" TCF4-); do "$IPT" -F "$old"; "$IPT" -X "$old"; done
  for old in $(old_chains "$IP6T" TCF6-); do "$IP6T" -F "$old"; "$IP6T" -X "$old"; done
  # The boot unit goes too: left enabled, the next reboot would re-apply the very list that was just taken off.
  if [[ -f "$UNIT" ]]; then
    "$SYSTEMCTL" disable tailor-origin-firewall.service >/dev/null 2>&1 || true
    rm -f "$UNIT"
    "$SYSTEMCTL" daemon-reload
  fi
  echo "origin-firewall: removed — the origin answers 80/443 from anywhere again"
}

status() {
  local n4 n6
  n4="$(old_chains "$IPT" TCF4- | head -1)"; n6="$(old_chains "$IP6T" TCF6- | head -1)"
  [[ -n "$n4" ]] || { echo "origin-firewall: OFF"; return 1; }
  echo "origin-firewall: ON — $n4 ($("$IPT" -S "$n4" | grep -c ' -j RETURN') ranges)${n6:+ · $n6 ($("$IP6T" -S "$n6" | grep -c ' -j RETURN') ranges)}"
}

install_unit() {  # $1 = the instance directory: the unit re-applies ITS list at boot, after Docker
  local dir="${1:-}"; [[ -d "$dir/scripts" ]] || die "usage: install-unit /srv/<instance>"
  apply "$dir/scripts/cloudflare-ips.txt"   # first: a list that would not apply is never written into a unit
  cat > "$UNIT" <<UNITFILE
# Written by $dir/scripts/origin-firewall.sh (BACKLOG-0444). Each deploy points it at the live instance.
[Unit]
Description=Tailor: the origin answers 80/443 from Cloudflare only (BACKLOG-0444)
After=docker.service network-online.target
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$dir/scripts/origin-firewall.sh apply $dir/scripts/cloudflare-ips.txt

[Install]
WantedBy=multi-user.target
UNITFILE
  "$SYSTEMCTL" daemon-reload
  "$SYSTEMCTL" enable tailor-origin-firewall.service >/dev/null 2>&1
  echo "origin-firewall: boot unit → $dir"
}

case "${1:-}" in
  apply) apply "${2:-}" ;;
  install-unit) install_unit "${2:-}" ;;
  remove) remove ;;
  status) status ;;
  *) die "usage: origin-firewall.sh apply <list> | install-unit /srv/<instance> | remove | status" ;;
esac
