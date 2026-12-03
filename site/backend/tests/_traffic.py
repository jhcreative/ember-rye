"""Shared builders for the Traffic Ledger tests (BACKLOG-0265). Synthetic data only.

Every address is from the documentation ranges (RFC 5737 / RFC 3849) and every host is
`site.example`: this directory ships into client instance repos, so nothing here is derived from
any real site's traffic (Angela's placement ruling, Orly A.3).
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TypeVar

from core.traffic.classify import parse_ops_nets
from core.traffic.ingest import TrafficConfig

HOST = "site.example"
CHROME = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
OPS_IP = "192.0.2.10"
FIXTURES = Path(__file__).parent / "fixtures" / "traffic"
_OMIT = object()


def at(text: str) -> datetime:
    """'2026-10-05T10:15:00' → an aware UTC datetime."""
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


def line(
    when: datetime | str,
    uri: str = "/",
    *,
    status: int = 200,
    method: str = "GET",
    ua: Any = CHROME,
    referer: Any = _OMIT,
    ip: str = "198.51.100.1",
    host: str = HOST,
    size: int = 100,
) -> bytes:
    """One access-log line in S1's on-disk shape (ADR-0103). `ua`/`referer` = _OMIT drops the
    key, which is how Caddy writes an absent header on some versions (P-1)."""
    t = at(when) if isinstance(when, str) else when
    rec: dict[str, Any] = {
        "level": "info",
        "ts": t.timestamp(),
        "logger": "http.log.access.log0",
        "msg": "handled request",
        "request": {
            "remote_ip": ip,
            "client_ip": ip,
            "proto": "HTTP/2.0",
            "method": method,
            "host": host,
            "uri": uri,
        },
        "bytes_read": 0,
        "duration": 0.001,
        "size": size,
        "status": status,
    }
    if ua is not _OMIT:
        rec["user_agent"] = ua
    if referer is not _OMIT:
        rec["referer"] = referer
    return json.dumps(rec).encode() + b"\n"


OMIT = _OMIT


def write_live(log_dir: Path, *lines: bytes, append: bool = True) -> Path:
    log_dir.mkdir(parents=True, exist_ok=True)
    path = log_dir / "access.log"
    with open(path, "ab" if append else "wb") as fh:
        for chunk in lines:
            fh.write(chunk)
    return path


def roll(log_dir: Path, stamp: str) -> Path:
    """Roll exactly as Caddy does: rename, gzip to a NEW inode, remove the original."""
    live = log_dir / "access.log"
    renamed = log_dir / f"access-{stamp}.log"
    os.rename(live, renamed)
    gz = log_dir / f"access-{stamp}.log.gz"
    with open(renamed, "rb") as src, gzip.open(gz, "wb") as dst:
        dst.write(src.read())
    os.remove(renamed)
    live.touch()
    return gz


def config(
    log_dir: Path, *, ops: str = OPS_IP, hosts: tuple[str, ...] = (HOST, f"www.{HOST}")
) -> TrafficConfig:
    return TrafficConfig(log_dir=log_dir, hosts=frozenset(hosts), ops_nets=parse_ops_nets(ops))


T = TypeVar("T")


class Seeded:
    """A seeded, reproducible chooser for synthetic test data, built on sha256: the same seed gives
    the same stream on every platform and Python version. Not for anything secret."""

    def __init__(self, seed: int | str) -> None:
        self._seed, self._n = str(seed), 0

    def _next(self) -> int:
        self._n += 1
        digest = hashlib.sha256(f"{self._seed}:{self._n}".encode()).digest()
        return int.from_bytes(digest[:8], "big")

    def randrange(self, a: int, b: int | None = None) -> int:
        lo, hi = (0, a) if b is None else (a, b)
        return lo + self._next() % (hi - lo)

    def random(self) -> float:
        return self._next() / 2**64

    def choice(self, seq: Sequence[T]) -> T:
        return seq[self.randrange(len(seq))]

    def sample(self, seq: Sequence[T], k: int) -> list[T]:
        pool = list(seq)
        return [pool.pop(self.randrange(len(pool))) for _ in range(k)]
