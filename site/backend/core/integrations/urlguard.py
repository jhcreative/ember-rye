"""SSRF guard for author-supplied feed URLs.

WHY THIS EXISTS (the threat): a feed binding's URL is typed into the page editor.
Both agency *and* client users edit pages, so the URL is only semi-trusted — and
the backend then fetches it server-side. Without a guard, a user could point a
binding at `http://169.254.169.254/latest/meta-data/` (the cloud metadata
endpoint), `http://127.0.0.1:5432/` (a co-located service), or any RFC-1918
address, and the server would dutifully fetch internal resources and render the
response into a public page. That is server-side request forgery (SSRF), the
classic "the server is a confused deputy on the internal network" bug.

WHAT THIS DEFENDS: every outbound feed fetch resolves its hostname and refuses
the request if *any* resolved address is not globally routable: loopback, private,
link-local (the 169.254/16 metadata range), reserved, multicast, unspecified, shared
(100.64/10) and the rest of the special-purpose table. A host that is not plain ASCII,
or carries an `xn--` label, is refused before resolution (BACKLOG-0535).
HTTPS is required so feeds aren't fetched in cleartext and so plain `http://`
internal targets are rejected outright.

RESIDUAL RISK (documented, not silently ignored): DNS rebinding — a hostname
that resolves to a public IP at check time and a private IP at connect time —
is not fully closed here, because httpx re-resolves at connect time. The cache
(one fetch per source per TTL, single-flight) shrinks the window to near-zero in
practice, and the binding URL is author-configured rather than attacker-supplied
on each request. Pinning the validated IP into the httpx transport is the
hardening follow-up tracked for the Plan 2 / Orly security pass; it is called out
in the threat-model update rather than left implicit.
"""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlsplit


class UnsafeFeedURL(ValueError):
    """Raised when a feed URL fails the SSRF guard.

    Subclasses ValueError so callers that already treat bad input as a 422 (the
    schema validators, `core/pages.py` style) catch it without a new except arm,
    while the distinct type lets the fetch layer log it specifically.
    """


# Per-resolved-address rejection reasons. Kept as a small table so the error
# message names *which* rule the address violated — useful when an operator
# asks "why was my feed URL rejected?" (mirrors the slug-rejection ergonomics in
# core/pages.py). The last rule is the load-bearing one (BACKLOG-0535): anything
# that is not globally routable is refused, so 100.64/10 (carrier-grade NAT, often
# a cloud's internal range), 192.0.0/24 and the rest of the IANA special-purpose
# table are refused too, not only the categories named above it.
_NAT64 = ipaddress.IPv6Network("64:ff9b::/96")  # the well-known NAT64 prefix (RFC 6052)


def _classify(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> str | None:
    # An IPv6 address that carries an IPv4 address the network delivers to is judged as
    # that IPv4 address, whatever the notation: IPv4-mapped (::ffff:a.b.c.d), 6to4
    # (2002:aabb:ccdd::/48) and the well-known NAT64 prefix (64:ff9b::a.b.c.d). A translator
    # or relay on the path connects to the embedded address (Cesar's review, 0535).
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif ip.sixtofour is not None:
            ip = ip.sixtofour
        elif ip in _NAT64:
            ip = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
    if ip.is_loopback:
        return "loopback"
    if ip.is_link_local:  # includes 169.254.0.0/16 — the cloud metadata range
        return "link-local (cloud metadata range)"
    if ip.is_private:
        return "private (RFC 1918 / unique-local)"
    if ip.is_reserved:
        return "reserved"
    if ip.is_multicast:
        return "multicast"
    if ip.is_unspecified:
        return "unspecified (0.0.0.0 / ::)"
    if not ip.is_global:
        return "not globally routable"
    return None


# BACKLOG-0535 (John, 2026-12-02: refuse, not pin). What this defends: an internationalised
# host has more than one ASCII encoding (IDNA 2003 maps `ß` to `ss`, IDNA 2008 keeps it as
# `xn--zca`), and the resolver this guard calls and the HTTP client that connects need not
# pick the same one. The address checked would then not be the address reached. Refusing
# every host that is not plain ASCII, and every `xn--` label (an internationalised host
# already in its ASCII form), leaves one encoding, so the check and the connect agree.
_INTERNATIONALISED = "feed URL host is internationalised (non-ASCII or an xn-- label); refused"


def check_https(url: str) -> str:
    """The stored binding's shape check: https. Returns `url` unchanged."""
    if not url.lower().startswith("https://"):
        raise UnsafeFeedURL("feed URL must use https://")
    return url


def check_feed_url_shape(url: str) -> str:
    """A NEW feed URL's check: https, and an ASCII host. No DNS, so it is cheap at the
    edge; the resolve-based guard below runs at fetch time. Returns `url` unchanged."""
    assert_ascii_host(check_https(url))
    return url


def host_problem(url: str) -> str | None:
    """Why `url`'s host is refused before resolution, or None. Never raises, so a read of a
    binding stored before the rule can name the problem instead of failing (0535 review)."""
    parts = urlsplit(url)
    if not parts.netloc.isascii():
        return _INTERNATIONALISED
    if any(label.startswith("xn--") for label in (parts.hostname or "").lower().split(".")):
        return _INTERNATIONALISED
    return None


def assert_ascii_host(url: str) -> None:
    """Refuse `url` when its host is internationalised. No DNS: safe in a schema validator.

    Called on WRITE only (a new binding, an inspect request) and by
    `assert_safe_public_url` (every fetch and every redirect hop). Never on a read of a
    stored binding: that would turn one old row into a failed read (`host_problem`)."""
    reason = host_problem(url)
    if reason is not None:
        raise UnsafeFeedURL(reason)


def assert_safe_public_url(url: str) -> None:
    """Reject `url` unless it is an https URL whose host resolves only to public IPs.

    Raises `UnsafeFeedURL` on any violation. Returns None when the URL is safe to
    fetch. Call this both when a binding is saved (fail fast in the editor) and
    immediately before every fetch (the resolution can change between save and
    fetch, so the fetch-time check is the load-bearing one).
    """
    parts = urlsplit(url)

    # Scheme: https only. http is rejected so cleartext internal targets
    # (http://127.0.0.1, http://metadata) cannot be reached and feeds are never
    # fetched over an unencrypted channel.
    if parts.scheme != "https":
        raise UnsafeFeedURL(f"feed URL must use https (got {parts.scheme or 'no'} scheme)")

    host = parts.hostname
    if not host:
        raise UnsafeFeedURL("feed URL has no host")
    assert_ascii_host(url)

    # Resolve the host to every address it maps to (A and AAAA). We must check
    # *all* of them: a hostname that returns one public and one private address
    # would otherwise let an attacker smuggle the private target past a
    # check-the-first-one guard.
    try:
        infos = socket.getaddrinfo(host, parts.port or 443, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise UnsafeFeedURL(f"feed URL host does not resolve: {host}") from exc

    seen: set[str] = set()
    for info in infos:
        # sockaddr is (host, port[, ...]); element 0 is the address string. mypy
        # types it as str | int (IPv6 carries ints later in the tuple), so coerce.
        addr = str(info[4][0])
        if addr in seen:
            continue
        seen.add(addr)
        ip = ipaddress.ip_address(addr)
        reason = _classify(ip)
        if reason is not None:
            # Do not echo the resolved internal IP back in a way that aids
            # mapping; name the category, not the address.
            raise UnsafeFeedURL(
                f"feed URL host resolves to a non-public address ({reason}); refused"
            )
