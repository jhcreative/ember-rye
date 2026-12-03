"""DB-backed tests for the ONE add-on a sellable may offer (`addon_page_id`, 2026-09-17).

John's ruling, on the twelve-houses pendants: "inventory is for pendants, not chains — chains
are generic; the UI should just be an 'add chain?' checkbox; show the chain as a separate item
in the cart which can be removed." So the chain is its own sellable, the pendant names it, and
the read resolves it for the buy row. These tests pin the write's refusals and the read's
honesty; the storefront's rendering and the two cart lines are covered in the frontend suite.
"""

from __future__ import annotations

import uuid

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

PENDANT = {
    "sellable_kind": "physical_good",
    "price_cents": 4500,
    "currency": "USD",
    "inventory_units": 5,
}
CHAIN = {
    "sellable_kind": "physical_good",
    "price_cents": 800,
    "currency": "USD",
    "inventory_units": 500,
}
SERVICE = {
    "sellable_kind": "service",
    "price_cents": 5000,
    "currency": "USD",
    "bookable": "offered",
}


async def _page(
    db_session: AsyncSession, title: str, *, status: str = "published"
) -> Page:
    page = Page(
        slug=f"{title.split()[0].lower()}-{uuid.uuid4().hex[:8]}",
        title=title,
        status=status,
    )
    db_session.add(page)
    await db_session.commit()
    return page


def _url(page_id: uuid.UUID) -> str:
    return f"/api/modules/ecom/sellables/{page_id}"


async def test_a_pendant_offers_a_chain_and_the_read_resolves_it(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    chain = await _page(db_session, "a sterling chain")
    assert (await editor_client.put(_url(chain.id), json=CHAIN)).status_code == 200
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(chain.id)}
    )
    assert r.status_code == 200, r.text
    addon = r.json()["addon"]
    assert addon == {
        "page_id": str(chain.id),
        "slug": chain.slug,
        "title": "a sterling chain",
        "sellable_kind": "physical_good",
        "price_cents": 800,
        "price_display": "$8.00",
        "availability": {
            "display": None,
            "schema_org": "InStock",
        },  # 500 is comfortable: quiet
        "image_media_id": None,  # the chain has no picture anywhere
    }
    # the public read carries it too
    pub = await editor_client.get(_url(pendant.id))
    assert pub.status_code == 200 and pub.json()["addon"]["title"] == "a sterling chain"


async def test_no_addon_is_a_real_answer(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(_url(pendant.id), json=PENDANT)
    assert r.status_code == 200 and r.json()["addon"] is None


async def test_a_sellable_cannot_be_its_own_addon(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(pendant.id)}
    )
    assert r.status_code == 422
    assert r.json()["detail"][0]["loc"] == ["body", "addon_page_id"]
    assert "its own add-on" in r.json()["detail"][0]["msg"]


async def test_an_addon_must_be_a_sellable(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    plain = await _page(db_session, "about")  # a core page, no extension
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(plain.id)}
    )
    assert (
        r.status_code == 422
        and "does not name a sellable" in r.json()["detail"][0]["msg"]
    )
    r2 = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(uuid.uuid4())}
    )
    assert r2.status_code == 422


async def test_an_addon_must_be_a_physical_good(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A service does not ride along in a box."""
    consult = await _page(db_session, "a consultation")
    assert (await editor_client.put(_url(consult.id), json=SERVICE)).status_code == 200
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(consult.id)}
    )
    assert (
        r.status_code == 422
        and "physical good, not a service" in r.json()["detail"][0]["msg"]
    )


async def test_an_unpublished_addon_is_not_on_offer(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The pointer is stored (the author's decision stands); the READ withholds a draft — the
    storefront never sees a draft through a neighbour."""
    chain = await _page(db_session, "a sterling chain", status="draft")
    assert (await editor_client.put(_url(chain.id), json=CHAIN)).status_code == 200
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(chain.id)}
    )
    assert r.status_code == 200 and r.json()["addon"] is None


async def test_the_addon_carries_its_resolved_cover(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The add-on's picture is the cover ITS shop card shows — resolved through the same
    chain (thumbnail → hero → gallery → block), so the cart line built from the buy row's
    checkbox is not the one coverless line in the drawer (v0.9.83 item 1)."""
    cover = "cccccccc-1400-4574-91ba-38fcae0b1d5e"
    chain = await _page(db_session, "a sterling chain")
    chain.galleries = [{"name": "product", "items": [{"media_id": cover, "alt": "Chain"}]}]
    await db_session.commit()
    assert (await editor_client.put(_url(chain.id), json=CHAIN)).status_code == 200
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(chain.id)}
    )
    assert r.status_code == 200, r.text
    assert r.json()["addon"]["image_media_id"] == cover


async def test_a_sold_out_addon_says_so(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    chain = await _page(db_session, "a sterling chain")
    assert (
        await editor_client.put(_url(chain.id), json={**CHAIN, "inventory_units": 0})
    ).status_code == 200
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(chain.id)}
    )
    assert r.json()["addon"]["availability"]["schema_org"] == "OutOfStock"


async def test_the_addon_survives_a_facet_switch(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Common to every facet, like gallery_name — not a conditional column."""
    chain = await _page(db_session, "a sterling chain")
    assert (await editor_client.put(_url(chain.id), json=CHAIN)).status_code == 200
    thing = await _page(db_session, "a thing")
    assert (
        await editor_client.put(
            _url(thing.id), json={**PENDANT, "addon_page_id": str(chain.id)}
        )
    ).status_code == 200
    r = await editor_client.put(
        _url(thing.id), json={**SERVICE, "addon_page_id": str(chain.id)}
    )
    assert r.status_code == 200 and r.json()["addon"]["title"] == "a sterling chain"


async def test_the_stored_pointer_is_the_editors_not_the_publics(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A draft add-on: the editor's read carries `addon_page_id` (to round-trip the choice); the
    anonymous read carries neither the resolved add-on nor the pointer (a draft page's id is
    not the public's business)."""
    chain = await _page(db_session, "a sterling chain", status="draft")
    assert (await editor_client.put(_url(chain.id), json=CHAIN)).status_code == 200
    pendant = await _page(db_session, "leo pendant")
    r = await editor_client.put(
        _url(pendant.id), json={**PENDANT, "addon_page_id": str(chain.id)}
    )
    assert (
        r.status_code == 200
        and r.json()["addon"] is None
        and r.json()["addon_page_id"] == str(chain.id)
    )
    ed = await editor_client.get(_url(pendant.id) + "?preview=1")
    assert ed.json()["addon_page_id"] == str(chain.id)
    pub = await anon_client.get(_url(pendant.id))
    assert (
        pub.status_code == 200
        and pub.json()["addon"] is None
        and pub.json()["addon_page_id"] is None
    )
