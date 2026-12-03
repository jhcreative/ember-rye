"""One access-log line → a `LogLine`, and the canonical keys the ledger stores (BACKLOG-0265 S2).

Pure and stdlib-only (C-18): no I/O, no clock, no database, no app import, so the Tailor-repo
replay of 8,723 real lines runs in about a second outside the app.

THE LINE SHAPE is S1's write-time filter (ADR-0103, Orly O-2):

    {level, ts, logger, msg, request{remote_ip, client_ip, proto, method, host, uri},
     bytes_read, duration, size, status, user_agent, referer}

`user_agent` and `referer` are top-level, from `log_append`. Caddy OMITS them when the request
sent none, and the first fixture wrote "" instead (plan revision P-1). **A missing key and an
empty string mean the same thing here**, so a parser tested against either shape is correct on
both. Query values are already `x` on disk; the query is split off here and never stored.

WHAT IS HOSTILE. Every string in a line was written by whoever sent the request (Orly's X1): the
path, the host, the user agent and the referer. So every key built here is bounded, has no
query, no control character, no lone surrogate and no invalid UTF-8 (they are percent-encoded),
and `host` is allow-listed. `client_ip` lives in memory only and never reaches a key.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlsplit

MAX_LINE_BYTES = 64 * 1024  # longer lines are skipped BEFORE json.loads and counted (O-6)
MAX_KEY_BYTES = 256  # path_key / referrer_key column width (O-5)
_TRUNC_BYTES = 240
OTHER = "(other)"
IP_REFERRER = "(address)"  # a referrer whose host was an IP literal: the address is not kept


@dataclass(frozen=True, slots=True)
class LogLine:
    """One request, as far as the ledger may know it. `client_ip` is IN MEMORY ONLY."""

    ts: datetime  # UTC
    method: str
    host: str  # as sent; normalize with `normalize_host`
    path: str  # query and fragment already split off
    status: int
    user_agent: str  # "" when absent
    referer: str | None  # None when absent or ""
    client_ip: str
    size: int


def _str(value: object) -> str | None:
    return value if isinstance(value, str) else None


def parse_line(raw: bytes) -> LogLine | None:
    """Parse one line. None = malformed (the caller counts it as `lines_rejected`).

    The caller skips lines over MAX_LINE_BYTES before calling this, so a 32 KB user agent is
    parsed once and a 10 MB junk line is never parsed at all.
    """
    try:
        rec = json.loads(raw)
    except (ValueError, UnicodeDecodeError, RecursionError):
        return None
    if not isinstance(rec, dict):
        return None
    req = rec.get("request")
    if not isinstance(req, dict):
        return None
    ts = rec.get("ts")
    status = rec.get("status")
    method = _str(req.get("method"))
    uri = _str(req.get("uri"))
    host = _str(req.get("host"))
    client_ip = _str(req.get("client_ip")) or _str(req.get("remote_ip"))
    if (
        isinstance(ts, bool)
        or not isinstance(ts, int | float)
        or isinstance(status, bool)
        or not isinstance(status, int)
        or method is None
        or uri is None
        or host is None
        or client_ip is None
    ):
        return None
    try:
        when = datetime.fromtimestamp(float(ts), tz=UTC)
    except (OverflowError, OSError, ValueError):
        return None
    ua = rec.get("user_agent")
    ref = rec.get("referer")
    size = rec.get("size")
    return LogLine(
        ts=when,
        method=method.upper()[:16],
        host=host,
        path=split_path(uri),
        status=status,
        # Missing and "" are one case (P-1). A non-string is treated as absent, not as a reject:
        # the request happened and must still be counted.
        user_agent=ua if isinstance(ua, str) else "",
        referer=ref if isinstance(ref, str) and ref else None,
        client_ip=client_ip,
        size=size if isinstance(size, int) and not isinstance(size, bool) and size >= 0 else 0,
    )


def split_path(uri: str) -> str:
    """The path of a request target, with no query and no fragment.

    An absolute-form target (`GET http://h/abs?x HTTP/1.1`) keeps only its path, so a scanner
    cannot mint a key that looks like another origin.
    """
    target = uri.split("#", 1)[0].split("?", 1)[0]
    if "://" in target[:12]:
        try:
            target = urlsplit(target).path or "/"
        except ValueError:
            return "/"
    return target or "/"


def _clean(text: str) -> str:
    """Percent-encode control characters, DEL and lone surrogates; collapse `//` to `/`."""
    out: list[str] = []
    for ch in text:
        code = ord(ch)
        if code < 0x20 or code == 0x7F or 0xD800 <= code <= 0xDFFF:
            out.append("".join(f"%{b:02X}" for b in ch.encode("utf-8", "surrogatepass")))
        else:
            out.append(ch)
    cleaned = "".join(out)
    while "//" in cleaned:
        cleaned = cleaned.replace("//", "/")
    return cleaned


def bounded_key(text: str) -> str:
    """At most MAX_KEY_BYTES of UTF-8. Longer → the first 240 bytes, `…`, then 8 hex of the
    sha256 of the whole string, so two long keys stay two keys (O-5)."""
    encoded = text.encode("utf-8")
    if len(encoded) <= MAX_KEY_BYTES:
        return text
    head = encoded[:_TRUNC_BYTES].decode("utf-8", "ignore")
    return f"{head}…{hashlib.sha256(encoded).hexdigest()[:8]}"


def canonical_path(path: str) -> str:
    """The stored form of a path: cleaned, never empty, bounded."""
    cleaned = _clean(path) or "/"
    if not cleaned.startswith("/"):
        cleaned = "/" + cleaned
    return bounded_key(cleaned)


def normalize_host(host: str) -> str:
    """Lower case, no trailing dot, no default port (Angela's ruling 5)."""
    h = host.strip().lower().rstrip(".")
    for port in (":443", ":80"):
        if h.endswith(port):
            h = h[: -len(port)]
    return h


def host_key(host: str, allowed: frozenset[str]) -> str:
    """An allow-listed host, or `(other)`: a Host header is free text (O-5)."""
    h = normalize_host(host)
    return h if h in allowed else OTHER


def referrer_key(referer: str | None, request_path: str, allowed: frozenset[str]) -> str:
    """Where a 404 was linked from, reduced (O-5). "" = none.

    Same-origin (the referer's host is one of this site's) → the referring PATH, no query.
    Cross-origin → the ORIGIN only (`https://host`). A referer naming the requested page
    itself is not a referrer: scanners spoof exactly that (the ticket's taxonomy note).
    """
    if not referer:
        return ""
    try:
        parts = urlsplit(referer.strip())
        host = parts.hostname or ""
        scheme = parts.scheme.lower()
    except ValueError:
        return ""
    if scheme not in ("http", "https") or not host:
        return ""
    h = normalize_host(host)
    if h in allowed:
        path = canonical_path(parts.path or "/")
        return "" if path == canonical_path(request_path) else path
    # An IP-literal or local host is never stored: it may BE a visitor's address (Orly Q7-5).
    try:
        ipaddress.ip_address(h.strip("[]"))
        return IP_REFERRER
    except ValueError:
        pass
    if h == "localhost" or h.endswith(".localhost"):
        return IP_REFERRER
    safe = "".join(ch for ch in h if ch.isalnum() or ch in ".-")
    return bounded_key(f"{scheme}://{safe}") if safe else ""


def client_key(client_ip: str) -> str:
    """The behavioral rule's per-client key: IPv4 /32, IPv6 /64 (O-7, the 0247 convention).
    In memory only. An unparseable address is its own key."""
    try:
        addr = ipaddress.ip_address(client_ip.strip())
    except ValueError:
        return client_ip
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            return str(addr.ipv4_mapped)
        return str(ipaddress.IPv6Network((int(addr) >> 64 << 64, 64)))
    return str(addr)
