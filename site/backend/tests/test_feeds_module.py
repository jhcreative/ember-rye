"""FEEDS-03d — module feed source seam: binding, discovery, in-process dispatch.

Evidence for the 03d acceptance criteria (ADR-0033 §5-6):

  03d.1  MODULE kind validates into ModuleFeedBinding (module_key/feed_ref);
         a binding missing feed_ref → 422 at the API edge.
  03d.3  GET /api/feeds/module-sources → [] when no module declares feeds
         (honest-empty); editor-only. Lists declared sources when present.
  03d.4  A declared module feed + registered provider dispatches in-process:
         GET /data returns the provider's records (≤ count), fields inferred.
  03d.5  Honest status — provider returns 0 → empty; provider raises → error
         (never a 5xx); a declared-but-unregistered feed → error. No SSRF path:
         the module binding never reaches the fetch/cache connector.
  03d.6  A binding naming an undeclared module/feed → 422 UNKNOWN_MODULE_FEED
         at save; a declared one saves.

The "test-only stub module" is registered here at runtime via the module_feeds
test-seam — the generated manifest is empty in the byte-clean baseline, so the
seam's behaviour is proven without a scaffold run (the scaffold codegen that writes
the manifest from module.json is covered by scaffold/tests/module-install.test.js).
"""

from __future__ import annotations

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.integrations.base import FeedError
from core.integrations.module import ModuleFeedConnector
from core.integrations.module_feeds import (
    is_known_module_feed,
    module_feed_sources,
    register_module_feed_provider,
    reset_module_feeds_for_test,
    set_module_feed_sources_for_test,
)
from core.integrations.registry import get_connector
from models import SiteSettings
from schemas.feeds import (
    ModuleFeedBinding,
    ModuleFeedRef,
    ModuleFeedSource,
    validate_feed_binding,
)

# The test-only stub module: one module ("shopstub") declaring one feed ("products").
_STUB_SOURCE = ModuleFeedSource(
    module_key="shopstub",
    module_label="Shop Stub",
    feeds=[
        ModuleFeedRef(ref="products", label="All products", description="Everything, newest first")
    ],
)

_MODULE_BINDING = {
    "name": "shop",
    "kind": "module",
    "module_key": "shopstub",
    "feed_ref": "products",
    "count": 2,
}

# Records the stub provider hands back, recent→least (open field-maps).
_STUB_RECORDS: list[dict[str, object]] = [
    {"title": "Newest", "link": "https://shop.example/3", "image_url": "https://shop.example/3.jpg"},
    {"title": "Middle", "link": "https://shop.example/2"},
    {"title": "Oldest", "link": "https://shop.example/1"},
]


@pytest.fixture
def stub_module():
    """Register the stub module's declared source + an in-process provider; reset after."""
    set_module_feed_sources_for_test((_STUB_SOURCE,))

    async def provider(limit: int, scope: str | None = None) -> list[dict[str, object]]:
        return _STUB_RECORDS[:limit]

    register_module_feed_provider("shopstub", "products", provider)
    try:
        yield
    finally:
        reset_module_feeds_for_test()


# ---- Binding validation (03d.1) -------------------------------------------


def test_module_binding_validates() -> None:
    b = validate_feed_binding(_MODULE_BINDING)
    assert isinstance(b, ModuleFeedBinding)
    assert b.module_key == "shopstub" and b.feed_ref == "products"


def test_module_binding_requires_module_key_and_feed_ref() -> None:
    with pytest.raises(ValidationError):
        validate_feed_binding({"name": "shop", "kind": "module", "module_key": "shopstub"})


def test_module_binding_forbids_unknown_fields() -> None:
    with pytest.raises(ValidationError):
        validate_feed_binding({**_MODULE_BINDING, "url": "https://x"})


def test_module_binding_not_routed_through_fetch_cache() -> None:
    # 03d.5 (no SSRF) — a module binding must never reach the fetch/cache connector;
    # it resolves via the endpoint's direct in-process path, never a URL fetch.
    b = validate_feed_binding(_MODULE_BINDING)
    with pytest.raises(ValueError):
        get_connector(b)


# ---- Discovery endpoint (03d.3) -------------------------------------------


