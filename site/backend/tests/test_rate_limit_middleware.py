"""SEC-03 Part A — RequestGuardMiddleware: the general rate limit (H-1) + request-id.

The middleware limits ONLY external requests — those carrying `X-Forwarded-For`, i.e.
that came through Caddy. Internal / no-XFF traffic (the SvelteKit SSR server, and the
bare httpx test client) is exempt by design (see `core/request_context.py`). So these
tests drive the limiter by explicitly setting `X-Forwarded-For`, and prove the internal
path stays exempt.

`general_limiter` is monkeypatched to a tiny budget for the trip tests so they are fast
and their intent is obvious; a separate assertion pins the shipped default to a sane
value. The middleware reads the module global at dispatch time, so patching
`core.rate_limit.general_limiter` is seen by the already-mounted middleware.
"""

from __future__ import annotations

import pytest

from core import rate_limit
from core.errors import _DEFAULT_MESSAGES
from core.rate_limit import RateLimiter

_XFF = "x-forwarded-for"
_RATE_LIMITED_ENVELOPE = {
    "error": {"code": "RATE_LIMITED", "message": _DEFAULT_MESSAGES["RATE_LIMITED"]}
}


def test_analytics_budget_defaults_to_thirty(monkeypatch: pytest.MonkeyPatch) -> None:
    """The beacon budget became overridable so the local gate can run the whole Tier 3 suite
    from one address (2026-09-18: 47 refusals in a cold run); this pins what a CLIENT SITE
    gets. Absent, malformed and non-positive all land on 30 — fail closed."""
    monkeypatch.delenv("TAILOR_ANALYTICS_MAX_REQUESTS", raising=False)
    assert rate_limit._analytics_budget() == 30, "a client site's beacon budget is not 30"
    for bad in ("nonsense", "0", "-1", ""):
        monkeypatch.setenv("TAILOR_ANALYTICS_MAX_REQUESTS", bad)
        assert rate_limit._analytics_budget() == 30, (
            f"TAILOR_ANALYTICS_MAX_REQUESTS={bad!r} did not fail closed"
        )
    monkeypatch.setenv("TAILOR_ANALYTICS_MAX_REQUESTS", "2000")
    assert rate_limit._analytics_budget() == 2000


def test_export_budget_defaults_to_three(monkeypatch: pytest.MonkeyPatch) -> None:
    """BACKLOG-0027. The export budget became overridable so a TEST instance can run the e2e
    suite twice; this pins what a CLIENT SITE gets.

    It exists because of what overridability costs. `test_portability_download.py` proves the
    limiter refuses past its budget by reading `export_limiter._max_requests` — correct, and it
    now asserts *whatever the environment says* rather than the production number. So the
    shipped value needs its own assertion, or the control could be loosened for everyone by an
    env var nobody notices.

    The three cases below are the fail-closed rule: absent, malformed and non-positive must all
    land on 3, so a typo cannot silently disable the ceiling on the highest-value artifact the
    system produces.
    """
    monkeypatch.delenv("TAILOR_EXPORT_MAX_REQUESTS", raising=False)
    assert rate_limit._export_budget() == 3, "a client site's export budget is not 3"

    for bad in ("nonsense", "0", "-1", ""):
        monkeypatch.setenv("TAILOR_EXPORT_MAX_REQUESTS", bad)
        assert rate_limit._export_budget() == 3, (
            f"TAILOR_EXPORT_MAX_REQUESTS={bad!r} did not fail closed — a typo would widen the "
            f"budget on the export, which carries every bcrypt hash and the whole order record"
        )

    monkeypatch.setenv("TAILOR_EXPORT_MAX_REQUESTS", "50")
    assert rate_limit._export_budget() == 50, "a deliberate override was ignored"


def test_login_budget_defaults_to_five(monkeypatch: pytest.MonkeyPatch) -> None:
    """BACKLOG-0193. The login budget became overridable so the e2e session project can sign
    in more than five times a minute; this pins what a CLIENT SITE gets — the C-1 brute-force
    clamp — with the same fail-closed rule as the export budget above."""
    monkeypatch.delenv("TAILOR_LOGIN_MAX_REQUESTS", raising=False)
    assert rate_limit._login_budget() == 5, "a client site's login budget is not 5"

    for bad in ("nonsense", "0", "-1", ""):
        monkeypatch.setenv("TAILOR_LOGIN_MAX_REQUESTS", bad)
        assert rate_limit._login_budget() == 5, (
            f"TAILOR_LOGIN_MAX_REQUESTS={bad!r} did not fail closed — a typo would widen the "
            f"login brute-force clamp (C-1)"
        )

    monkeypatch.setenv("TAILOR_LOGIN_MAX_REQUESTS", "50")
    assert rate_limit._login_budget() == 50, "a deliberate override was ignored"


