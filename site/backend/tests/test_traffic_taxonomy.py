"""BACKLOG-0265 S2 — the taxonomy file and `classify()` (Jen's strategy §S2 "Taxonomy").

Every failure here is a number that looks right: a classifier that files our own checks as
people returns a plausible page count. So the cases are data (taxonomy_cases.json), each class
needs positives AND a precedence negative, and a walk over zero items fails.
"""

from __future__ import annotations

import copy
import json
import secrets
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from core.traffic.classify import (
    CLASS_ORDER,
    PRECEDENCE,
    TAXONOMY,
    TAXONOMY_PATH,
    TaxonomyError,
    behavioral_scanners,
    classify,
    load_taxonomy,
    match_family,
    parse_ops_nets,
    validate_taxonomy,
)
from core.traffic.parse import LogLine, host_key, normalize_host, parse_line
from tests._traffic import FIXTURES, Seeded

CASES: dict[str, Any] = json.loads((FIXTURES / "taxonomy_cases.json").read_text())
OPS = parse_ops_nets(CASES["ops_ip"])


def _line(case: dict[str, Any]) -> LogLine:
    return LogLine(
        ts=datetime(2026, 10, 5, 10, tzinfo=UTC),
        method=case["method"],
        host="site.example",
        path=case["uri"].split("?", 1)[0],
        status=case["status"],
        user_agent=case["ua"],
        referer=case.get("referer"),
        client_ip=case["client_ip"],
        size=0,
    )


def test_taxonomy_json_is_versioned_and_every_class_is_known() -> None:
    raw = json.loads(TAXONOMY_PATH.read_text())
    validate_taxonomy(raw)
    assert raw["version"] and TAXONOMY.version == raw["version"]
    classes = {r["class_id"] for r in raw["rules"]}
    assert classes == set(CLASS_ORDER) - {"unclassified"}, (
        "every class but the remainder has a rule"
    )
    assert len(CLASS_ORDER) == 12
    assert raw["robots_only"] == ["Google-Extended", "Applebot-Extended"]


def test_rules_follow_the_contract_precedence() -> None:
    """§2.3: the class order of the rule list, runs collapsed, IS the precedence."""
    seen: list[str] = []
    for rule in TAXONOMY.rules:
        if not seen or seen[-1] != rule.class_id:
            seen.append(rule.class_id)
    assert len(seen) == len(set(seen)), f"a class appears in two places: {seen}"
    assert seen == [c for c in PRECEDENCE if c in seen]
    assert len(seen) == 11


@pytest.mark.parametrize(
    "mutate, needle",
    [
        (lambda t: t.pop("version"), "keys must be exactly"),
        (lambda t: t["rules"][0].update(class_id="people"), "unknown"),
        (lambda t: t["rules"][1]["match"].update(path_regex=[".*"]), "unknown matcher"),
        (lambda t: t["families"][0].update(purpose="citation"), "not a Purpose"),
        (lambda t: t["families"][0]["ua_tokens"].append("Google-Extended"), "robots-only"),
        (lambda t: t["rules"][-1]["match"].update(ua_families=["nobody.bot"]), "not a family id"),
        (lambda t: t["families"].append(copy.deepcopy(t["families"][0])), "duplicate id"),
    ],
)
def test_invalid_taxonomy_fails_loudly(mutate: Any, needle: str, tmp_path: Path) -> None:
    """DOD-5: an invalid file fails at load, which is app startup, never at first use."""
    raw = json.loads(TAXONOMY_PATH.read_text())
    mutate(raw)
    with pytest.raises(TaxonomyError, match=needle):
        validate_taxonomy(raw)
    bad = tmp_path / "taxonomy.json"
    bad.write_text(json.dumps(raw))
    with pytest.raises(TaxonomyError):
        load_taxonomy(bad)


def test_every_class_has_three_positive_and_one_precedence_negative_case() -> None:
    cases = CASES["cases"]
    assert len(cases) >= 40
    for class_id in CLASS_ORDER:
        positives = [c for c in cases if c["expect_class"] == class_id]
        negatives = [c for c in cases if c.get("precedence_over") == class_id]
        # ops_checks is first: nothing can take precedence over it, so it needs no negative.
        assert len(positives) >= 3, f"{class_id}: {len(positives)} positive cases"
        if class_id not in ("ops_checks", "unclassified"):
            assert negatives, f"{class_id}: no case shows a higher class winning over it"


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["note"][:60])
def test_taxonomy_cases(case: dict[str, Any]) -> None:
    verdict = classify(_line(case), TAXONOMY, scanner_keys=frozenset(), ops_nets=OPS)
    assert (verdict.class_id, verdict.family) == (case["expect_class"], case["expect_family"])


