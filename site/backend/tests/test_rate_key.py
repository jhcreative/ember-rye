"""BACKLOG-0308 — every per-address rate limit keys on the IPv6 /64 (`core.rate_key.rate_key`).

A home or VPS IPv6 allocation is a /64 and the holder picks the low 64 bits. Keyed on the full
address, the login limit (5/60 s, the ONLY bound on online guessing since ADR-0067 removed
lockout) was 2^64 budgets from one allocation. These tests send budget+N requests from N+budget
DISTINCT addresses inside one /64 and expect the 429 at budget+1 — red on the address-keyed
code, green on the /64-keyed code.
"""

from __future__ import annotations

import ast
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from starlette.requests import Request

from core import rate_limit
from core.errors import _DEFAULT_MESSAGES, AppError
from core.rate_key import UNKNOWN_KEY, client_rate_key, rate_key
from core.rate_limit import RateLimiter, make_rate_limit_dependency

_XFF = "X-Forwarded-For"
_RATE_LIMITED = {"error": {"code": "RATE_LIMITED", "message": _DEFAULT_MESSAGES["RATE_LIMITED"]}}


def _in_one_64(n: int) -> str:
    """The n-th distinct address inside 2001:db8:1:2::/64 — the attacker's own allocation."""
    return f"2001:db8:1:2:{n:x}:{n * 7 % 0xFFFF:x}::{n + 1:x}"


# ---- the key function -------------------------------------------------------------------


def test_ipv4_keys_on_the_address() -> None:
    assert rate_key("203.0.113.9") == "203.0.113.9"
    assert rate_key(" 203.0.113.9 ") == "203.0.113.9"
    assert rate_key("203.0.113.9") != rate_key("203.0.113.10")


def test_ipv6_keys_on_its_normalised_64() -> None:
    assert rate_key("2001:db8:1:2::1") == "2001:db8:1:2::/64"
    assert rate_key("2001:0db8:0001:0002:ffff:ffff:ffff:ffff") == "2001:db8:1:2::/64"
    assert rate_key("2001:DB8:1:2:a:b:c:d") == "2001:db8:1:2::/64"
    assert len({rate_key(_in_one_64(n)) for n in range(50)}) == 1
    # The neighbouring /64 is a different allocation and a different budget.
    assert rate_key("2001:db8:1:3::1") == "2001:db8:1:3::/64"


def test_ipv6_zone_id_never_reaches_the_key() -> None:
    assert rate_key("fe80::1%eth0") == "fe80::/64"
    assert rate_key("fe80::2%wlan0") == rate_key("fe80::1%eth0")


def test_ipv4_mapped_ipv6_keys_on_the_ipv4() -> None:
    assert rate_key("::ffff:203.0.113.9") == "203.0.113.9"
    assert rate_key("::ffff:cb00:7109") == "203.0.113.9"


def test_garbage_shares_one_unknown_bucket() -> None:
    """Fail closed: never one bucket per garbage string, or each variant is a fresh budget."""
    garbage = [
        "",
        "testclient",
        "unknown",
        "not-an-ip",
        "999.1.1.1",
        "2001:db8::1::2",
        "203.0.113.9:443",
        "[2001:db8::1]",
        "1.2.3.4, 5.6.7.8",
    ]
    assert {rate_key(g) for g in garbage} == {UNKNOWN_KEY}
    # A caller handing None (no client address) is the robustness case; cast, not ignore.
    assert rate_key(cast(Any, None)) == UNKNOWN_KEY


def test_client_rate_key_reads_the_trusted_xff_entry() -> None:
    """It composes `client_ip` (the trusted proxy's entry, not the client-supplied left side)."""
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "headers": [(b"x-forwarded-for", b"198.51.100.7, 2001:db8:1:2::99")],
            "client": ("10.0.0.1", 1234),
        }
    )
    assert client_rate_key(request) == "2001:db8:1:2::/64"


# ---- red-first: login and password reset from one /64 -----------------------------------


@pytest.mark.asyncio
async def test_login_from_one_64_is_limited_after_the_budget(
    anon_client: httpx.AsyncClient,
) -> None:
    """AC-2. budget+3 logins, each from a NEW address in one /64: the first `budget` are 401,
    every one after is 429. Address-keyed, every one was 401 — no limit at all."""
    budget = rate_limit.login_limiter._max_requests
    body = {"email": "nobody@example.test", "password": "wrong-password"}
    async with anon_client as client:
        statuses = [
            (
                await client.post("/api/auth/login", json=body, headers={_XFF: _in_one_64(n)})
            ).status_code
            for n in range(budget + 3)
        ]
        last = await client.post("/api/auth/login", json=body, headers={_XFF: _in_one_64(999)})
    assert statuses == [401] * budget + [429] * 3
    assert last.status_code == 429
    assert last.json() == _RATE_LIMITED


@pytest.mark.asyncio
async def test_login_from_another_64_keeps_its_own_budget(
    anon_client: httpx.AsyncClient,
) -> None:
    """The /64 is the unit, not "all of IPv6": a neighbouring allocation is not starved."""
    budget = rate_limit.login_limiter._max_requests
    body = {"email": "nobody@example.test", "password": "wrong-password"}
    async with anon_client as client:
        for n in range(budget):
            await client.post("/api/auth/login", json=body, headers={_XFF: _in_one_64(n)})
        other = await client.post("/api/auth/login", json=body, headers={_XFF: "2001:db8:1:3::1"})
    assert other.status_code == 401