def test_shipped_general_budget_is_sane() -> None:
    # Guards against a fat-fingered default: looser than the 5/60s auth clamp,
    # but a real ceiling (not effectively unlimited).
    assert 30 <= rate_limit.GENERAL_MAX_REQUESTS <= 600
    assert rate_limit.GENERAL_WINDOW_SECONDS == 60.0


@pytest.mark.asyncio
async def test_internal_no_xff_is_exempt(anon_client) -> None:
    """More than the general budget, with NO X-Forwarded-For → never limited, and
    every response still carries a correlation id."""
    async with anon_client as client:
        for _ in range(rate_limit.GENERAL_MAX_REQUESTS + 5):
            resp = await client.get("/api/health")
            assert resp.status_code == 200
    assert resp.headers.get("x-request-id")


@pytest.mark.asyncio
async def test_external_xff_is_limited_with_honest_429(anon_client, monkeypatch) -> None:
    monkeypatch.setattr(
        rate_limit, "general_limiter", RateLimiter(max_requests=3, window_seconds=60.0)
    )
    headers = {_XFF: "203.0.113.9"}
    async with anon_client as client:
        for _ in range(3):
            assert (await client.get("/api/health", headers=headers)).status_code == 200
        blocked = await client.get("/api/health", headers=headers)

    assert blocked.status_code == 429
    assert blocked.json() == _RATE_LIMITED_ENVELOPE  # same envelope as any AppError 429
    assert blocked.headers.get("retry-after") == "60"  # honest: the window width
    assert blocked.headers.get("x-request-id")  # correlation id even on the reject


def test_media_budget_defaults_to_six_hundred(monkeypatch: pytest.MonkeyPatch) -> None:
    """BACKLOG-0190 — the shipped media budget, and the fail-closed override."""
    monkeypatch.delenv("TAILOR_MEDIA_MAX_REQUESTS", raising=False)
    assert rate_limit._media_budget() == 600
    monkeypatch.setenv("TAILOR_MEDIA_MAX_REQUESTS", "twelve")
    assert rate_limit._media_budget() == 600
    monkeypatch.setenv("TAILOR_MEDIA_MAX_REQUESTS", "0")
    assert rate_limit._media_budget() == 600
    monkeypatch.setenv("TAILOR_MEDIA_MAX_REQUESTS", "1200")
    assert rate_limit._media_budget() == 1200
    assert rate_limit.media_limiter in rate_limit.ALL_LIMITERS


def test_is_media_read_names_exactly_the_file_read() -> None:
    """The budget owns `GET /api/media/<file>` and nothing else."""
    uid = "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    assert rate_limit.is_media_read("GET", f"/api/media/cover-{uid}.webp")  # slug-uuid.ext
    assert rate_limit.is_media_read("GET", f"/api/media/{uid}.png")
    assert rate_limit.is_media_read("GET", f"/api/media/{uid}")  # bare uuid
    assert not rate_limit.is_media_read("GET", "/api/media")  # the library listing
    assert not rate_limit.is_media_read("GET", "/api/media/stats")  # a future admin read
    assert not rate_limit.is_media_read("GET", "/api/media/no-such.webp")  # not a media file name
    assert not rate_limit.is_media_read("GET", "/api/media/by-page/6f1a2b3c")  # by-page listing
    assert not rate_limit.is_media_read("POST", "/api/media/6f1a2b3c")  # any write
    assert not rate_limit.is_media_read("GET", "/api/pages/about")


@pytest.mark.asyncio
async def test_media_reads_spend_the_media_budget_not_the_general_one(
    anon_client, monkeypatch
) -> None:
    """BACKLOG-0190 — a page of thumbnails from one IP does not 429 the workbench: media
    reads exhaust the MEDIA budget while the general one is untouched, and vice versa."""
    monkeypatch.setattr(
        rate_limit, "general_limiter", RateLimiter(max_requests=2, window_seconds=60.0)
    )
    monkeypatch.setattr(
        rate_limit, "media_limiter", RateLimiter(max_requests=3, window_seconds=60.0)
    )
    headers = {_XFF: "203.0.113.77"}
    async with anon_client as client:
        # Three media reads (404s — the row does not exist — but the middleware counts before
        # the router answers, which is the point) spend the media budget…
        missing = "/api/media/6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b.webp"
        for _ in range(3):
            assert (await client.get(missing, headers=headers)).status_code == 404
        assert (await client.get(missing, headers=headers)).status_code == 429
        # …and the general budget is untouched: two non-media requests still pass.
        assert (await client.get("/api/health", headers=headers)).status_code == 200
        assert (await client.get("/api/health", headers=headers)).status_code == 200
        assert (await client.get("/api/health", headers=headers)).status_code == 429


