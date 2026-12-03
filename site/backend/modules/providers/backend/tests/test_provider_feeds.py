"""Providers module feed source (FEEDS-03d / ADR-0034) — the "all providers" provider.

Runs in a vendored `--module providers` instance. The module declares one feed
(`module.json` feeds `ref: "all"`) and registers an in-process provider; the
ModuleFeedConnector calls that provider with only a `limit` (it self-opens a session),
so the DB logic lives in the session-taking `all_providers_records`, tested here
directly against the test DB. The seam itself (binding → dispatch → honest status) is
covered by the core suite's test_feeds_module.py; scaffold codegen of the manifest by
scaffold/tests/module-install.test.js.
"""

from __future__ import annotations

from datetime import UTC, datetime

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Tag
from modules.providers.backend.feeds import (
    all_providers_records,
    all_providers_records_scoped,
    providers_placed_in_tag_records,
)
from modules.providers.backend.models import Provider

_API = "/api/modules/providers"


async def _make_provider(
    ed: httpx.AsyncClient,
    name: str,
    *,
    website: str | None = None,
    description: str | None = None,
    tag_ids: list[str] | None = None,
) -> dict:
    body: dict = {"name": name}
    if website is not None:
        body["contact"] = {"website": website}
    if description is not None:
        body["description"] = description
    if tag_ids is not None:
        body["tag_ids"] = tag_ids
    resp = await ed.post(_API, json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_all_providers_records_carry_the_well_known_feed_keys(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async with editor_client as ed:
        await _make_provider(
            ed, "Acme Plumbing", website="https://acme.example", description="Fast + fair."
        )
    records = await all_providers_records(db_session, 10)
    assert len(records) == 1
    rec = records[0]
    assert rec["title"] == "Acme Plumbing"
    assert rec["link"] == "https://acme.example"  # contact.website
    assert rec["description"] == "Fast + fair."
    assert "published_at" in rec  # updated_at → ISO string
    assert rec["slug"]  # MOD-11 AC-06 — always present, resolves the sidepanel's fetch


# ── MOD-11 AC-04 · "Book with {first name}", not the full name ────────────────────────


async def test_cta_label_reads_book_with_first_name(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async with editor_client as ed:
        await _make_provider(ed, "Angela Fisher, PhD", website="https://acme.example")
    rec = (await all_providers_records(db_session, 10))[0]
    assert rec["cta_label"] == "Book with Angela"


async def test_cta_label_strips_the_honorific_before_taking_the_first_name(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    # Same regex ProviderSearch.tsx's own firstNameOf uses — "Dr. Angela Fisher" reads
    # "Angela", not "Dr.".
    async with editor_client as ed:
        await _make_provider(ed, "Dr. Angela Fisher", website="https://acme.example")
    rec = (await all_providers_records(db_session, 10))[0]
    assert rec["cta_label"] == "Book with Angela"


async def test_cta_label_absent_when_there_is_nowhere_to_send_the_click(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    # The still-honest-empty case (MOD-11 DoD): no contact_website and no featured_url →
    # no link → no cta_label at all, not a label pointing nowhere (PQ-5), unchanged by the
    # wording fix.
    async with editor_client as ed:
        await _make_provider(ed, "No Website")
    rec = (await all_providers_records(db_session, 10))[0]
    assert "link" not in rec or rec["link"] == ""
    assert "cta_label" not in rec


async def test_featured_service_link_wins_only_in_its_own_scoped_feed(
    editor_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_service: object,
) -> None:
    """THE LINK DECISION (FEEDS-04) — untested until now because `featured_service` could
    not actually be persisted (HOTFIX, John 2026-08-19; see test_providers_crud.py's
    test_featured_service_saves_and_reads_back for the write/read-side fix). This logic in
    `all_providers_records_scoped` was itself already correct; it simply could never
    previously receive real data to run against, so every record silently fell to
    `contact_website` regardless of feed scope — indistinguishable from "working" unless
    you knew to check which link came out.
    """
    async with editor_client as ed:
        await ed.post(
            _API,
            json={
                "name": "Acme Plumbing",
                "service_slugs": ["plumbing"],
                "contact": {"website": "https://acme.example/profile"},
                "featured_service": {
                    "service_slug": "plumbing",
                    "url": "https://acme.example/book/plumbing",
                },
            },
        )

    # Scoped to the featured service → the deep link to that one appointment.
    scoped = await all_providers_records_scoped(db_session, 10, "service:plumbing")
    assert scoped[0]["link"] == "https://acme.example/book/plumbing"

    # Unscoped → falls back to the profile link, byte-identical to a provider with no
    # featured service at all.
    unscoped = await all_providers_records(db_session, 10)
    assert unscoped[0]["link"] == "https://acme.example/profile"


async def test_scope_mismatch_falls_to_initial_consult_before_the_profile_link(
    editor_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_service: object,
) -> None:
    """THE LINK DECISION, revised (John, 2026-08-20 — "I gave you a wrong decision
    yesterday"): a scope mismatch used to go straight to the bare profile link. Now it
    checks one more thing first — is this provider's OWN featured service Initial
    Consultation? If so, that link is never the WRONG appointment the way a mismatched
    specialty booking would be, so it's offered before falling all the way to the profile
    page. Only the mismatch case changes; an exact scope match still wins outright (covered
    above), and a mismatch against anything OTHER than Initial Consultation still falls all
    the way through (covered by the second provider below).
    """
    async with editor_client as ed:
        await ed.post(
            f"{_API}/services", json={"slug": "initial-consult", "name": "Initial Consultation"}
        )
        # Offers both plumbing and the initial consult; featured on the consult, not plumbing.
        await ed.post(
            _API,
            json={
                "name": "Acme Consult-Featured",
                "service_slugs": ["plumbing", "initial-consult"],
                "contact": {"website": "https://acme.example/profile-2"},
                "featured_service": {
                    "service_slug": "initial-consult",
                    "url": "https://acme.example/book/consult",
                },
            },
        )
        # Same shape, but featured on a THIRD service that is neither the scope nor
        # Initial Consultation — must still fall all the way to the profile link.
        await ed.post(f"{_API}/services", json={"slug": "electrical", "name": "Electrical"})
        await ed.post(
            _API,
            json={
                "name": "Acme Electrical-Featured",
                "service_slugs": ["plumbing", "electrical"],
                "contact": {"website": "https://acme.example/profile-3"},
                "featured_service": {
                    "service_slug": "electrical",
                    "url": "https://acme.example/book/electrical",
                },
            },
        )

    # Scoped to plumbing — neither provider's featured service matches plumbing.
    scoped = await all_providers_records_scoped(db_session, 10, "service:plumbing")
    by_title = {r["title"]: r["link"] for r in scoped}
    assert by_title["Acme Consult-Featured"] == "https://acme.example/book/consult"
    assert by_title["Acme Electrical-Featured"] == "https://acme.example/profile-3"


async def test_facets_emit_both_forms_and_they_cannot_drift(
    editor_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_regions: object,
    seed_service: object,
) -> None:
    # ADR-0084. `regions` is the AUTHOR's token — a joined display string, and its value must
    # not change, because {{regions}} is shipped on every instance. `regions_values` is
    # renderer-owned and carries the same values unjoined so the card can print one chip each.
    #
    # Two representations of one fact is the accepted cost of not breaking a shipped token, and
    # this is the assertion that pays for it: the joined string is EXACTLY the join of the
    # list. Anything that edits one and not the other goes red here.
    async with editor_client as ed:
        await ed.post(
            _API,
            json={
                "name": "Acme Plumbing",
                "region_codes": ["CA", "TX"],
                "service_slugs": ["plumbing"],
            },
        )
    rec = (await all_providers_records(db_session, 10))[0]

    assert rec["regions_values"] == ["CA", "TX"]  # ordered by code, as the query orders
    assert rec["regions"] == " · ".join(rec["regions_values"])
    assert rec["services_values"] == ["Plumbing"]
    assert rec["services"] == " · ".join(rec["services_values"])


async def test_services_lead_resolves_the_scope_slug_to_the_providers_own_service_name(
    editor_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_service: object,
) -> None:
    # `scope` on a service-scoped binding is a SLUG ("service:plumbing"); `services_values`
    # holds NAMES (feeds.py comment, "a service has no short form"). `services_lead` is the
    # renderer-owned bridge (ADR-0084 family) that lets the feed panel's facet row lead with
    # the chip that actually explains why a card is in a narrowed feed, without the render
    # layer resolving a slug it was never given a name for.
    async with editor_client as ed:
        second = await ed.post(f"{_API}/services", json={"slug": "hair-care", "name": "Hair Care"})
        assert second.status_code == 201, second.text
        await ed.post(
            _API,
            json={"name": "Acme Plumbing", "service_slugs": ["plumbing", "hair-care"]},
        )

    plumbing_scoped = await all_providers_records_scoped(db_session, 10, "service:plumbing")
    assert plumbing_scoped[0]["services_lead"] == "Plumbing"

    haircare_scoped = await all_providers_records_scoped(db_session, 10, "service:hair-care")
    assert haircare_scoped[0]["services_lead"] == "Hair Care"

    unscoped = await all_providers_records_scoped(db_session, 10, None)
    assert "services_lead" not in unscoped[0]


async def test_services_lead_absent_when_scope_names_a_service_this_provider_lacks(
    editor_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_service: object,
) -> None:
    # An UNKNOWN or unrelated scope degrades to "no lead" rather than fabricating one — the
    # same honesty rule `_parse_scope`'s own docstring names for a scope that has outlived
    # the thing it pointed to.
    async with editor_client as ed:
        second = await ed.post(f"{_API}/services", json={"slug": "hair-care", "name": "Hair Care"})
        assert second.status_code == 201, second.text
        await ed.post(_API, json={"name": "Acme Plumbing", "service_slugs": ["plumbing"]})

    scoped = await all_providers_records_scoped(db_session, 10, "service:hair-care")
    # Scope filters providers to those OFFERING hair-care — Acme doesn't, so it's excluded
    # entirely rather than showing up with no lead chip.
    assert scoped == []


async def test_a_provider_with_no_facets_emits_neither_form(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    # The key's ABSENCE is what lets `{{^regions}}` fire and what keeps a blank tag line off
    # the card. Adding the second key must not turn "no regions" into an empty list, which
    # would be present-and-falsy — a different thing to a template and to the renderer.
    async with editor_client as ed:
        await _make_provider(ed, "No Facets")
    rec = (await all_providers_records(db_session, 10))[0]
    assert "regions" not in rec and "regions_values" not in rec
    assert "services" not in rec and "services_values" not in rec


async def test_all_providers_records_newest_first_and_capped(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async with editor_client as ed:
        await _make_provider(ed, "Older")
        await _make_provider(ed, "Newer")
    # Pin updated_at explicitly — func.now() is CURRENT_TIMESTAMP (second resolution) on
    # SQLite, so two rapid inserts tie and the desc order is undefined.
    older = (
        await db_session.execute(select(Provider).where(Provider.name == "Older"))
    ).scalar_one()
    newer = (
        await db_session.execute(select(Provider).where(Provider.name == "Newer"))
    ).scalar_one()
    older.updated_at = datetime(2026, 1, 1, tzinfo=UTC)
    newer.updated_at = datetime(2026, 6, 1, tzinfo=UTC)
    await db_session.commit()

    records = await all_providers_records(db_session, 10)
    assert [r["title"] for r in records] == ["Newer", "Older"]  # newest-first
    assert len(await all_providers_records(db_session, 1)) == 1  # limit-capped


async def test_all_providers_records_empty_when_none(db_session: AsyncSession) -> None:
    assert await all_providers_records(db_session, 10) == []


# ---- Per-tag syndication provider (ADR-0034 /rss/tag/{slug}) ---------------------


async def test_providers_placed_in_tag_records_only_returns_placed(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    tag = Tag(slug="plumbing", name="Plumbing")
    db_session.add(tag)
    await db_session.commit()
    await db_session.refresh(tag)
    async with editor_client as ed:
        await _make_provider(ed, "Placed", tag_ids=[str(tag.id)])
        await _make_provider(ed, "Unplaced")
    records = await providers_placed_in_tag_records(db_session, "plumbing", 10)
    assert [r["title"] for r in records] == ["Placed"]


async def test_providers_placed_in_unknown_tag_is_empty(db_session: AsyncSession) -> None:
    assert await providers_placed_in_tag_records(db_session, "no-such-tag", 10) == []


# ---- BACKLOG-0247 — the tag counter agrees with the provider -----------------


async def test_provider_counts_by_tag_agree_with_the_records(
    editor_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    from core.integrations import tag_syndication as ts
    from modules.providers.backend.feeds import MODULE_KEY, provider_counts_by_tag

    tags = [Tag(slug=f"k{i}", name=f"K{i}") for i in range(3)]
    db_session.add_all(tags)
    await db_session.commit()
    for t in tags:
        await db_session.refresh(t)
    async with editor_client as ed:
        await _make_provider(ed, "A", tag_ids=[str(tags[0].id), str(tags[1].id)])
        await _make_provider(ed, "B", tag_ids=[str(tags[0].id)])
        await _make_provider(ed, "Unplaced")
    counts = await provider_counts_by_tag(db_session)
    for t in tags:
        records = await providers_placed_in_tag_records(db_session, t.slug, 1000)
        assert counts.get(t.slug, 0) == len(records)
    assert counts == {"k0": 2, "k1": 1}
    assert MODULE_KEY in ts.tag_count_providers()
