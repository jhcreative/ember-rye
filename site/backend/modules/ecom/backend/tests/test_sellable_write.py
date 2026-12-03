"""DB-backed write tests for PUT/DELETE /api/modules/ecom/sellables/{page_id} (M2d).

Covers AC-M2d.02 (the server validates independently of any client mirror),
AC-M2d.04 (draft editing + read-back), AC-M2d.05 (authorization is core's rule),
AC-M2d.06 (dropping the extension keeps the page), and the facet switch.
"""

from __future__ import annotations

import uuid
from typing import Any

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import SellableExt

PHYSICAL = {
    "sellable_kind": "physical_good",
    "price_cents": 1999,
    "currency": "USD",
    "inventory_units": 3,
    "sku": "RSB-01",
}
SERVICE = {
    "sellable_kind": "service",
    "price_cents": 5000,
    "currency": "USD",
    "bookable": "offered",
}


async def _make_page(db_session: AsyncSession, *, status: str = "published") -> Page:
    page = Page(slug=f"sell-{uuid.uuid4().hex[:8]}", title="Sellable", status=status)
    db_session.add(page)
    await db_session.commit()
    return page


def _url(page_id: uuid.UUID) -> str:
    return f"/api/modules/ecom/sellables/{page_id}"


# --- AC-M2d.05: authorization is CORE's rule ---------------------------------


async def test_anonymous_cannot_write(anon_client: AsyncClient, db_session: AsyncSession) -> None:
    page = await _make_page(db_session)
    r = await anon_client.put(_url(page.id), json=PHYSICAL)
    assert r.status_code == 401


async def test_anonymous_cannot_delete(anon_client: AsyncClient, db_session: AsyncSession) -> None:
    page = await _make_page(db_session)
    assert (await anon_client.delete(_url(page.id))).status_code == 401


# --- the create/update path --------------------------------------------------


