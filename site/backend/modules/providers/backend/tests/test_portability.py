"""DEPLOY-08 / ADR-0053 — the providers module's Path P export.

Providers is the module that PROVES the export seam; ecom reuses it when ECOM-FRESH's
schema lands. So these tests pin the seam's contract as much as this module's data.

Runs vendored — module suites only execute from a scaffolded instance tree, which CI
builds in the `backend — pytest (core + vendored module suites, MOD-02)` job.
"""

from __future__ import annotations

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.modules import module_clearers, module_exporters
from modules.providers.backend.models import (
    Provider,
    Region,
    Service,
    provider_regions,
    provider_services,
)
from modules.providers.backend.portability import (
    PROVIDER_COLUMNS,
    clear_module,
    export_module,
    import_module,
)


def test_image_media_id_is_exported() -> None:
    """A provider's portrait is a media id whose bytes travel in core's media export.

    Drop this column and every provider exports "correctly" while the rebuilt site
    shows no provider portraits — the same failure mode as core's hero_media_id.
    """
    assert "image_media_id" in PROVIDER_COLUMNS


def test_featured_service_columns_are_exported() -> None:
    """HOTFIX regression (John, 2026-08-19): these two columns were missing entirely.

    Found the hard way — the CRUD save/read bug (router.py, _resolve_featured_service)
    was fixed, real data was entered on a running instance, and a rebuild from that
    instance's own export would have silently dropped every one of those edits, because
    `canon_row(p, PROVIDER_COLUMNS)` only serializes what this list names. The import
    side (`decanon_row(row, Provider)`) was never broken — it reads off the model's real
    columns — it was just never handed the data. Exactly the failure mode this file's own
    module docstring warns about for the join tables, one column further in.
    """
    assert "featured_service_id" in PROVIDER_COLUMNS
    assert "featured_service_url" in PROVIDER_COLUMNS


@pytest.mark.asyncio
async def test_export_shape_covers_tables_and_joins(db_session: AsyncSession) -> None:
    data = await export_module(db_session)
    for key in (
        "providers",
        "regions",
        "services",
        # The join tables. No model class, therefore the easiest thing to omit — and
        # omitting them rebuilds a site where nothing is categorised, served, or tagged.
        "provider_regions",
        "provider_services",
        "provider_tags",
    ):
        assert key in data, f"providers export is missing {key}"


@pytest.mark.asyncio
async def test_export_is_deterministic_and_canonical(db_session: AsyncSession) -> None:
    """Two exports of unchanged data must be identical, or DEPLOY-10's deep-equal
    round-trip proof can never distinguish a real difference from row ordering."""
    db_session.add_all(
        [
            Provider(slug="b-provider", name="B"),
            Provider(slug="a-provider", name="A"),
            Region(code="nw", name="North West"),
            Service(slug="delivery", name="Delivery"),
        ]
    )
    await db_session.commit()

    first = await export_module(db_session)
    second = await export_module(db_session)
    assert first == second

    # Ordered by ID, not by slug — core's `sort_rows` uses the primary key deliberately:
    # it is the one field that does not move when an author renames something, so two
    # exports either side of a slug edit still diff cleanly on the row that changed.
    ids = [p["id"] for p in first["providers"]]
    assert ids == sorted(ids), "rows are not ordered by the canonical stable key"
    # Canonical form comes from core, not from a module-local convention: ids are
    # lowercase strings, timestamps are UTC with a Z.
    if first["providers"]:
        row = first["providers"][0]
        assert isinstance(row["id"], str) and row["id"] == row["id"].lower()
        assert row["created_at"].endswith("Z")


