"""Providers CRUD + filter tests — MOD-01 AC-01.11/.12/.15 (runs in a vendored instance).

Covers service vocab CRUD, provider CRUD with set-reconciled region/service links,
the two-join AND filter, unknown-value 422s, cascade-on-delete, and editor-only
writes. See conftest.py for the run-context note (these gate on Cesar's module-test
collection wiring; the pure csv_import tests do not).
"""

from __future__ import annotations

from datetime import datetime

import httpx

_API = "/api/modules/providers"


async def test_service_crud_and_provider_count(
    editor_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    async with editor_client as ed:
        created = await ed.post(f"{_API}/services", json={"slug": "plumbing", "name": "Plumbing"})
        assert created.status_code == 201
        # duplicate slug → 422
        dup = await ed.post(f"{_API}/services", json={"slug": "plumbing", "name": "Again"})
        assert dup.status_code == 422
        # rename (slug immutable — not in the update body)
        upd = await ed.put(f"{_API}/services/plumbing", json={"name": "Plumbing & Heating"})
        assert upd.status_code == 200
        assert upd.json()["name"] == "Plumbing & Heating"
    async with anon_client as anon:
        listing = await anon.get(f"{_API}/services")
    assert listing.status_code == 200
    assert listing.json()[0]["provider_count"] == 0


# ADR-0105 canon rule 5 (John, 2026-10-01): the author's Services list reads newest first. This
# endpoint has a second reader, the public directory's filter, which wants names in order, so it
# stays ordered by name and carries `created_at` for the Workbench to order its own copy by
# (newestFirst, templates/frontend-react/app/lib/newest-first.ts). Every shape that returns a
# service carries it: the list, a create, a rename.
async def test_services_carry_created_at_and_the_list_stays_by_name(
    editor_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    async with editor_client as ed:
        zebra = await ed.post(f"{_API}/services", json={"slug": "zoning", "name": "Zoning"})
        apple = await ed.post(f"{_API}/services", json={"slug": "audits", "name": "Audits"})
        renamed = await ed.put(f"{_API}/services/zoning", json={"name": "Zoning Law"})
    assert zebra.status_code == 201 and apple.status_code == 201 and renamed.status_code == 200
    for created in (zebra.json(), apple.json(), renamed.json()):
        assert datetime.fromisoformat(created["created_at"])
    async with anon_client as anon:
        listing = (await anon.get(f"{_API}/services")).json()
    assert [s["name"] for s in listing] == ["Audits", "Zoning Law"]
    assert all(datetime.fromisoformat(s["created_at"]) for s in listing)


async def test_service_write_requires_editor(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as anon:
        resp = await anon.post(f"{_API}/services", json={"slug": "x", "name": "X"})
    assert resp.status_code in (401, 403)


async def test_provider_create_with_links_and_read_back(
    editor_client: httpx.AsyncClient, seed_regions: object, seed_service: object,
    anon_client: httpx.AsyncClient,
) -> None:
    async with editor_client as ed:
        resp = await ed.post(
            f"{_API}",
            json={
                "name": "Acme Advisors",
                "region_codes": ["CA", "TX"],
                "service_slugs": ["plumbing"],
                "contact": {"email": "hi@acme.example"},
            },
        )
    assert resp.status_code == 201
    body = resp.json()
    assert body["slug"] == "acme-advisors"  # derived
    assert {r["code"] for r in body["regions"]} == {"CA", "TX"}
    assert {s["slug"] for s in body["services"]} == {"plumbing"}
    assert body["contact"]["email"] == "hi@acme.example"


async def test_provider_unknown_region_is_422_atomic(
    editor_client: httpx.AsyncClient, seed_regions: object,
) -> None:
    """An unknown region code fails the WHOLE write — no partial link state."""
    async with editor_client as ed:
        resp = await ed.post(
            f"{_API}",
            json={"name": "Bad", "region_codes": ["CA", "ZZ"]},
        )
        assert resp.status_code == 422
        # provider was not created
        listing = await ed.get(f"{_API}")
    assert all(p["name"] != "Bad" for p in listing.json())


async def test_set_reconciliation_on_update(
    editor_client: httpx.AsyncClient, seed_regions: object, seed_service: object,
) -> None:
    async with editor_client as ed:
        await ed.post(f"{_API}", json={"name": "Acme", "region_codes": ["CA", "TX"]})
        # PUT the full desired set — TX dropped, NY added, service attached
        upd = await ed.put(
            f"{_API}/acme",
            json={"name": "Acme", "region_codes": ["CA", "NY"], "service_slugs": ["plumbing"]},
        )
    assert upd.status_code == 200
    assert {r["code"] for r in upd.json()["regions"]} == {"CA", "NY"}
    assert {s["slug"] for s in upd.json()["services"]} == {"plumbing"}


async def test_update_row_field_returns_200_not_500(
    editor_client: httpx.AsyncClient, seed_service: object,
) -> None:
    """Regression (MOD-01 portrait-save 500): a PUT that changes a ROW column (here the
    description) issues an UPDATE on the provider row, which server-recomputes
    updated_at (onupdate=func.now()) and EXPIRES the attribute. Without the post-flush
    `session.refresh(provider)`, `_assemble_reads`' read of `provider.updated_at`
    happened outside the greenlet → MissingGreenlet → 500. A join-only update never
    UPDATEs the row (SQLAlchemy only writes changed columns), so it never caught this —
    this test forces the row-field path and asserts the read side still assembles."""
    async with editor_client as ed:
        await ed.post(f"{_API}", json={"name": "Acme", "service_slugs": ["plumbing"]})
        upd = await ed.put(
            f"{_API}/acme",
            json={"name": "Acme", "description": "Now with a bio.", "service_slugs": ["plumbing"]},
        )
    assert upd.status_code == 200, upd.text  # was 500 (MissingGreenlet) before the fix
    body = upd.json()
    assert body["description"] == "Now with a bio."
    # _assemble_reads ran to completion — the joined read-side is intact.
    assert {s["slug"] for s in body["services"]} == {"plumbing"}


async def test_featured_service_saves_and_reads_back(
    editor_client: httpx.AsyncClient, seed_service: object,
) -> None:
    """HOTFIX regression (John, 2026-08-19): featured_service validated 200 on both create
    and update but was never written to the row, nor read back — every other field on the
    same request (name, contact, region_codes, service_slugs) persisted fine, which is what
    made this easy to miss without a field-by-field check. See `_resolve_featured_service`
    for the write-side fix and the featured-service fetch in `_assemble_reads` for the read
    side."""
    async with editor_client as ed:
        created = await ed.post(
            f"{_API}",
            json={
                "name": "Acme",
                "service_slugs": ["plumbing"],
                "featured_service": {
                    "service_slug": "plumbing",
                    "url": "https://example.janeapp.com/book#/treatment/1",
                },
            },
        )
        assert created.status_code == 201, created.text
        assert created.json()["featured_service"] == {
            "service_slug": "plumbing",
            "url": "https://example.janeapp.com/book#/treatment/1",
        }

        # Read-back independent of the create response (GET goes through the same
        # _assemble_reads path the list/single-GET routes share).
        fetched = await ed.get(f"{_API}/acme")
        assert fetched.json()["featured_service"] == {
            "service_slug": "plumbing",
            "url": "https://example.janeapp.com/book#/treatment/1",
        }

        # Update changes it in place.
        updated = await ed.put(
            f"{_API}/acme",
            json={
                "name": "Acme",
                "service_slugs": ["plumbing"],
                "featured_service": {
                    "service_slug": "plumbing",
                    "url": "https://example.janeapp.com/book#/treatment/2",
                },
            },
        )
        assert updated.json()["featured_service"]["url"] == (
            "https://example.janeapp.com/book#/treatment/2"
        )

        # Omitting it on a later update clears it (null clears, per the schema's own doc).
        cleared = await ed.put(
            f"{_API}/acme", json={"name": "Acme", "service_slugs": ["plumbing"]}
        )
    assert cleared.json()["featured_service"] is None


async def test_featured_service_must_be_an_offered_service(
    editor_client: httpx.AsyncClient, seed_service: object,
) -> None:
    """The model_validator's own guard (a featured service the provider doesn't offer could
    never fire) — still 422, unchanged by the hotfix."""
    async with editor_client as ed:
        resp = await ed.post(
            f"{_API}",
            json={
                "name": "Acme",
                "service_slugs": [],
                "featured_service": {"service_slug": "plumbing", "url": "https://example.com"},
            },
        )
    assert resp.status_code == 422


async def test_filter_and_across_two_joins(
    editor_client: httpx.AsyncClient, seed_regions: object, seed_service: object,
    anon_client: httpx.AsyncClient,
) -> None:
    """service=plumbing&region=CA → only providers who serve CA AND offer plumbing."""
    async with editor_client as ed:
        # A: CA + plumbing (match). B: CA only. C: plumbing + TX only.
        await ed.post(
            f"{_API}",
            json={"name": "A", "region_codes": ["CA"], "service_slugs": ["plumbing"]},
        )
        await ed.post(f"{_API}", json={"name": "B", "region_codes": ["CA"]})
        await ed.post(
            f"{_API}",
            json={"name": "C", "region_codes": ["TX"], "service_slugs": ["plumbing"]},
        )
    async with anon_client as anon:
        both = await anon.get(f"{_API}", params={"service": "plumbing", "region": "CA"})
        svc_only = await anon.get(f"{_API}", params={"service": "plumbing"})
        unknown = await anon.get(f"{_API}", params={"region": "ZZ"})
    assert {p["name"] for p in both.json()} == {"A"}
    assert {p["name"] for p in svc_only.json()} == {"A", "C"}
    assert unknown.status_code == 422  # unknown filter is a client error, not empty-200


async def test_delete_provider_cascades_joins(
    editor_client: httpx.AsyncClient, seed_regions: object,
) -> None:
    async with editor_client as ed:
        await ed.post(f"{_API}", json={"name": "Acme", "region_codes": ["CA"]})
        gone = await ed.delete(f"{_API}/acme")
        assert gone.status_code == 204
        missing = await ed.get(f"{_API}/acme")
    assert missing.status_code == 404


# ---- Served regions (BACKLOG-0077) — the +Location picker's endpoint ------------


async def test_served_regions_are_set_reconciled(
    editor_client: httpx.AsyncClient, seed_regions: object, anon_client: httpx.AsyncClient
) -> None:
    # A PUT of the whole desired set: what is present is claimed, what is absent is
    # released. Two calls, and the second must not leave the first's set behind — that is
    # the difference between a picker and an append-only list.
    async with editor_client as ed:
        first = await ed.put(f"{_API}/regions/served", json={"region_codes": ["CA", "TX"]})
        assert first.status_code == 200, first.text
        assert {r["code"] for r in first.json() if r["served"]} == {"CA", "TX"}

        second = await ed.put(f"{_API}/regions/served", json={"region_codes": ["NY"]})
        assert second.status_code == 200
        assert {r["code"] for r in second.json() if r["served"]} == {"NY"}

    # And the public read carries it, because the author form and the public filter both
    # read this one endpoint.
    async with anon_client as anon:
        listed = await anon.get(f"{_API}/regions")
    assert {r["code"] for r in listed.json() if r["served"]} == {"NY"}


async def test_served_regions_empty_set_releases_everything(
    editor_client: httpx.AsyncClient, seed_regions: object
) -> None:
    # An empty set is a legitimate state, not a no-op: "we have not said where we work".
    # The provider form falls back to the whole vocabulary there, so this must be reachable
    # rather than silently ignored as "you probably did not mean that".
    async with editor_client as ed:
        await ed.put(f"{_API}/regions/served", json={"region_codes": ["CA"]})
        cleared = await ed.put(f"{_API}/regions/served", json={"region_codes": []})
    assert cleared.status_code == 200
    assert not any(r["served"] for r in cleared.json())


async def test_served_regions_unknown_code_is_422_and_changes_nothing(
    editor_client: httpx.AsyncClient, seed_regions: object
) -> None:
    # ATOMIC, like every other link write in this module. A partial apply would leave the
    # site serving a set the author never asked for — and since the only way to send an
    # unknown code is to name something outside the canonical vocabulary, skipping it
    # would be the endpoint quietly declining to say the vocabulary cannot grow this way.
    async with editor_client as ed:
        await ed.put(f"{_API}/regions/served", json={"region_codes": ["CA"]})
        bad = await ed.put(f"{_API}/regions/served", json={"region_codes": ["TX", "ZZ"]})
        assert bad.status_code == 422, bad.text
        after = await ed.get(f"{_API}/regions")
    assert {r["code"] for r in after.json() if r["served"]} == {"CA"}


async def test_served_regions_requires_editor(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as anon:
        resp = await anon.put(f"{_API}/regions/served", json={"region_codes": ["CA"]})
    assert resp.status_code in (401, 403)


async def test_serving_a_region_never_touches_provider_links(
    editor_client: httpx.AsyncClient, seed_regions: object, seed_service: object
) -> None:
    # The distinction the whole column exists for. A provider serves CA; the site then
    # says it serves only NY. The provider's link SURVIVES — un-serving is not a cascade,
    # and a picker that silently unlinked people would be destroying content through a
    # vocabulary control (PP-8).
    async with editor_client as ed:
        created = await ed.post(
            f"{_API}", json={"name": "Acme", "region_codes": ["CA"]}
        )
        assert created.status_code == 201
        await ed.put(f"{_API}/regions/served", json={"region_codes": ["NY"]})
        again = await ed.get(f"{_API}/acme")
    assert {r["code"] for r in again.json()["regions"]} == {"CA"}