async def test_module_sources_empty_by_default(admin_client) -> None:
    # Honest-empty BEHAVIOUR: with no declared sources the endpoint returns []. Forced
    # empty via the seam so the assertion holds regardless of which feed-declaring modules
    # the vendored instance carries (a --module providers instance declares "all",
    # FEEDS-03d/ADR-0034); the no-module template's empty baseline is proven by
    # scaffold/tests/module-install.test.js.
    set_module_feed_sources_for_test(())
    try:
        async with admin_client as c:
            r = await c.get("/api/feeds/module-sources")
        assert r.status_code == 200
        assert r.json() == []
    finally:
        reset_module_feeds_for_test()


async def test_module_sources_lists_declared(admin_client, stub_module) -> None:
    async with admin_client as c:
        r = await c.get("/api/feeds/module-sources")
    assert r.status_code == 200
    body = r.json()
    assert len(body) == 1
    assert body[0]["module_key"] == "shopstub"
    assert body[0]["feeds"][0]["ref"] == "products"


async def test_module_sources_requires_editor(anon_client) -> None:
    async with anon_client as c:
        r = await c.get("/api/feeds/module-sources")
    assert r.status_code == 401


# ---- In-process dispatch + honest status (03d.4, 03d.5) -------------------


async def _seed_module_site_feed(db_session, binding: dict[str, object]) -> None:
    """BIND-01 (2026-08-17): feeds are site-scoped now — one registry, not a page's own."""
    settings = SiteSettings(id=1, feeds=[binding])
    db_session.add(settings)
    await db_session.commit()


async def test_module_data_dispatches_to_provider(anon_client, db_session, stub_module) -> None:
    # 03d.4 — the binding dispatches to the registered in-process provider; the
    # provider's records come back (truncated to count), fields inferred from them.
    await _seed_module_site_feed(db_session, _MODULE_BINDING)
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"name": "shop"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert len(body["items"]) == 2  # truncated to binding.count
    assert body["items"] == _STUB_RECORDS[:2]
    field_kinds = {f["name"]: f["kind"] for f in body["fields"]}
    assert field_kinds["link"] == "url" and field_kinds["image_url"] == "image"
    # Untrusted module content → no raw-HTML path (escape-by-kind, §9).
    assert all(f["kind"] != "html" for f in body["fields"])
    assert body["aggregate"] is None


async def test_module_data_empty_when_provider_returns_nothing(
    anon_client, db_session
) -> None:
    # 03d.5 — provider returns 0 items → honest empty.
    set_module_feed_sources_for_test((_STUB_SOURCE,))

    async def empty_provider(limit: int, scope: str | None = None) -> list[dict[str, object]]:
        return []

    register_module_feed_provider("shopstub", "products", empty_provider)
    try:
        await _seed_module_site_feed(db_session, _MODULE_BINDING)
        async with anon_client as c:
            r = await c.get("/api/feeds/data", params={"name": "shop"})
        assert r.json()["status"] == "empty"
    finally:
        reset_module_feeds_for_test()


async def test_module_data_provider_raise_is_error_not_5xx(anon_client, db_session) -> None:
    # 03d.5 — a provider that raises becomes an honest `error` envelope, never a 500.
    set_module_feed_sources_for_test((_STUB_SOURCE,))

    async def broken_provider(limit: int, scope: str | None = None) -> list[dict[str, object]]:
        raise RuntimeError("upstream boom")

    register_module_feed_provider("shopstub", "products", broken_provider)
    try:
        await _seed_module_site_feed(db_session, _MODULE_BINDING)
        async with anon_client as c:
            r = await c.get("/api/feeds/data", params={"name": "shop"})
        assert r.status_code == 200
        body = r.json()
        assert body["status"] == "error"
        assert body["items"] == []
    finally:
        reset_module_feeds_for_test()


async def test_module_data_missing_provider_is_error(anon_client, db_session) -> None:
    # 03d.5 — declared feed, NO provider registered (a half-wired module) → honest error.
    set_module_feed_sources_for_test((_STUB_SOURCE,))
    try:
        await _seed_module_site_feed(db_session, _MODULE_BINDING)
        async with anon_client as c:
            r = await c.get("/api/feeds/data", params={"name": "shop"})
        assert r.json()["status"] == "error"
    finally:
        reset_module_feeds_for_test()