@pytest.mark.asyncio
async def test_featured_service_survives_export_and_reimport(db_session: AsyncSession) -> None:
    """The actual regression, end to end: a provider whose featured service was set
    through the (now-fixed) CRUD path must still have it after a rebuild's
    export -> clear -> import cycle — not just after a plain save.

    Before the PROVIDER_COLUMNS fix, this went 200/200 the whole way through (export
    "succeeds", import "succeeds") while silently carrying `None` for both columns —
    the same class of clean-looking-but-lossy failure `test_clear_...` above guards
    against for the join tables.
    """
    service = Service(slug="featured-svc", name="Featured Service")
    db_session.add(service)
    await db_session.flush()
    provider = Provider(
        slug="has-a-featured-service",
        name="Has A Featured Service",
        featured_service_id=service.id,
        featured_service_url="https://example.com/book/1",
    )
    db_session.add(provider)
    await db_session.flush()
    await db_session.execute(
        provider_services.insert().values(provider_id=provider.id, service_id=service.id)
    )
    await db_session.flush()

    exported = await export_module(db_session)
    await clear_module(db_session)
    await import_module(db_session, exported)

    reimported = (
        await db_session.execute(select(Provider).where(Provider.slug == "has-a-featured-service"))
    ).scalar_one()
    assert reimported.featured_service_id == service.id
    assert reimported.featured_service_url == "https://example.com/book/1"


@pytest.mark.asyncio
async def test_the_seam_resolves_this_module(db_session: AsyncSession) -> None:
    """core.portability discovers the exporter by import path.

    Before 2026-07-29 this file did not exist, so the seam resolved to the `absent`
    marker while ADR-0053 claimed providers was in Path P v1 scope — record and reality
    disagreeing, which is the drift this project keeps paying for.
    """
    exporters = module_exporters()
    if "providers" not in exporters:
        pytest.skip("providers not installed in this instance")
    data = await exporters["providers"](db_session)
    assert data.get("__exporter__") != "absent", "the seam did not find the real exporter"
    assert "providers" in data


@pytest.mark.asyncio
async def test_the_seam_resolves_a_clearer_for_this_module(db_session: AsyncSession) -> None:
    """PORT-06. A module that owns tables must also be able to EMPTY them.

    The seam was two functions until 2026-08-07, so `import_module` appended onto whatever
    the target already held. This module is the one that exposed it: its migration seeds 62
    North American regions, so a freshly scaffolded target is NOT empty, and the import
    re-inserted the exported copies and died on UNIQUE(code).
    """
    clearers = module_clearers()
    if "providers" not in clearers:
        pytest.skip("providers not installed in this instance")


@pytest.mark.asyncio
async def test_clear_empties_the_join_tables_and_their_rows(db_session: AsyncSession) -> None:
    """The clear must reach the JOIN tables, not just the rows they reference.

    Asserted by exporting afterwards rather than by counting rows directly: the export is
    what a rebuild actually consumes, so an empty export is the honest proof that nothing
    survives to be appended onto. A clear that missed `provider_regions` would leave
    orphaned links behind and re-insert duplicates on the next import — the same class of
    loss this module's exporter exists to prevent.
    """
    provider = Provider(slug="clear-me", name="Clear Me")
    region = Region(code="ZZ", name="Nowhere")
    service = Service(slug="clear-svc", name="Clear Service")
    db_session.add_all([provider, region, service])
    await db_session.flush()
    # The joins are plain Core Tables with NO relationship() (models.py is explicit about
    # it), so they are written the same way export_module reads them — directly.
    await db_session.execute(
        provider_regions.insert().values(provider_id=provider.id, region_id=region.id)
    )
    await db_session.execute(
        provider_services.insert().values(provider_id=provider.id, service_id=service.id)
    )
    await db_session.flush()

    before = await export_module(db_session)
    assert before["providers"], "precondition: the provider must exist before clearing"
    assert before["provider_regions"], "precondition: the region link must exist"
    assert before["provider_services"], "precondition: the service link must exist"

    await clear_module(db_session)

    after = await export_module(db_session)
    for key in (
        "providers",
        "regions",
        "services",
        "provider_regions",
        "provider_services",
        "provider_tags",
    ):
        assert after[key] == [], f"{key} survived clear_module() and would be appended onto"
