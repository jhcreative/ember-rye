"""CSV import router tests — MOD-01 AC-01.14, partial-accept + T-I6 (vendored instance).

The parser's own defenses are proven in test_csv_import.py (pure). This file proves
the ROUTER behaviour: partial-accept (good rows created, bad rows skipped with a
reason, every row accounted for), the honest summary, editor-only, and that a fatal
parse issue 422s with nothing committed.
"""

from __future__ import annotations

import httpx

_API = "/api/modules/providers"


def _upload(csv_text: str) -> dict[str, tuple[str, bytes, str]]:
    return {"file": ("providers.csv", csv_text.encode("utf-8"), "text/csv")}


async def test_partial_accept_creates_good_skips_bad(
    editor_client: httpx.AsyncClient, seed_regions: object, seed_service: object,
) -> None:
    csv_text = (
        "name,region_codes,service_slugs\n"
        "Good Co,CA,plumbing\n"          # created
        ",TX,\n"                          # skipped: missing name
        "Bad Region Co,ZZ,\n"            # skipped: unknown region
        "Bad Svc Co,CA,nonesuch\n"       # skipped: unknown service
        "Good Co,NY,\n"                  # skipped: duplicate name in file
    )
    async with editor_client as ed:
        resp = await ed.post(f"{_API}/import", files=_upload(csv_text))
    assert resp.status_code == 200
    body = resp.json()
    assert body["total_rows"] == 5
    assert body["created"] == 1
    assert body["skipped"] == 4
    # Every source row is accounted for — no silent drop (PQ-5).
    assert len(body["results"]) == 5
    reasons = {r["row"]: r["reason"] for r in body["results"] if r["status"] == "skipped"}
    assert "missing name" in reasons[3]
    assert "unknown region" in reasons[4]
    assert "unknown service" in reasons[5]
    assert "duplicate name in file" in reasons[6]


async def test_duplicate_against_existing_db_is_skipped(
    editor_client: httpx.AsyncClient, seed_regions: object,
) -> None:
    async with editor_client as ed:
        await ed.post(f"{_API}", json={"name": "Acme", "region_codes": ["CA"]})
        resp = await ed.post(f"{_API}/import", files=_upload("name\nAcme\nFresh\n"))
    body = resp.json()
    assert body["created"] == 1  # only "Fresh"
    assert any("already exists" in (r.get("reason") or "") for r in body["results"])


async def test_fatal_parse_error_commits_nothing(
    editor_client: httpx.AsyncClient,
) -> None:
    """A missing required column is fatal → 422, and no providers exist afterward."""
    async with editor_client as ed:
        resp = await ed.post(f"{_API}/import", files=_upload("title,foo\nx,y\n"))
        assert resp.status_code == 422
        listing = await ed.get(f"{_API}")
    assert listing.json() == []


async def test_import_requires_editor(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as anon:
        resp = await anon.post(f"{_API}/import", files=_upload("name\nAcme\n"))
    assert resp.status_code in (401, 403)
