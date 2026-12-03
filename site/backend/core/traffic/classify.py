"""The taxonomy, validated, and `classify()`: one request → exactly one class (BACKLOG-0265 S2).

Pure and stdlib-only (C-18): no I/O except reading `taxonomy.json` once at import, no clock, no
database. `classify` is deterministic per taxonomy version, which is what lets a closed month be
restated honestly when the taxonomy changes (adjustments, never rewrites).

THE TAXONOMY IS DATA. `taxonomy.json` holds the families (who a user agent says it is) and the
ORDERED rules (first match wins). Views read classes; they never pattern-match user agents
themselves. The file is validated here, by hand, against the contract's types (§2.3; no
`jsonschema`, C-18), and **an invalid file fails at import**, which is app startup: loudly, on
deploy, never on the first time an owner opens the Traffic tab.

WHAT THE MATCHERS DEFEND AGAINST (Orly M-3). A user agent may be 32 KB (Caddy's
`max_header_size`) and a path is attacker-written. Every matcher here is a prefix, suffix,
substring or fnmatch glob, and the family matcher is `str.find` plus a boundary check: nothing
backtracks, so no input can make classification super-linear.
`tests/test_traffic_taxonomy.py::test_taxonomy_matchers_are_linear` holds that line.

WHY THE OPS CLASS NEEDS AN ADDRESS (Orly L-1 / O-9). "Our own checks" is granted by the source
address (TAILOR_OPS_IPS, or a box-local/docker source) and never by the `tailor-check/` user
agent alone: anyone can type a user agent, and a scanner that typed ours would vanish from the
scanner count.
"""

from __future__ import annotations

import ipaddress
import json
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from fnmatch import fnmatchcase
from pathlib import Path
from typing import Any, Literal, TypedDict, cast, get_args

from core.traffic.parse import LogLine, canonical_path, client_key

TrafficClass = Literal[
    "ops_checks",
    "scanners",
    "commerce",
    "ai_answer",
    "ai_training",
    "search",
    "seo_tools",
    "other_automation",
    "broken",
    "people_assets",
    "people_pages",
    "unclassified",
]
Purpose = Literal["training", "index", "on_request", "search", "seo", "preview", "other"]
CrawlColumn = Literal[
    "google", "bing", "apple", "openai", "anthropic", "perplexity", "amazon", "other_ai"
]

CLASS_ORDER: tuple[TrafficClass, ...] = get_args(TrafficClass)
CRAWL_COLUMNS: tuple[CrawlColumn, ...] = get_args(CrawlColumn)
PURPOSES: tuple[Purpose, ...] = get_args(Purpose)
PEOPLE_CLASSES: frozenset[str] = frozenset({"people_pages", "people_assets"})

# The labels an owner reads. "Fetched for an answer", never "cited": a log proves a fetch (PQ-5).
CLASS_LABELS: dict[str, str] = {
    "ops_checks": "Our own checks",
    "scanners": "Scanners and probes",
    "commerce": "Cart and checkout",
    "ai_answer": "AI: fetched for an answer",
    "ai_training": "AI: training crawlers",
    "search": "Search crawlers",
    "seo_tools": "SEO tools",
    "other_automation": "Other automation",
    "broken": "Broken for real",
    "people_assets": "People: media and assets",
    "people_pages": "People: pages",
    "unclassified": "Not matched",
}

BEHAVIORAL_RULE_ID = "scanner.behavioral"
BEHAVIORAL_LABEL = "Many missing pages from one client in one hour"
UNCLASSIFIED_RULE_ID = "unclassified"
TAXONOMY_PATH = Path(__file__).with_name("taxonomy.json")

# The contract's precedence (§2.3), asserted by a test against the rule order in the file.
PRECEDENCE: tuple[TrafficClass, ...] = CLASS_ORDER

# Box-local and docker-network sources count as ours (O-9): the backend port is not public, and
# Docker's default address pools are 172.16.0.0/12. A proxy re-enable needs `trusted_proxies`
# in the same change (Orly L-2) or every visitor would arrive from a private address.
BOX_LOCAL_NETS: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = (
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("172.16.0.0/12"),
)