@pytest.mark.asyncio
async def test_password_reset_request_from_one_64_is_limited_after_the_budget(
    anon_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("routers.auth.send_email", lambda *a, **k: None)
    budget = rate_limit.password_reset_limiter._max_requests
    body = {"email": "nobody@example.test"}
    async with anon_client as client:
        statuses = [
            (
                await client.post(
                    "/api/auth/password-reset", json=body, headers={_XFF: _in_one_64(n)}
                )
            ).status_code
            for n in range(budget + 3)
        ]
    assert statuses == [200] * budget + [429] * 3


@pytest.mark.asyncio
async def test_password_reset_accept_from_one_64_is_limited_after_the_budget(
    anon_client: httpx.AsyncClient,
) -> None:
    budget = rate_limit.password_reset_limiter._max_requests
    body = {"token": "not-a-real-token", "new_password": "Whatever-password-1!"}
    async with anon_client as client:
        statuses = [
            (
                await client.post(
                    "/api/auth/password-reset/accept", json=body, headers={_XFF: _in_one_64(n)}
                )
            ).status_code
            for n in range(budget + 3)
        ]
    assert statuses == [401] * budget + [429] * 3


# ---- the middleware and the dependency seam ---------------------------------------------


@pytest.mark.asyncio
async def test_general_limit_counts_the_64(anon_client, monkeypatch) -> None:
    monkeypatch.setattr(
        rate_limit, "general_limiter", RateLimiter(max_requests=3, window_seconds=60.0)
    )
    async with anon_client as client:
        statuses = [
            (await client.get("/api/health", headers={_XFF: _in_one_64(n)})).status_code
            for n in range(5)
        ]
    assert statuses == [200, 200, 200, 429, 429]


@pytest.mark.asyncio
async def test_media_limit_counts_the_64(anon_client, monkeypatch) -> None:
    monkeypatch.setattr(
        rate_limit, "media_limiter", RateLimiter(max_requests=2, window_seconds=60.0)
    )
    path = "/api/media/6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b.webp"
    async with anon_client as client:
        statuses = [
            (await client.get(path, headers={_XFF: _in_one_64(n)})).status_code for n in range(4)
        ]
    assert statuses[2:] == [429, 429]
    assert 429 not in statuses[:2]


@pytest.mark.asyncio
async def test_dependency_default_key_is_the_64() -> None:
    """Checkout, payment-token, /pay, signup, analytics, credential, export and traffic-ingest
    all take `make_rate_limit_dependency`'s default key — it must be the /64."""
    dep = make_rate_limit_dependency(RateLimiter(max_requests=2, window_seconds=60.0))

    def _req(addr: str) -> Request:
        return Request(
            {
                "type": "http",
                "method": "POST",
                "headers": [(b"x-forwarded-for", addr.encode())],
                "client": ("10.0.0.1", 1234),
            }
        )

    await dep(_req(_in_one_64(0)))
    await dep(_req(_in_one_64(1)))
    with pytest.raises(AppError) as exc:
        await dep(_req(_in_one_64(2)))
    assert exc.value.status == 429


# ---- AC-1: the source-level guard ---------------------------------------------------------

_BACKEND = Path(__file__).resolve().parent.parent
_REPO = _BACKEND.parent.parent


def _source_files() -> list[Path]:
    roots = [_BACKEND, _REPO / "modules"]
    return [
        p
        for root in roots
        if root.is_dir()
        for p in root.rglob("*.py")
        if "/tests/" not in str(p) and "/.venv/" not in str(p) and "/migrations/" not in str(p)
    ]


def _is_client_ip_call(node: ast.AST) -> bool:
    return isinstance(node, ast.Call) and (
        getattr(node.func, "id", None) == "client_ip"
        or getattr(node.func, "attr", None) == "client_ip"
    )


def _raw_ip_limiter_checks(tree: ast.AST) -> list[int]:
    """Lines where a limiter's `.check(...)` takes a raw `client_ip(...)`, directly or through
    a local name assigned from one in the same function."""
    bad: list[int] = []
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        raw_names = {
            t.id
            for a in ast.walk(fn)
            if isinstance(a, ast.Assign) and _is_client_ip_call(a.value)
            for t in a.targets
            if isinstance(t, ast.Name)
        }
        for call in ast.walk(fn):
            if not (
                isinstance(call, ast.Call)
                and isinstance(call.func, ast.Attribute)
                and call.func.attr == "check"
                and call.args
            ):
                continue
            receiver = ast.unparse(call.func.value)
            if not receiver.endswith("limiter"):
                continue
            arg = call.args[0]
            if _is_client_ip_call(arg) or (isinstance(arg, ast.Name) and arg.id in raw_names):
                bad.append(call.lineno)
    return bad


def test_no_limiter_checks_a_raw_client_ip() -> None:
    offenders = []
    for path in _source_files():
        tree = ast.parse(path.read_text(encoding="utf-8"))
        offenders += [f"{path.relative_to(_REPO)}:{line}" for line in _raw_ip_limiter_checks(tree)]
    assert offenders == [], f"limiter keyed on a raw client_ip, not rate_key: {offenders}"


def test_the_guard_catches_both_raw_shapes() -> None:
    """The guard is not a test that tests nothing: it flags both shapes 0308 found."""
    direct = "def f(request):\n    login_limiter.check(client_ip(request))\n"
    via_name = "def f(request):\n    ip = client_ip(request)\n    limiter.check(ip)\n"
    keyed = "def f(request):\n    limiter.check(rate_key(client_ip(request)))\n"
    assert _raw_ip_limiter_checks(ast.parse(direct)) == [2]
    assert _raw_ip_limiter_checks(ast.parse(via_name)) == [3]
    assert _raw_ip_limiter_checks(ast.parse(keyed)) == []


def test_dependency_default_key_of_is_rate_key() -> None:
    import inspect

    default = inspect.signature(make_rate_limit_dependency).parameters["key_of"].default
    assert default is rate_key