def test_scanners_store_the_rule_and_assets_a_prefix() -> None:
    by_note = {c["note"]: c for c in CASES["cases"]}
    v = classify(
        _line(by_note["scanner_path_from_browser_ua_is_scanner"]),
        TAXONOMY,
        scanner_keys=frozenset(),
        ops_nets=OPS,
    )
    assert v.path_key == "scanner:dotenv"
    v = classify(
        _line(by_note["hashed build asset"]), TAXONOMY, scanner_keys=frozenset(), ops_nets=OPS
    )
    assert v.path_key == "asset:/assets"


def test_behavioral_scanner_overrides_later_classes_but_not_ops() -> None:
    chrome = next(c for c in CASES["cases"] if c["note"] == "a dead link")
    line = _line(chrome)
    keys = behavioral_scanners([line], threshold=1)
    v = classify(line, TAXONOMY, scanner_keys=keys, ops_nets=OPS)
    assert (v.class_id, v.rule_id, v.path_key) == (
        "scanners",
        "scanner.behavioral",
        "scanner:behavioral",
    )
    ops_line = _line({**chrome, "client_ip": CASES["ops_ip"]})
    v = classify(
        ops_line, TAXONOMY, scanner_keys=behavioral_scanners([ops_line], threshold=1), ops_nets=OPS
    )
    assert v.class_id == "ops_checks"


def test_host_is_normalized() -> None:
    hosts = frozenset({"rockstarblends.com"})
    assert normalize_host("ROCKSTARBLENDS.COM") == "rockstarblends.com"
    assert host_key("rockstarblends.com:443", hosts) == "rockstarblends.com"
    assert host_key("rockstarblends.com.", hosts) == "rockstarblends.com"
    assert host_key("evil.example", hosts) == "(other)"


def test_missing_and_empty_referer_and_user_agent_are_one_case() -> None:
    """P-1: Caddy 2.11.4 writes "" (the logs builder pinned it); older shapes omitted the key."""
    base = {
        "level": "info",
        "ts": 1790589600.0,
        "request": {
            "remote_ip": "198.51.100.1",
            "client_ip": "198.51.100.1",
            "method": "GET",
            "host": "site.example",
            "uri": "/",
        },
        "size": 5,
        "status": 200,
    }
    omitted = parse_line(json.dumps(base).encode())
    empty = parse_line(json.dumps({**base, "user_agent": "", "referer": ""}).encode())
    assert omitted is not None and empty is not None
    assert omitted == empty
    assert (omitted.user_agent, omitted.referer) == ("", None)


def test_family_match_is_token_bounded_and_case_insensitive() -> None:
    assert match_family("mozilla/5.0 (compatible; gptbot/1.5)", TAXONOMY) == "openai.gptbot"
    assert match_family("notgptbot/1.0", TAXONOMY) == ""
    assert match_family("yandexrenderresourcesbot/1.0", TAXONOMY) == "yandex.bot"
    assert match_family("mozilla/5.0 (compatible; google-extended)", TAXONOMY) == ""


_HOSTILE = ["a" * 32768 + "!", "/" + "a/" * 16000, "(" * 32768, "Mozilla/" + "bot" * 10000]


def test_taxonomy_matchers_are_linear() -> None:
    """Orly M-3: each input through every rule and family token in < 50 ms."""
    walked = 0
    for text in _HOSTILE:
        line = LogLine(
            datetime(2026, 10, 5, tzinfo=UTC),
            "GET",
            "site.example",
            text[:32768],
            404,
            text,
            text,
            "198.51.100.1",
            0,
        )
        start = time.perf_counter()
        classify(line, TAXONOMY, scanner_keys=frozenset(), ops_nets=OPS)
        assert time.perf_counter() - start < 0.05, f"slow on {text[:20]!r}…"
        walked += 1
    assert walked == len(_HOSTILE)


def test_classify_is_total() -> None:
    """Property: classify never raises and always returns exactly one known class."""
    seed = secrets.randbelow(2**32)
    uas = ["", "a" * 32768, "\x00bot", "Mozilla/5.0", "curl/8", CASES["cases"][0]["ua"], "GPTBot"]
    paths = ["/", "/.env", "/wp-login.php", "/x" * 300, "/%00", "/cart", "/api/media/x", "/a\ud800"]
    for s in [*range(200), seed]:
        rng = Seeded(s)
        line = LogLine(
            datetime(2026, 10, 5, tzinfo=UTC),
            rng.choice(["GET", "POST", "HEAD", "PUT", "OPTIONS"]),
            rng.choice(["site.example:443", "SITE.EXAMPLE", "evil.example"]),
            rng.choice(paths),
            rng.choice([0, 200, 301, 404, 405, 500]),
            rng.choice(uas),
            rng.choice([None, "https://site.example/x", "https://other.example/y?q=x"]),
            rng.choice(["192.0.2.10", "198.51.100.1", "2001:db8::1", "not-an-ip"]),
            0,
        )
        v = classify(line, TAXONOMY, scanner_keys=frozenset(), ops_nets=OPS)
        assert v.class_id in CLASS_ORDER, f"seed {s} (printed seed this run: {seed})"
        assert len(v.path_key.encode("utf-8", "surrogatepass")) <= 256, f"seed {s}"