class Family(TypedDict):
    id: str
    label: str
    vendor: str
    purpose: Purpose
    column: CrawlColumn | None
    ua_tokens: list[str]
    docs: str


class Match(TypedDict, total=False):
    ops_source: bool
    path_prefix: list[str]
    path_suffix: list[str]
    path_contains: list[str]
    path_glob: list[str]
    not_path_prefix: list[str]  # additive to the contract's Match: an exclusion within a rule
    methods: list[str]
    statuses: list[int]
    ua_families: list[str]
    ua_contains: list[str]
    ua_empty: bool
    browser_ua: bool


class Rule(TypedDict):
    id: str
    class_id: TrafficClass
    label: str
    match: Match


class Taxonomy(TypedDict):
    version: str
    behavior_404_threshold: int
    robots_only: list[str]
    families: list[Family]
    rules: list[Rule]


class TaxonomyError(ValueError):
    """`taxonomy.json` does not satisfy the contract. Fatal at startup."""


_STR_LIST_KEYS = (
    "path_prefix",
    "path_suffix",
    "path_contains",
    "path_glob",
    "not_path_prefix",
    "methods",
    "ua_families",
    "ua_contains",
)
_BOOL_KEYS = ("ops_source", "ua_empty", "browser_ua")


def _need(cond: bool, where: str, what: str) -> None:
    if not cond:
        raise TaxonomyError(f"taxonomy.json: {where}: {what}")


def _str_list(value: object, where: str) -> list[str]:
    _need(isinstance(value, list) and len(value) > 0, where, "must be a non-empty list")
    items = cast(list[object], value)
    for item in items:
        _need(isinstance(item, str) and item != "", where, f"{item!r} is not a non-empty string")
    return [cast(str, item) for item in items]


