"""One clock hour of lines → the rows the ledger stores for it (BACKLOG-0265 S2, §2.2).

An hour is always aggregated WHOLE, in one call (Orly O-7): the behavioral scanner rule, the
path-key cap and the referrer cap all depend only on the lines of that hour, so the result is the
same however ingest runs were split around it. The caller hands in one hour and keeps nothing
between hours except the day's in-memory set of People clients, which is only ever counted.

THE CAPS (Orly M-3, O-5, O-14). One scanner-hour can mint 10^5 distinct paths, and the 0222
trailing-slash redirect answers 301 for ANY path, so even "People: pages" is attacker-minted.
- At most PATH_KEY_CAP free-text path keys per hour. Published page paths and redirect sources are
  always admitted and do not count. Past the cap the key is `(other)`: the request is still
  counted, the total stays exact, and the overflow is visible as `overflow_requests`.
- At most REFERRER_CAP referrer keys per (hour, path), the rest `(other)`.
- Scanner keys are rule ids and asset keys are prefixes: bounded sets by construction.
"""

from __future__ import annotations

import ipaddress
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime

from core.traffic.classify import (
    PEOPLE_CLASSES,
    CompiledTaxonomy,
    behavioral_scanners,
    classify,
)
from core.traffic.parse import OTHER, LogLine, host_key, referrer_key

PATH_KEY_CAP = 500
REFERRER_CAP = 20

RowKey = tuple[str, str, str, str, int]  # (class_id, family, path_key, host, status)


@dataclass(slots=True)
class HourAggregate:
    hour: datetime
    rows: dict[RowKey, list[int]] = field(default_factory=dict)  # key → [count, bytes_out]
    referrers: Counter[tuple[str, str]] = field(default_factory=Counter)
    class_counts: Counter[str] = field(default_factory=Counter)
    people_clients: set[str] = field(default_factory=set)  # IN MEMORY ONLY; counted, never stored
    lines: int = 0


def _free_text(key: str) -> bool:
    return not key.startswith(("scanner:", "asset:"))


def aggregate_hour(
    hour: datetime,
    lines: Sequence[LogLine],
    tax: CompiledTaxonomy,
    *,
    ops_nets: Sequence[ipaddress.IPv4Network | ipaddress.IPv6Network],
    hosts: frozenset[str],
    known_paths: frozenset[str],
) -> HourAggregate:
    agg = HourAggregate(hour=hour)
    scanner_keys = behavioral_scanners(lines, threshold=tax.threshold)
    admitted: set[str] = set()
    referrers_by_path: dict[str, set[str]] = {}
    for line in lines:
        verdict = classify(
            line, tax, scanner_keys=scanner_keys, ops_nets=ops_nets, known_paths=known_paths
        )
        key = verdict.path_key
        if _free_text(key) and key not in known_paths and key not in admitted:
            if len(admitted) < PATH_KEY_CAP:
                admitted.add(key)
            else:
                key = OTHER
        row = (verdict.class_id, verdict.family, key, host_key(line.host, hosts), line.status)
        slot = agg.rows.get(row)
        if slot is None:
            agg.rows[row] = [1, line.size]
        else:
            slot[0] += 1
            slot[1] += line.size
        agg.class_counts[verdict.class_id] += 1
        agg.lines += 1
        if verdict.class_id == "broken":
            ref = referrer_key(line.referer, line.path, hosts)
            seen = referrers_by_path.setdefault(key, set())
            if ref not in seen:
                if len(seen) >= REFERRER_CAP:
                    ref = OTHER
                seen.add(ref)
            agg.referrers[(key, ref)] += 1
        if verdict.class_id in PEOPLE_CLASSES:
            agg.people_clients.add(line.client_ip)
    return agg
