#!/usr/bin/env python3
"""render-caddyfile.py — the box's Caddyfile, rendered from this instance's own Caddyfile
(the scaffold's render of templates/docker/Caddyfile.template AT THE TAG) plus one small
per-box input file. BACKLOG-0229.

    python3 scripts/render-caddyfile.py --base Caddyfile --box edge.conf --out Caddyfile.box
    python3 scripts/render-caddyfile.py --base Caddyfile --box edge.conf --diff /srv/<old>/Caddyfile

WHY IT EXISTS: a deploy used to carry the box's RUNNING Caddyfile forward (slug swapped),
so the edge on a live box was frozen at its first deploy. Every edge fix proven in the
template (0222 trailing slash, 0223 www in one hop) reached a box only if someone pasted it
in, and a missed box failed silently. Rendering from the instance makes the template the
thing that serves; the per-box file carries only what is genuinely per-box.

The per-box input (KEY=VALUE, `#` comments, REDIRECT repeatable):

    SITE_HOSTS=rockstarblends.com rebuild.rockstarblends.com   # first = the apex (= --base's domain)
    NOINDEX_HOSTS=rebuild.rockstarblends.com                   # a subset of SITE_HOSTS, `*`, or empty
    WWW_REDIRECT=yes                                           # uncomment the template's www block
    REDIRECT=/old-path /new-path                               # an edge redirect the router cannot do
    CLOUDFLARE_PROXY=yes                                       # HOST-03: behind Cloudflare's proxy

Every anchor the render needs must be found exactly once, or it stops: a render that
guesses is a hand edit with extra steps. Exit 0 rendered · 1 input or anchor error.
"""

from __future__ import annotations

import argparse
import ipaddress
import difflib
import re
import sys
from pathlib import Path

HOST_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$")
SITE_LINE_RE = re.compile(r"^([a-z0-9.-]+) \{$")
# A redirect source is a path with no whitespace, braces or quotes — anything else would
# change the meaning of the Caddyfile line it lands on (an injected `}` closes the block).
PATH_RE = re.compile(r"^/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$")
TARGET_RE = re.compile(r"^(?:/|https://[a-z0-9.-]+/?)[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$")
CIDR_RE = re.compile(r"^[0-9a-fA-F:.]+/\d{1,3}$")
KEYS = {"SITE_HOSTS", "NOINDEX_HOSTS", "WWW_REDIRECT", "REDIRECT", "CLOUDFLARE_PROXY"}


class RenderError(Exception):
    pass


def parse_box(text: str, name: str) -> dict[str, object]:
    single: dict[str, str] = {}
    redirects: list[tuple[str, str]] = []
    for n, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            raise RenderError(f"{name}:{n}: not KEY=VALUE: {raw!r}")
        key, value = line.split("=", 1)
        key, value = key.strip(), value.split(" #", 1)[0].strip()
        if key not in KEYS:
            raise RenderError(f"{name}:{n}: unknown key {key} (known: {', '.join(sorted(KEYS))})")
        if key == "REDIRECT":
            parts = value.split()
            if len(parts) != 2:
                raise RenderError(f"{name}:{n}: REDIRECT wants '<from-path> <to>', got {value!r}")
            src, dst = parts
            if not PATH_RE.match(src):
                raise RenderError(f"{name}:{n}: REDIRECT source {src!r} is not a plain path")
            if not TARGET_RE.match(dst):
                raise RenderError(f"{name}:{n}: REDIRECT target {dst!r} is not a path or https URL")
            redirects.append((src, dst))
        elif key in single:
            raise RenderError(f"{name}:{n}: {key} given twice")
        else:
            single[key] = value

    hosts = single.get("SITE_HOSTS", "").split()
    if not hosts:
        raise RenderError(f"{name}: SITE_HOSTS is required (the apex first)")
    for h in hosts:
        if not HOST_RE.match(h):
            raise RenderError(f"{name}: SITE_HOSTS: {h!r} is not a hostname")
    if len(set(hosts)) != len(hosts):
        raise RenderError(f"{name}: SITE_HOSTS repeats a host")

    noindex_raw = single.get("NOINDEX_HOSTS", "").strip()
    noindex: list[str] | str
    if noindex_raw == "*":
        noindex = "*"
    else:
        noindex = noindex_raw.split()
        for h in noindex:
            if h not in hosts:
                raise RenderError(f"{name}: NOINDEX_HOSTS: {h} is not one of SITE_HOSTS")
        if hosts[0] in noindex:
            raise RenderError(
                f"{name}: NOINDEX_HOSTS names the apex {hosts[0]} — use `*` if the whole site "
                "is meant to be noindex, so the intent is explicit"
            )

    www = single.get("WWW_REDIRECT", "no").lower()
    if www not in {"yes", "no"}:
        raise RenderError(f"{name}: WWW_REDIRECT must be yes or no, got {www!r}")
    if www == "yes" and f"www.{hosts[0]}" in hosts:
        raise RenderError(f"{name}: www.{hosts[0]} is in SITE_HOSTS and WWW_REDIRECT=yes — pick one")

    cf = single.get("CLOUDFLARE_PROXY", "no").lower()
    if cf not in ("yes", "no"):
        raise RenderError(f"{name}: CLOUDFLARE_PROXY must be yes or no, got {cf!r}")
    return {
        "hosts": hosts,
        "noindex": noindex,
        "www": www == "yes",
        "redirects": redirects,
        "cloudflare": cf == "yes",
    }


