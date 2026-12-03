"""The Alterations Ledger's three endpoints (ALT-04 AC-5..AC-10).

The adversarial cases are the point here; the happy paths are almost incidental.

  AC-9   THE VACUOUS PASS. An empty manifest must return verified:false. "Nothing was
         missing, therefore verified" is the single most likely defect in this story and
         the most expensive, because it fails in the direction of confidence.
  AC-7   missing / changed / extra reported TOGETHER, in one response. Three separate happy
         paths would pass against an implementation that returns only the first category it
         finds.
  AC-8   `extra` alone does not fail — ADR-0070 consistency (an addition cannot lose
         anything). `unapplied` DOES fail — ADR-0075's debt coming due.
  AC-6   the manifest is exactly three fields, sorted, and byte-stable across two calls.
  AC-5   admin-only, and ordered deterministically on a tie.

**Oracle limit:** SQLite, so no CHECK enforcement and no triggers. The `scope` constraint is
not provable here — only an instance run proves it.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import fingerprint
from models import Alteration

AUTHORED = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)


def _alt(key: str, payload: dict[str, Any], **over: object) -> Alteration:
    fields: dict[str, object] = {
        "key": key,
        "label": key.replace("-", " ").title(),
        "scope": "build",
        "summary": f"What {key} changes.",
        "authored_at": AUTHORED,
        "applied_at": AUTHORED,
        "fingerprint": fingerprint(payload),
        "payload": payload,
        "origin": "scaffold",
    }
    fields.update(over)
    return Alteration(**fields)


def _entry(key: str, fp: str) -> dict[str, str]:
    """One manifest entry as the OTHER instance would publish it."""
    return {"key": key, "authored_at": "2026-06-01T12:00:00Z", "fingerprint": fp}


async def _seed(session: AsyncSession, *rows: Alteration) -> None:
    for r in rows:
        session.add(r)
    await session.commit()


@pytest.mark.asyncio
async def test_ac_5_list_is_admin_only_and_deterministically_ordered(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """AC-5 — and the tiebreak matters more than it looks.

    Build alterations are seeded in ONE transaction, so all three share an `authored_at` to
    the microsecond. Without the `key ASC` tiebreak their order varies between calls and the
    ledger appears to reshuffle itself on every refresh.
    """
    await _seed(
        db_session,
        _alt("type-pair", {"a": 1}),
        _alt("taste-set", {"b": 2}),
        _alt("site-build", {"c": 3}),
        _alt("older", {"d": 4}, authored_at=AUTHORED - timedelta(days=5)),
    )
    async with admin_client as client:
        first = await client.get("/api/alterations")
        second = await client.get("/api/alterations")

    assert first.status_code == 200, first.text
    keys = [r["key"] for r in first.json()]
    # authored_at DESC, then key ASC — the three same-instant rows in alphabetical order,
    # the genuinely older one last.
    assert keys == ["site-build", "taste-set", "type-pair", "older"]
    assert [r["key"] for r in second.json()] == keys, "the ledger reshuffles between calls"

    row = first.json()[0]
    assert set(row) == {
        "key", "label", "scope", "summary",
        "authored_at", "applied_at", "fingerprint", "origin",
    }


@pytest.mark.asyncio
async def test_ac_5_anonymous_is_refused(anon_client: httpx.AsyncClient) -> None:
    """AC-5 — the ledger names what a site was customized with; it is admin-scoped."""
    async with anon_client as anon:
        for path in ("/api/alterations", "/api/alterations/manifest"):
            resp = await anon.get(path)
            assert resp.status_code in (401, 403), f"{path} answered {resp.status_code}"


@pytest.mark.asyncio
async def test_ac_6_manifest_is_three_fields_sorted_and_byte_stable(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """AC-6 — an unstable manifest cannot be compared, so stability is the contract."""
    await _seed(db_session, _alt("type-pair", {"a": 1}), _alt("taste-set", {"b": 2}))
    async with admin_client as client:
        one = await client.get("/api/alterations/manifest")
        two = await client.get("/api/alterations/manifest")

    body = one.json()
    assert body["schema_version"] == 1
    assert [e["key"] for e in body["alterations"]] == ["taste-set", "type-pair"]
    for entry in body["alterations"]:
        # NOT applied_at (expected to differ between instances), NOT label/summary (an
        # operator may legitimately have reworded them). A diff that flags expected
        # differences is a diff nobody reads.
        assert set(entry) == {"key", "authored_at", "fingerprint"}
        assert entry["authored_at"].endswith("Z"), "not canonicalised — two instances would differ"

    # Byte-stable apart from `generated_at`, which is the one field that must move.
    assert one.json()["alterations"] == two.json()["alterations"]


@pytest.mark.asyncio
async def test_ac_9_an_empty_manifest_is_never_a_pass(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """AC-9 — the vacuous pass. The defect this endpoint most plausibly ships with."""
    await _seed(db_session, _alt("type-pair", {"a": 1}))
    async with admin_client as client:
        resp = await client.post(
            "/api/alterations/verify",
            json={"manifest": {"schema_version": 1, "generated_at": "x", "alterations": []}},
        )
    body = resp.json()
    assert resp.status_code == 200, resp.text
    assert body["verified"] is False, "an empty comparison reported as verified"
    assert body["compared_against"] == 0
    assert body["note"], "reported a failure without saying why"


@pytest.mark.asyncio
async def test_ac_7_8_missing_changed_extra_and_unapplied_together(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """AC-7/AC-8 — all four categories in ONE response.

    Combined deliberately. Three separate single-category tests would pass against an
    implementation that returns only the first thing it finds, which is the natural way to
    write this wrong.
    """
    await _seed(
        db_session,
        _alt("same", {"v": 1}),
        _alt("differs", {"v": 2}),
        _alt("only-here", {"v": 3}),
        _alt("carried", {"v": 4}, applied_at=None),
    )
    theirs = {
        "schema_version": 1,
        "generated_at": "x",
        "alterations": [
            _entry("same", fingerprint({"v": 1})),
            _entry("differs", fingerprint({"v": 99})),
            _entry("carried", fingerprint({"v": 4})),
            _entry("never-arrived", "deadbeef"),
        ],
    }
    async with admin_client as client:
        resp = await client.post("/api/alterations/verify", json={"manifest": theirs})

    body = resp.json()
    assert body["missing"] == ["never-arrived"]
    assert [c["key"] for c in body["changed"]] == ["differs"]
    assert body["extra"] == ["only-here"]
    assert body["unapplied"] == ["carried"]
    assert body["verified"] is False
    assert body["compared_against"] == 4
    # The change reports BOTH fingerprints, so an operator can tell which side moved.
    change = body["changed"][0]
    assert change["expected"] != change["actual"]


@pytest.mark.asyncio
async def test_ac_8_extra_alone_passes_but_unapplied_alone_fails(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """AC-8 — the two asymmetric cases, which encode two different ADRs.

    `extra` passing is ADR-0070: an addition cannot lose anything, so it is reported and not
    refused — the same answer the module upgrade got, because the two cases are the same
    shape and must not diverge.

    `unapplied` failing is ADR-0075's debt coming due. Import WARNED and proceeded on that
    row because nothing was lost; if verify also let it through, warn-and-proceed would be
    silent loss at the one moment somebody is deliberately checking.
    """
    await _seed(db_session, _alt("same", {"v": 1}), _alt("bonus", {"v": 9}))
    entry = _entry("same", fingerprint({"v": 1}))
    async with admin_client as client:
        ok = await client.post(
            "/api/alterations/verify",
            json={"manifest": {"schema_version": 1, "generated_at": "x", "alterations": [entry]}},
        )
        assert ok.json()["verified"] is True, ok.text
        assert ok.json()["extra"] == ["bonus"]

        # Now mark the matching row carried-not-applied. Same manifest, opposite verdict.
        row = (
            await db_session.execute(select(Alteration).where(Alteration.key == "same"))
        ).scalar_one()
        row.applied_at = None
        await db_session.commit()

        failed = await client.post(
            "/api/alterations/verify",
            json={"manifest": {"schema_version": 1, "generated_at": "x", "alterations": [entry]}},
        )
    assert failed.json()["verified"] is False, (
        "a carried-not-applied alteration passed verification"
    )
    assert failed.json()["unapplied"] == ["same"]