async def test_editor_creates_the_extension(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A plain core page BECOMES a sellable — the extension is created, not required
    to pre-exist."""
    page = await _make_page(db_session)
    r = await editor_client.put(_url(page.id), json=PHYSICAL)
    assert r.status_code == 200
    body = r.json()
    assert body["sellable_kind"] == "physical_good"
    # The write returns the SAME composed shape the public read serves — one read model,
    # so the editor cannot be shown a different truth than a visitor.
    assert body["price_display"] == "$19.99"
    assert body["availability"] == {"display": "3 left", "schema_org": "InStock"}


async def test_editor_updates_an_existing_extension(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    await editor_client.put(_url(page.id), json=PHYSICAL)
    r = await editor_client.put(_url(page.id), json={**PHYSICAL, "price_cents": 2500})
    assert r.status_code == 200
    assert r.json()["price_display"] == "$25.00"


async def test_write_to_a_missing_page_is_404(editor_client: AsyncClient) -> None:
    """A `sellable_ext` row cannot precede its page."""
    assert (await editor_client.put(_url(uuid.uuid4()), json=PHYSICAL)).status_code == 404


# --- the facet switch: the subtle one ---------------------------------------


async def test_switching_facet_clears_the_other_facets_fields(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Turning a physical good into a service must not leave inventory behind.

    The DB is deliberately more permissive than the API (ADR-0058 Consequences), so
    without the explicit NULLing the API itself would create the incoherent row the
    union exists to prevent. Asserted at the ROW level, because the read model would
    hide the stale column by simply not projecting it.
    """
    page = await _make_page(db_session)
    await editor_client.put(_url(page.id), json=PHYSICAL)
    r = await editor_client.put(_url(page.id), json=SERVICE)
    assert r.status_code == 200

    row = await db_session.get(SellableExt, page.id)
    await db_session.refresh(row)
    assert row.sellable_kind == "service"
    assert row.bookable == "offered"
    assert row.inventory_units is None  # the stale physical column is GONE
    assert row.sku is None


# --- AC-M2d.02: the server validates independently ---------------------------


async def test_facet_cannot_carry_another_facets_field(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The client mirror is a courtesy; THIS is the gate."""
    page = await _make_page(db_session)
    r = await editor_client.put(_url(page.id), json={**SERVICE, "inventory_units": 5})
    assert r.status_code == 422


async def test_facet_cannot_omit_its_own_required_field(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    body = dict(PHYSICAL)
    del body["inventory_units"]
    assert (await editor_client.put(_url(page.id), json=body)).status_code == 422


async def test_negative_money_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    r = await editor_client.put(_url(page.id), json={**PHYSICAL, "price_cents": -1})
    assert r.status_code == 422


async def test_a_reserved_kind_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """`digital_good` is named but not built (ADR-0058 §6). `event` was here until M2e."""
    page = await _make_page(db_session)
    for kind in ("digital_good", "widget"):
        r = await editor_client.put(_url(page.id), json={"sellable_kind": kind, "price_cents": 100})
        assert r.status_code == 422, kind


# --- AC-M2d.04: drafts are editable, and readable back ----------------------


async def test_a_draft_is_editable_and_reads_back_under_preview(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The pairing E7 shipped broken (ECOM-E1a): an editor must read back what it wrote.

    The write is deliberately NOT draft-filtered, and the read reveals a draft to an
    authenticated caller under `?preview=1` — the two halves have to agree or the
    authoring flow cannot function.
    """
    page = await _make_page(db_session, status="draft")
    assert (await editor_client.put(_url(page.id), json=PHYSICAL)).status_code == 200
    r = await editor_client.get(f"{_url(page.id)}?preview=1")
    assert r.status_code == 200
    assert r.json()["price_display"] == "$19.99"


async def test_a_draft_written_by_the_editor_stays_hidden_from_the_public(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Editing a draft must not publish it as a side effect."""
    page = await _make_page(db_session, status="draft")
    await editor_client.put(_url(page.id), json=PHYSICAL)
    assert (await anon_client.get(_url(page.id))).status_code == 404


# --- AC-M2d.06: dropping the extension keeps the PAGE ------------------------


async def test_delete_removes_the_extension_and_keeps_the_page(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """ "Stop selling this, keep the page" — a former sellable is a plain child page."""
    page = await _make_page(db_session)
    await editor_client.put(_url(page.id), json=PHYSICAL)

    assert (await editor_client.delete(_url(page.id))).status_code == 204

    assert await db_session.get(SellableExt, page.id) is None
    surviving = await db_session.get(Page, page.id)
    assert surviving is not None  # the PAGE is untouched
    assert surviving.title == "Sellable"
    # and it is no longer a sellable to anyone
    assert (await editor_client.get(_url(page.id))).status_code == 404


async def test_deleting_a_missing_extension_is_an_honest_404(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    assert (await editor_client.delete(_url(page.id))).status_code == 404


# --- ECOM-GAL-01: the product gallery is an explicit, validated choice --------
#
# The fold used to render the page's first UNPLACED gallery, so an author who placed
# their gallery in the body silently lost it from the fold — the system accepted the
# action, reported success, and rendered the opposite of the intent (PQ-5). The choice
# is now stored, and these rows pin the write half: it persists on every facet, survives
# a facet switch, can be cleared, and a name that does not resolve is REFUSED rather than
# stored as a pointer to nothing (PQ-21).


def _gallery(name: str, *, items: int = 1) -> dict[str, Any]:
    return {
        "name": name,
        "title": "",
        "layout": "slide",
        "lightbox": True,
        "items": [
            {"media_id": f"media-{name}-{i}", "alt": f"an image {i}"} for i in range(items)
        ],
    }


async def _make_page_with_galleries(db_session: AsyncSession, *names: str) -> Page:
    """A sellable page whose chosen gallery exists ON THE SITE (BACKLOG-0124).

    These used to bind the gallery on the PAGE, which is what the validator read and what the
    renderer stopped reading at BIND-01. Binding on the site is now the only arrangement that
    both passes the API and renders, so it is the only one worth setting up.
    """
    from models import SiteSettings

    settings = (await db_session.execute(select(SiteSettings))).scalars().first()
    if settings is None:
        settings = SiteSettings()
        db_session.add(settings)
    settings.galleries = [_gallery(n) for n in names]
    page = Page(
        slug=f"sell-{uuid.uuid4().hex[:8]}",
        title="Sellable",
        status="published",
    )
    db_session.add(page)
    await db_session.commit()
    return page


async def test_gallery_name_persists_and_reads_back(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page_with_galleries(db_session, "studio-shots")
    r = await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "studio-shots"})
    assert r.status_code == 200
    assert r.json()["gallery_name"] == "studio-shots"

    row = await db_session.get(SellableExt, page.id)
    await db_session.refresh(row)
    assert row.gallery_name == "studio-shots"


async def test_gallery_name_rides_every_facet(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Pictures are not a property of being a physical good — a service has them too."""
    page = await _make_page_with_galleries(db_session, "studio-shots")
    r = await editor_client.put(_url(page.id), json={**SERVICE, "gallery_name": "studio-shots"})
    assert r.status_code == 200
    assert r.json()["gallery_name"] == "studio-shots"


async def test_gallery_name_survives_a_facet_switch(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Unlike inventory or bookable, the gallery is NOT facet-conditional: turning a
    physical good into a service must not throw the author's images away."""
    page = await _make_page_with_galleries(db_session, "studio-shots")
    await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "studio-shots"})
    r = await editor_client.put(_url(page.id), json={**SERVICE, "gallery_name": "studio-shots"})
    assert r.status_code == 200
    assert r.json()["gallery_name"] == "studio-shots"


async def test_none_clears_a_previous_choice(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """"No product gallery" is an answer, so it must be expressible — a save that omitted
    the field would leave the old name standing and make "None" do nothing."""
    page = await _make_page_with_galleries(db_session, "studio-shots")
    await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "studio-shots"})
    r = await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": None})
    assert r.status_code == 200
    assert r.json()["gallery_name"] is None


async def test_omitting_the_field_defaults_to_no_gallery(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Every sellable written before this column existed reads as "no gallery chosen" —
    the migration's deliberate one-time behaviour change, not a guess at the old rule."""
    page = await _make_page_with_galleries(db_session, "studio-shots")
    r = await editor_client.put(_url(page.id), json=PHYSICAL)
    assert r.status_code == 200
    assert r.json()["gallery_name"] is None


async def test_a_name_no_binding_matches_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """PQ-21 — a pointer to a binding that does not exist is incomplete structured data.
    Storing it would produce exactly the silence this story removes: a choice accepted,
    reported as saved, and rendering nothing."""
    page = await _make_page_with_galleries(db_session, "studio-shots")
    r = await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "not-a-gallery"})
    assert r.status_code == 422
    # The FastAPI validation shape, so the Commerce tab anchors it under the control that
    # is wrong rather than raising a bare toast (PQ-12).
    assert any(d["loc"][-1] == "gallery_name" for d in r.json()["detail"])

    assert await db_session.get(SellableExt, page.id) is None