def cloudflare_ranges() -> list[str]:
    """Cloudflare's edge ranges, from cloudflare-ips.txt beside this script (HOST-03).

    Refused if empty or malformed: a render that trusted nothing would log every visitor as one
    Cloudflare address, and one that trusted a typo could trust the whole internet.
    """
    path = Path(__file__).with_name("cloudflare-ips.txt")
    if not path.is_file():
        raise RenderError(f"CLOUDFLARE_PROXY=yes but {path.name} is missing beside this script")
    ranges = [
        ln.strip()
        for ln in path.read_text().splitlines()
        if ln.strip() and not ln.lstrip().startswith("#")
    ]
    if len(ranges) < 10 or any(not CIDR_RE.match(r) for r in ranges):
        raise RenderError(f"{path.name}: expected Cloudflare CIDR ranges, got {len(ranges)} lines")
    # A RANGE, never the internet (Orly DOD-3, 2026-10-02): the shape check alone took 0.0.0.0/0,
    # and one such line would let any client name its own CF-Connecting-IP. Cloudflare publishes
    # IPv4 /12–/22 and IPv6 /29–/32; anything wider than /8 (v4) or /16 (v6) is refused.
    for r in ranges:
        try:
            net = ipaddress.ip_network(r, strict=True)
        except ValueError as e:
            raise RenderError(f"{path.name}: {r!r} is not a network ({e})") from e
        if net.prefixlen < (8 if net.version == 4 else 16):
            raise RenderError(f"{path.name}: {r} is far wider than any Cloudflare range — refused")
    return ranges