def validate_taxonomy(raw: object) -> Taxonomy:
    """Check `raw` against the contract's TypedDicts, key by key. Raises TaxonomyError."""
    _need(isinstance(raw, dict), "root", "must be an object")
    root = cast(dict[str, Any], raw)
    _need(
        set(root) == {"version", "behavior_404_threshold", "robots_only", "families", "rules"},
        "root",
        f"keys must be exactly the contract's, got {sorted(root)}",
    )
    _need(isinstance(root["version"], str) and bool(root["version"]), "version", "non-empty str")
    threshold = root["behavior_404_threshold"]
    _need(
        isinstance(threshold, int) and not isinstance(threshold, bool) and threshold >= 2,
        "behavior_404_threshold",
        "must be an int >= 2",
    )
    robots_only = _str_list(root["robots_only"], "robots_only")

    _need(
        isinstance(root["families"], list) and bool(root["families"]), "families", "non-empty list"
    )
    family_ids: set[str] = set()
    tokens_seen: dict[str, str] = {}
    for i, fam in enumerate(cast(list[object], root["families"])):
        where = f"families[{i}]"
        _need(isinstance(fam, dict), where, "must be an object")
        f = cast(dict[str, Any], fam)
        _need(
            set(f) == {"id", "label", "vendor", "purpose", "column", "ua_tokens", "docs"},
            where,
            f"keys must be exactly the contract's, got {sorted(f)}",
        )
        for key in ("id", "label", "vendor", "docs"):
            _need(isinstance(f[key], str) and bool(f[key]), f"{where}.{key}", "non-empty str")
        _need(f["id"] not in family_ids, f"{where}.id", f"duplicate id {f['id']!r}")
        _need(len(f["id"]) <= 40, f"{where}.id", "at most 40 characters (traffic_hourly.family)")
        family_ids.add(f["id"])
        _need(f["purpose"] in PURPOSES, f"{where}.purpose", f"{f['purpose']!r} is not a Purpose")
        _need(
            f["column"] is None or f["column"] in CRAWL_COLUMNS,
            f"{where}.column",
            f"{f['column']!r} is not a CrawlColumn",
        )
        for token in _str_list(f["ua_tokens"], f"{where}.ua_tokens"):
            low = token.lower()
            _need(low not in tokens_seen, where, f"token {token!r} also in {tokens_seen.get(low)}")
            _need(
                low not in {r.lower() for r in robots_only},
                where,
                f"{token!r} is robots-only: it never appears in a request (Madi M-1/M-2)",
            )
            tokens_seen[low] = f["id"]

    _need(isinstance(root["rules"], list) and bool(root["rules"]), "rules", "non-empty list")
    rule_ids: set[str] = set()
    for i, rule in enumerate(cast(list[object], root["rules"])):
        where = f"rules[{i}]"
        _need(isinstance(rule, dict), where, "must be an object")
        r = cast(dict[str, Any], rule)
        _need(set(r) == {"id", "class_id", "label", "match"}, where, f"bad keys {sorted(r)}")
        _need(isinstance(r["id"], str) and bool(r["id"]), f"{where}.id", "non-empty str")
        _need(r["id"] not in rule_ids, f"{where}.id", f"duplicate id {r['id']!r}")
        rule_ids.add(r["id"])
        _need(isinstance(r["label"], str) and bool(r["label"]), f"{where}.label", "non-empty str")
        _need(r["class_id"] in CLASS_ORDER, f"{where}.class_id", f"{r['class_id']!r} unknown")
        _need(r["class_id"] != "unclassified", f"{where}.class_id", "unclassified is the remainder")
        _need(
            isinstance(r["match"], dict) and bool(r["match"]), f"{where}.match", "non-empty object"
        )
        m = cast(dict[str, Any], r["match"])
        for key, value in m.items():
            mwhere = f"{where}.match.{key}"
            if key in _STR_LIST_KEYS:
                for item in _str_list(value, mwhere):
                    if key == "ua_families":
                        _need(item in family_ids, mwhere, f"{item!r} is not a family id")
            elif key in _BOOL_KEYS:
                _need(isinstance(value, bool), mwhere, "must be a bool")
            elif key == "statuses":
                _need(isinstance(value, list) and bool(value), mwhere, "non-empty list")
                for code in cast(list[object], value):
                    _need(
                        isinstance(code, int) and not isinstance(code, bool) and 0 <= code < 600,
                        mwhere,
                        f"{code!r} is not an HTTP status",
                    )
            else:
                raise TaxonomyError(f"taxonomy.json: {mwhere}: unknown matcher")
    return cast(Taxonomy, root)


@dataclass(frozen=True, slots=True)
class CompiledRule:
    id: str
    class_id: TrafficClass
    label: str
    ops_source: bool | None
    path_prefix: tuple[str, ...]
    path_suffix: tuple[str, ...]
    path_contains: tuple[str, ...]
    path_glob: tuple[str, ...]
    not_path_prefix: tuple[str, ...]
    methods: frozenset[str] | None
    statuses: frozenset[int] | None
    ua_families: frozenset[str] | None
    ua_contains: tuple[str, ...]
    ua_empty: bool | None
    browser_ua: bool | None


@dataclass(frozen=True, slots=True)
class CompiledTaxonomy:
    version: str
    threshold: int
    robots_only: tuple[str, ...]
    families: dict[str, Family]
    # (lowercased token, family id), longest token first: the most specific token wins
    # (Madi §4.2: `Perplexity-User` before the `perplexitybot` inside its own URL).
    tokens: tuple[tuple[str, str], ...]
    rules: tuple[CompiledRule, ...]
    rule_labels: dict[str, str]


def _lower_tuple(m: Match, key: str) -> tuple[str, ...]:
    return tuple(s.lower() for s in cast(list[str], m.get(key, [])))