async def test_module_connector_missing_provider_raises() -> None:
    # The connector itself raises FeedError when no provider is registered (the
    # endpoint maps that to `error`) — the failure is never swallowed into fake data.
    with pytest.raises(FeedError):
        await ModuleFeedConnector("nope", "nope").fetch()


# ---- Save-time UNKNOWN_MODULE_FEED gate (03d.6) ---------------------------


async def test_save_unknown_module_feed_rejected_422(admin_client, stub_module) -> None:
    # A binding to a feed_ref the declared module does NOT expose → 422 at save.
    async with admin_client as c:
        r = await c.post(
            "/api/pages",
            json={
                "slug": "shop-unknown",
                "title": "Shop",
                "feeds": [
                    {
                        "name": "shop",
                        "kind": "module",
                        "module_key": "shopstub",
                        "feed_ref": "not-declared",
                    }
                ],
            },
        )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UNKNOWN_MODULE_FEED"


async def test_save_unknown_module_key_rejected_422(admin_client, stub_module) -> None:
    # A binding to a module that isn't installed/declared at all → 422.
    async with admin_client as c:
        r = await c.post(
            "/api/pages",
            json={
                "slug": "shop-nomodule",
                "title": "Shop",
                "feeds": [
                    {
                        "name": "shop",
                        "kind": "module",
                        "module_key": "ghostmodule",
                        "feed_ref": "products",
                    }
                ],
            },
        )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UNKNOWN_MODULE_FEED"


async def test_save_known_module_feed_accepted(admin_client, stub_module) -> None:
    # The declared module feed saves cleanly (the gate lets a real binding through).
    async with admin_client as c:
        r = await c.post(
            "/api/pages",
            json={
                "slug": "shop-ok",
                "title": "Shop",
                "feeds": [_MODULE_BINDING],
            },
        )
    assert r.status_code == 201


def test_is_known_module_feed_reads_declared_manifest(stub_module) -> None:
    assert is_known_module_feed("shopstub", "products") is True
    assert is_known_module_feed("shopstub", "ghost") is False
    assert is_known_module_feed("ghost", "products") is False


def test_module_sources_baseline_is_empty() -> None:
    # The seam is honest-empty when nothing is declared. Forced empty so the property holds
    # in any instance (a vendored providers instance declares a feed; the no-module template
    # baseline emptiness is covered by scaffold/tests/module-install.test.js).
    set_module_feed_sources_for_test(())
    try:
        assert module_feed_sources() == []
    finally:
        reset_module_feeds_for_test()


# ---- BACKLOG-0243 — the request's read ends before a module provider opens its own ------


def _probing_provider(seen: list[AsyncSession], held: list[bool]):
    async def provider(limit: int, scope: str | None = None) -> list[dict[str, object]]:
        held.append(any(s.in_transaction() for s in seen))
        return _STUB_RECORDS[:limit]

    return provider


async def _module_feed_held(
    client: httpx.AsyncClient,
    method: str,
    path: str,
    db_session: AsyncSession,
    seen: list[AsyncSession],
) -> list[bool]:
    """A real module provider opens its own session (blog feeds.py, providers feeds.py, ecom
    feeds.py). If the request still holds its connection at that moment, each request needs
    two, and ~15 concurrent ones deadlock the pool (BACKLOG-0243, same shape as 0236). Returns,
    per provider call, whether the request's session was still in a transaction."""
    await _seed_module_site_feed(db_session, _MODULE_BINDING)
    set_module_feed_sources_for_test((_STUB_SOURCE,))
    held: list[bool] = []
    register_module_feed_provider("shopstub", "products", _probing_provider(seen, held))
    try:
        async with client as c:
            r = await c.request(method, path, params={"name": "shop"})
        assert r.status_code == 200
        assert r.json()["status"] == "ok"
        return held
    finally:
        reset_module_feeds_for_test()


async def test_feed_data_releases_the_request_connection_before_a_module_provider(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    recorded_sessions: list[AsyncSession],
) -> None:
    held = await _module_feed_held(
        anon_client, "GET", "/api/feeds/data", db_session, recorded_sessions
    )
    assert held == [False]


async def test_feed_refresh_releases_the_request_connection_before_a_module_provider(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    recorded_sessions: list[AsyncSession],
) -> None:
    held = await _module_feed_held(
        admin_client, "POST", "/api/feeds/refresh", db_session, recorded_sessions
    )
    assert held == [False]