def render(base: str, box: dict[str, object], box_name: str, base_name: str) -> str:
    lines = base.split("\n")
    hosts = box["hosts"]
    assert isinstance(hosts, list)
    apex = hosts[0]

    sites = [i for i, ln in enumerate(lines) if SITE_LINE_RE.match(ln)]
    if len(sites) != 1:
        raise RenderError(
            f"{base_name}: expected exactly one site address line, found {len(sites)} — "
            "is this a scaffold render of Caddyfile.template?"
        )
    at = sites[0]
    site = SITE_LINE_RE.match(lines[at])
    base_host = site.group(1) if site else ""
    if base_host != apex:
        raise RenderError(
            f"{base_name} serves {base_host}, the box file's apex is {apex} — "
            "wrong instance or wrong box file"
        )

    inject = ["\t# --- per-box (render-caddyfile.py, BACKLOG-0229): " + box_name + " ---"]
    noindex = box["noindex"]
    if noindex == "*":
        inject.append('\theader X-Robots-Tag "noindex, nofollow"')
    elif noindex:
        assert isinstance(noindex, list)
        inject.append("\t@noindex host " + " ".join(noindex))
        inject.append('\theader @noindex X-Robots-Tag "noindex, nofollow"')
    redirects = box["redirects"]
    assert isinstance(redirects, list)
    for src, dst in redirects:
        inject.append(f"\tredir {src} {dst} permanent")
    if len(inject) == 1:
        inject.append("\t# (none)")
    inject.append("")

    lines[at] = ", ".join(hosts) + " {"
    lines[at + 1 : at + 1] = inject

    if box["www"]:
        head = f"# http://www.{apex}, https://www.{apex} {{"
        idx = [i for i, ln in enumerate(lines) if ln == head]
        if len(idx) != 1:
            raise RenderError(
                f"{base_name}: WWW_REDIRECT=yes but the template's commented www block "
                f"({head!r}) was found {len(idx)} times"
            )
        i = idx[0]
        body, close = lines[i + 1], lines[i + 2]
        if not (body.startswith("# \tredir https://") and close == "# }"):
            raise RenderError(f"{base_name}: the commented www block is not the 3-line shape expected")
        lines[i], lines[i + 1], lines[i + 2] = head[2:], body[2:], close[2:]

    if box["cloudflare"]:
        # HOST-03 — behind Cloudflare, every connection comes from Cloudflare. Trust its ranges
        # ONLY, and only then take the visitor from CF-Connecting-IP; `trusted_proxies_strict`
        # reads the header right-to-left so a client cannot prepend a forged address. The
        # template's reverse_proxy sends `X-Forwarded-For {client_ip}`, so the backend's rate
        # limits and the access log (Traffic Ledger) see the visitor, not the proxy.
        opens = [i for i, ln in enumerate(lines) if ln == "\tservers {"]
        if len(opens) != 1:
            raise RenderError(
                f"{base_name}: CLOUDFLARE_PROXY=yes needs exactly one global `servers {{` block, "
                f"found {len(opens)}"
            )
        lines[opens[0] + 1 : opens[0] + 1] = [
            "\t\t# --- per-box: behind Cloudflare's proxy (CLOUDFLARE_PROXY=yes, HOST-03) ---",
            "\t\ttrusted_proxies static " + " ".join(cloudflare_ranges()),
            "\t\ttrusted_proxies_strict",
            "\t\tclient_ip_headers CF-Connecting-IP",
            "",
        ]

    header = [
        f"# RENDERED for this box by scripts/render-caddyfile.py (BACKLOG-0229) from {base_name}",
        f"# + {box_name}. Do not hand-edit: change the box file and re-render at the next deploy.",
        "#",
    ]
    return "\n".join(header + lines)


def directives(text: str) -> list[str]:
    """The lines Caddy acts on — comments and blank lines dropped, whitespace normalised."""
    out = []
    for ln in text.splitlines():
        s = ln.strip()
        if s and not s.startswith("#"):
            out.append(" ".join(s.split()))
    return out


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--base", required=True, help="the instance's Caddyfile (the scaffold's render at the tag)")
    ap.add_argument("--box", required=True, help="the per-box input file")
    ap.add_argument("--out", help="write the render here (default: stdout)")
    ap.add_argument("--diff", metavar="CURRENT", help="print a unified diff CURRENT → render (the box's live file)")
    args = ap.parse_args(argv)
    try:
        base_p, box_p = Path(args.base), Path(args.box)
        box = parse_box(box_p.read_text(), box_p.name)
        out = render(base_p.read_text(), box, box_p.name, base_p.name)
    except (OSError, RenderError) as e:
        print(f"RENDER FAILED: {e}", file=sys.stderr)
        return 1
    if args.out:
        Path(args.out).write_text(out)
    elif not args.diff:
        sys.stdout.write(out)
    if args.diff:
        cur = Path(args.diff).read_text()
        d_cur, d_new = directives(cur), directives(out)
        diff = list(difflib.unified_diff(d_cur, d_new, "current (directives)", "render (directives)", lineterm="", n=1))
        if diff:
            print("\n".join(diff))
            changed = sum(1 for x in diff if x[:1] in "+-" and not x.startswith(("+++", "---")))
            print(f"edge change: {changed} directive line(s) differ from the box's current Caddyfile")
        else:
            print("edge change: none — the render acts the same as the box's current Caddyfile")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
