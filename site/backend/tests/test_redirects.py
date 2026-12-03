"""REDIRECTS-01 — the data-driven 301 map: resolve, bulk upsert, and the rejections.

Per-AC coverage (the story's DOD-1 list):
  hit/miss                     — AC-R1.01/R1.02 (the data path the SSR 301 rides)
  slash tolerance              — AC-R1.04 (both request forms, one row)
  live-page precedence (write) — AC-R1.03 (collision reported at write; the runtime
                                 half — lookup only after a 404 — is the SSR seam,
                                 asserted in the M1 truth-pass)
  open-redirect rejection      — AC-R1.05 (schema-layer 422: every escape shape)
  chain rejection              — AC-R1.05 (both directions, table + in-batch)
  idempotent upsert            — AC-R1.06 (re-run = same result; re-map updates in place)
  honest manifest              — AC-R1.06 (skips reported with reasons, never coerced)
  auth                         — anon resolve is public; anon/author writes rejected
  audit                        — SEC-03: the write leaves a `redirects.bulk_upsert` trail

Query-string passthrough (AC-R1.07) is frontend behavior (resolveRedirect appends
`url.search` to the stored target) — asserted in the instance truth-pass, not here;
the backend never sees the public query string.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import AuditLog, Page
from models.redirects import Redirect
from tests.conftest import make_role_client

_OLD = "/rockstar-face-body-original"
_NEW = "/shop/rockstar-face-body-original"


def _rules(*pairs: tuple[str, str]) -> dict[str, object]:
    return {"rules": [{"old_path": o, "new_path": n} for o, n in pairs]}


async def _count(db_session: AsyncSession) -> int:
    return len((await db_session.execute(select(Redirect))).scalars().all())


# ---------------------------------------------------------------- resolve


@pytest.mark.asyncio
async def test_resolve_miss_is_404(anon_client) -> None:
    async with anon_client as client:
        resp = await client.get("/api/redirects/resolve", params={"path": "/never-existed"})
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "NOT_FOUND"


@pytest.mark.asyncio
async def test_upsert_then_resolve_hit(admin_client, anon_client) -> None:
    async with admin_client as client:
        resp = await client.put("/api/redirects", json=_rules((_OLD, _NEW)))
    assert resp.status_code == 200
    body = resp.json()
    assert body == {"upserted": 1, "skipped": []}

    # The resolve is public — it exists to serve exactly the visitors holding old URLs.
    async with anon_client as client:
        resp = await client.get("/api/redirects/resolve", params={"path": _OLD})
    assert resp.status_code == 200
    assert resp.json() == {"new_path": _NEW}


@pytest.mark.asyncio
async def test_slash_tolerance_both_directions(admin_client, anon_client) -> None:
    """AC-R1.04 — the real BigCommerce corpus mixes trailing-slash forms. A rule
    written WITH the slash answers a request WITHOUT it, and vice versa."""
    async with admin_client as client:
        resp = await client.put(
            "/api/redirects", json=_rules(("/admit-one/", "/shop/admit-one"))
        )
    assert resp.json()["upserted"] == 1

    async with anon_client as client:
        for form in ("/admit-one", "/admit-one/"):
            resp = await client.get("/api/redirects/resolve", params={"path": form})
            assert resp.status_code == 200, form
            assert resp.json()["new_path"] == "/shop/admit-one"


# ---------------------------------------------------------------- idempotency


@pytest.mark.asyncio
async def test_upsert_is_idempotent(admin_client, db_session) -> None:
    """AC-R1.06/AC-M1.01 — a re-run updates in place, never duplicates."""
    async with admin_client as client:
        first = await client.put("/api/redirects", json=_rules((_OLD, _NEW)))
        second = await client.put("/api/redirects", json=_rules((_OLD, _NEW)))
    assert first.json() == second.json() == {"upserted": 1, "skipped": []}
    assert await _count(db_session) == 1


@pytest.mark.asyncio
async def test_remap_updates_in_place(admin_client, anon_client, db_session) -> None:
    """Re-mapping an existing old_path to a NEW destination is an update, not a
    chain and not a duplicate — the upsert-replace exemption."""
    async with admin_client as client:
        await client.put("/api/redirects", json=_rules((_OLD, _NEW)))
        resp = await client.put("/api/redirects", json=_rules((_OLD, "/shop/renamed")))
    assert resp.json() == {"upserted": 1, "skipped": []}
    assert await _count(db_session) == 1

    async with anon_client as client:
        resp = await client.get("/api/redirects/resolve", params={"path": _OLD})
    assert resp.json()["new_path"] == "/shop/renamed"


# ---------------------------------------------------------------- open redirect (schema layer)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "evil",
    [
        "https://evil.example/phish",  # absolute URL
        "//evil.example",  # protocol-relative
        "/\\evil.example",  # backslash → browser-normalizes to protocol-relative
        "javascript:alert(1)",  # scheme smuggling
        "shop/relative",  # no leading slash
        "/shop/a\r\nSet-Cookie: x=1",  # CRLF header injection
        "",  # empty
    ],
)
async def test_open_redirect_shapes_are_422(admin_client, evil) -> None:
    """AC-R1.05 — every escape shape dies at the schema boundary (422), before any
    row is considered. The same validator runs on old_path (one vocabulary)."""
    async with admin_client as client:
        resp = await client.put("/api/redirects", json=_rules(("/legit-old", evil)))
    assert resp.status_code == 422, evil


# ---------------------------------------------------------------- skips (honest manifest)


@pytest.mark.asyncio
async def test_self_redirect_is_skipped(admin_client, db_session) -> None:
    async with admin_client as client:
        resp = await client.put("/api/redirects", json=_rules(("/loop", "/loop")))
    body = resp.json()
    assert body["upserted"] == 0
    assert body["skipped"][0]["old_path"] == "/loop"
    assert "self" in body["skipped"][0]["reason"]
    assert await _count(db_session) == 0


@pytest.mark.asyncio
async def test_chain_forward_rejected(admin_client) -> None:
    """Existing A→B; submitting C→A would make C→A→B two hops. Rejected."""
    async with admin_client as client:
        await client.put("/api/redirects", json=_rules(("/a", "/b")))
        resp = await client.put("/api/redirects", json=_rules(("/c", "/a")))
    body = resp.json()
    assert body["upserted"] == 0
    assert "chain" in body["skipped"][0]["reason"]


@pytest.mark.asyncio
async def test_chain_backward_rejected(admin_client) -> None:
    """Existing A→B; submitting B→C would make A→B→C two hops. Rejected."""
    async with admin_client as client:
        await client.put("/api/redirects", json=_rules(("/a", "/b")))
        resp = await client.put("/api/redirects", json=_rules(("/b", "/c")))
    body = resp.json()
    assert body["upserted"] == 0
    assert "chain" in body["skipped"][0]["reason"]


@pytest.mark.asyncio
@pytest.mark.parametrize("order", [[("/a", "/b"), ("/b", "/c")], [("/b", "/c"), ("/a", "/b")]])
async def test_in_batch_chain_rejected_either_order(admin_client, order) -> None:
    """A single upsert can't smuggle a chain in by ordering: one of the pair is
    accepted, the chain-completing one is skipped — whichever order they arrive."""
    async with admin_client as client:
        resp = await client.put("/api/redirects", json=_rules(*order))
    body = resp.json()
    assert body["upserted"] == 1
    assert len(body["skipped"]) == 1
    assert "chain" in body["skipped"][0]["reason"]


@pytest.mark.asyncio
async def test_live_page_collision_skipped(admin_client, seed_home, db_session) -> None:
    """AC-R1.03's write half — a rule shadowing a live page (top-level or child) is
    reported, not stored. Draft pages count: their path is reserved."""
    child = Page(
        id=uuid.uuid4(),
        slug="dark-roast",
        title="Dark Roast",
        html="<p>x</p>",
        parent_id=seed_home.id,
        status="draft",
    )
    db_session.add(child)
    await db_session.commit()

    async with admin_client as client:
        resp = await client.put(
            "/api/redirects",
            json=_rules(("/home", "/shop/x"), ("/home/dark-roast", "/shop/y")),
        )
    body = resp.json()
    assert body["upserted"] == 0
    assert len(body["skipped"]) == 2
    for skip in body["skipped"]:
        assert "live page" in skip["reason"]
    assert await _count(db_session) == 0


@pytest.mark.asyncio
async def test_mixed_batch_reports_honestly(admin_client, db_session) -> None:
    """PQ-5 — a batch with good and bad rows lands the good, reports the bad, and
    the manifest arithmetic matches the table."""
    async with admin_client as client:
        resp = await client.put(
            "/api/redirects",
            json=_rules((_OLD, _NEW), ("/loop", "/loop"), ("/admit-one", "/shop/admit-one")),
        )
    body = resp.json()
    assert body["upserted"] == 2
    assert len(body["skipped"]) == 1
    assert await _count(db_session) == 2


# ---------------------------------------------------------------- auth + audit


@pytest.mark.asyncio
async def test_anon_write_is_401(anon_client) -> None:
    async with anon_client as client:
        resp = await client.put("/api/redirects", json=_rules((_OLD, _NEW)))
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.asyncio
async def test_author_write_is_403(db_session, _override_get_session_dep) -> None:
    """Rewiring public URLs is site-wide routing authority — editor-tier
    (agency/admin/editor). An `author` owns pages, not the address space."""
    client = await make_role_client(db_session, "author", "author-redirects@test.local")
    async with client:
        resp = await client.put("/api/redirects", json=_rules((_OLD, _NEW)))
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_bulk_upsert_is_audited(admin_client, db_session) -> None:
    """SEC-03 — routing manipulation leaves a trail with actor + counts."""
    async with admin_client as client:
        await client.put(
            "/api/redirects", json=_rules((_OLD, _NEW), ("/loop", "/loop"))
        )
    rows = (
        await db_session.execute(
            select(AuditLog).where(AuditLog.action == "redirects.bulk_upsert")
        )
    ).scalars().all()
    assert len(rows) == 1
    assert rows[0].actor  # the acting editor's email
    assert rows[0].detail == {"upserted": 1, "skipped": 1}