async def test_any_gallery_is_refused_on_a_page_that_has_none(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _make_page(db_session)
    r = await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "studio-shots"})
    assert r.status_code == 422


async def test_a_non_slug_name_is_refused_by_shape(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The shape check runs before the page is consulted — a binding name is slug-shaped
    (core's GalleryBinding.name), and this layer says so without needing the page."""
    page = await _make_page_with_galleries(db_session, "studio-shots")
    r = await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "Studio Shots"})
    assert r.status_code == 422


async def test_a_site_gallery_is_accepted_and_a_page_only_one_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """BACKLOG-0124 — the validator must answer the question the RENDERER asks.

    It used to read `page.galleries`, a copy BIND-01 superseded, while
    `galleryResolverFor` resolved the site-wide registry. Both halves of that disagreement
    were bad: a real site gallery was REFUSED at the API (the rockstarblends import hit this
    and wrote both copies to get product photos through), and a page-only gallery was
    ACCEPTED and then rendered as nothing at all.
    """
    from models import SiteSettings

    page = await _make_page_with_galleries(db_session, "studio-shots")
    ok = await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "studio-shots"})
    assert ok.status_code == 200

    # A binding that exists only on the page is exactly what the renderer cannot see.
    page.galleries = [_gallery("page-only")]
    settings = (await db_session.execute(select(SiteSettings))).scalars().first()
    settings.galleries = []
    await db_session.commit()

    refused = await editor_client.put(_url(page.id), json={**PHYSICAL, "gallery_name": "page-only"})
    assert refused.status_code == 422
    detail = refused.json()["detail"][0]
    assert detail["loc"] == ["body", "gallery_name"]
    assert "site" in detail["msg"]