def compile_taxonomy(tax: Taxonomy) -> CompiledTaxonomy:
    rules: list[CompiledRule] = []
    for r in tax["rules"]:
        m = r["match"]
        rules.append(
            CompiledRule(
                id=r["id"],
                class_id=r["class_id"],
                label=r["label"],
                ops_source=m.get("ops_source"),
                path_prefix=_lower_tuple(m, "path_prefix"),
                path_suffix=_lower_tuple(m, "path_suffix"),
                path_contains=_lower_tuple(m, "path_contains"),
                path_glob=_lower_tuple(m, "path_glob"),
                not_path_prefix=_lower_tuple(m, "not_path_prefix"),
                methods=frozenset(s.upper() for s in m["methods"]) if "methods" in m else None,
                statuses=frozenset(m["statuses"]) if "statuses" in m else None,
                ua_families=frozenset(m["ua_families"]) if "ua_families" in m else None,
                ua_contains=_lower_tuple(m, "ua_contains"),
                ua_empty=m.get("ua_empty"),
                browser_ua=m.get("browser_ua"),
            )
        )
    tokens = sorted(
        ((t.lower(), f["id"]) for f in tax["families"] for t in f["ua_tokens"]),
        key=lambda pair: -len(pair[0]),
    )
    labels = {r.id: r.label for r in rules}
    labels[BEHAVIORAL_RULE_ID] = BEHAVIORAL_LABEL
    return CompiledTaxonomy(
        version=tax["version"],
        threshold=tax["behavior_404_threshold"],
        robots_only=tuple(tax["robots_only"]),
        families={f["id"]: f for f in tax["families"]},
        tokens=tuple(tokens),
        rules=tuple(rules),
        rule_labels=labels,
    )


def load_taxonomy(path: Path = TAXONOMY_PATH) -> CompiledTaxonomy:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise TaxonomyError(f"taxonomy.json: cannot be read as JSON: {exc}") from exc
    return compile_taxonomy(validate_taxonomy(raw))


def _is_boundary(ch: str) -> bool:
    return not ch.isalnum()


def match_family(ua_lower: str, tax: CompiledTaxonomy) -> str:
    """The family whose product token appears in the UA at a token boundary; "" = none.

    Case-insensitive, version ignored (`GPTBot/1.4` and `GPTBot/1.5` are one family). Linear:
    `str.find` per token and occurrence, and an O(1) boundary check per occurrence.
    """
    for token, family_id in tax.tokens:
        start = ua_lower.find(token)
        while start != -1:
            end = start + len(token)
            before_ok = start == 0 or _is_boundary(ua_lower[start - 1])
            after_ok = end == len(ua_lower) or _is_boundary(ua_lower[end])
            if before_ok and after_ok:
                return family_id
            start = ua_lower.find(token, start + 1)
    return ""


def is_browser_ua(ua: str) -> bool:
    return ua.startswith(("Mozilla/", "Opera/"))


def parse_ops_nets(value: str) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    """`TAILOR_OPS_IPS`: comma- or space-separated addresses or CIDRs. A bad entry is refused
    loudly rather than dropped: a typo here would file our own checks as people."""
    nets: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for item in value.replace(",", " ").split():
        nets.append(ipaddress.ip_network(item, strict=False))
    return tuple(nets)


def is_ops_source(
    client_ip: str, ops_nets: Sequence[ipaddress.IPv4Network | ipaddress.IPv6Network]
) -> bool:
    try:
        addr = ipaddress.ip_address(client_ip.strip())
    except ValueError:
        return False
    return any(addr in net for net in (*ops_nets, *BOX_LOCAL_NETS))


def behavioral_scanners(hour_lines: Iterable[LogLine], *, threshold: int) -> frozenset[str]:
    """Client keys (v4 /32, v6 /64) with >= threshold DISTINCT 404 paths in these lines.

    The caller passes ONE clock hour, whole (O-7): that is why the result needs no state carried
    between ingest runs, and no client key is ever written anywhere.
    """
    paths: dict[str, set[str]] = defaultdict(set)
    for line in hour_lines:
        if line.status == 404:
            paths[client_key(line.client_ip)].add(line.path)
    return frozenset(key for key, seen in paths.items() if len(seen) >= threshold)


@dataclass(frozen=True, slots=True)
class Verdict:
    class_id: TrafficClass
    family: str
    rule_id: str
    path_key: str


_ASSET_KEYS = (
    ("/assets/", "asset:/assets"),
    ("/api/media/", "asset:/api/media"),
    ("/fonts/", "asset:/fonts"),
)