@pytest.mark.asyncio
async def test_distinct_client_ips_have_independent_budgets(anon_client, monkeypatch) -> None:
    monkeypatch.setattr(
        rate_limit, "general_limiter", RateLimiter(max_requests=1, window_seconds=60.0)
    )
    async with anon_client as client:
        # IP A spends its single-request budget.
        assert (await client.get("/api/health", headers={_XFF: "198.51.100.1"})).status_code == 200
        # IP B is unaffected by A's exhaustion — a spoofed prefix can't share a bucket.
        assert (await client.get("/api/health", headers={_XFF: "198.51.100.2"})).status_code == 200
        # IP A is now over budget.
        assert (await client.get("/api/health", headers={_XFF: "198.51.100.1"})).status_code == 429


@pytest.mark.asyncio
async def test_spoofed_xff_prefix_does_not_pick_the_bucket(anon_client, monkeypatch) -> None:
    """With one trusted proxy hop, the real client is the RIGHTMOST XFF entry (the one
    Caddy appends). A client that forges a left-hand prefix cannot escape its own
    bucket — both requests below key on the same rightmost IP and the second is
    limited."""
    monkeypatch.setattr(
        rate_limit, "general_limiter", RateLimiter(max_requests=1, window_seconds=60.0)
    )
    async with anon_client as client:
        # forged prefix, real appended client = 198.51.100.7
        resp = await client.get("/api/health", headers={_XFF: "1.2.3.4, 198.51.100.7"})
        assert resp.status_code == 200
        # different forged prefix, SAME real client → same bucket → limited
        resp = await client.get("/api/health", headers={_XFF: "9.9.9.9, 198.51.100.7"})
        assert resp.status_code == 429


@pytest.mark.asyncio
async def test_inbound_request_id_is_honored(anon_client) -> None:
    async with anon_client as client:
        resp = await client.get("/api/health", headers={"x-request-id": "corr-abc-123"})
    assert resp.headers.get("x-request-id") == "corr-abc-123"


@pytest.mark.asyncio
async def test_strict_limit_dependency_admits_then_raises() -> None:
    """The E7 strict-limit seam (`make_rate_limit_dependency`): admits up to budget,
    then raises the canonical RATE_LIMITED AppError (429). Exercised now so E7 attaches a
    known-good seam rather than discovering it broken (Cesar N2 / Jen). Unlike the
    middleware, it does NOT exempt no-XFF traffic — a strict-limited route is clamped
    unconditionally."""
    from starlette.requests import Request

    from core.errors import AppError
    from core.rate_limit import make_rate_limit_dependency

    dep = make_rate_limit_dependency(RateLimiter(max_requests=1, window_seconds=60.0))
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "headers": [(b"x-forwarded-for", b"203.0.113.5")],
            "client": ("10.0.0.1", 1234),
        }
    )

    await dep(request)  # first call — within budget, no raise
    with pytest.raises(AppError) as exc:
        await dep(request)  # second call — over budget
    assert exc.value.code == "RATE_LIMITED"
    assert exc.value.status == 429


@pytest.mark.asyncio
async def test_a_strict_limited_429_carries_an_honest_retry_after() -> None:
    """BACKLOG-0239 AC-2. The middleware's 429 always said when to come back; the strict
    dependency's 429 (checkout, and now the payment routes) said nothing, so a client could not
    tell a 60 s wait from a permanent refusal. The header must be the window width, carried all
    the way through the AppError handler into the response."""
    from starlette.requests import Request

    from core.errors import AppError, app_error_handler
    from core.rate_limit import make_rate_limit_dependency

    dep = make_rate_limit_dependency(RateLimiter(max_requests=1, window_seconds=45.0))
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "headers": [(b"x-forwarded-for", b"203.0.113.6")],
            "client": ("10.0.0.1", 1234),
        }
    )
    await dep(request)
    with pytest.raises(AppError) as exc:
        await dep(request)

    response = await app_error_handler(request, exc.value)
    assert response.status_code == 429
    assert response.headers["retry-after"] == "45"
    assert b'"code":"RATE_LIMITED"' in response.body