def _path_key(class_id: str, rule_id: str, path: str) -> str:
    """§2.2: scanners store the rule, assets a prefix, everything else the canonical path."""
    if class_id == "scanners":
        return "scanner:" + rule_id.split(".", 1)[-1]
    if class_id == "people_assets":
        low = path.lower()
        for prefix, key in _ASSET_KEYS:
            if low.startswith(prefix):
                return key
        return "asset:(other)"
    if class_id == "people_pages" and path.endswith(".data"):
        # React Router's client-side navigation fetches `/<page>.data`: it is a view of the page.
        path = path[: -len(".data")]
        path = "/" if path in ("", "/_root") else path
    return canonical_path(path)


def _rule_matches(
    rule: CompiledRule,
    line: LogLine,
    path_lower: str,
    ua_lower: str,
    family: str,
    browser: bool,
    ops: bool,
) -> bool:
    if rule.ops_source is not None and rule.ops_source != ops:
        return False
    if rule.methods is not None and line.method not in rule.methods:
        return False
    if rule.statuses is not None and line.status not in rule.statuses:
        return False
    if rule.ua_empty is not None and rule.ua_empty != (line.user_agent.strip() == ""):
        return False
    if rule.browser_ua is not None and rule.browser_ua != browser:
        return False
    if rule.ua_families is not None and family not in rule.ua_families:
        return False
    if rule.path_prefix and not path_lower.startswith(rule.path_prefix):
        return False
    if rule.path_suffix and not path_lower.endswith(rule.path_suffix):
        return False
    if rule.path_contains and not any(s in path_lower for s in rule.path_contains):
        return False
    if rule.path_glob and not any(fnmatchcase(path_lower, g) for g in rule.path_glob):
        return False
    if rule.not_path_prefix and path_lower.startswith(rule.not_path_prefix):
        return False
    return not (rule.ua_contains and not any(s in ua_lower for s in rule.ua_contains))


def classify(
    line: LogLine,
    tax: CompiledTaxonomy,
    *,
    scanner_keys: frozenset[str],
    ops_nets: Sequence[ipaddress.IPv4Network | ipaddress.IPv6Network],
    known_paths: frozenset[str] = frozenset(),
) -> Verdict:
    """Exactly one class for one request. Pure: no I/O, no clock, no DB.

    Precedence (contract §2.3): the file's ops rule, then its path-scanner rules, then the
    behavioral rule (a client in `scanner_keys` for this hour), then the rest in file order,
    then `unclassified`. `known_paths` is accepted for the contract's signature; the
    cardinality cap that uses it is applied by ingest, per hour.
    """
    del known_paths
    ua_lower = line.user_agent.lower()
    path_lower = line.path.lower()
    family = match_family(ua_lower, tax) if line.user_agent else ""
    browser = is_browser_ua(line.user_agent) and not family
    ops = is_ops_source(line.client_ip, ops_nets)
    behavioral_checked = False
    for rule in tax.rules:
        if not behavioral_checked and rule.class_id not in ("ops_checks", "scanners"):
            behavioral_checked = True
            if scanner_keys and client_key(line.client_ip) in scanner_keys:
                return Verdict("scanners", family, BEHAVIORAL_RULE_ID, "scanner:behavioral")
        if _rule_matches(rule, line, path_lower, ua_lower, family, browser, ops):
            key = _path_key(rule.class_id, rule.id, line.path)
            return Verdict(rule.class_id, family, rule.id, key)
    if not behavioral_checked and scanner_keys and client_key(line.client_ip) in scanner_keys:
        return Verdict("scanners", family, BEHAVIORAL_RULE_ID, "scanner:behavioral")
    return Verdict("unclassified", family, UNCLASSIFIED_RULE_ID, canonical_path(line.path))


# Loaded at import, which is app startup (routers/analytics.py imports this module): an invalid
# taxonomy stops the deploy, never the first page view (contract §2.3).
TAXONOMY: CompiledTaxonomy = load_taxonomy()
