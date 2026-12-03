"""The fold — the pitch beside the cover and the product gallery (v0.9.83 item 2, John
2026-09-20).

One endpoint for the two fold fields, validated by core's Section content nodes and the site
gallery registry: what the fold renders is exactly what a Section could, and a Commerce-tab
save cannot touch the pitch.
"""

from __future__ import annotations

import uuid
from typing import Any

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

OIL = {
    "sellable_kind": "physical_good",
    "price_cents": 6900,
    "currency": "USD",
    "inventory_units": 12,
}

PITCH: list[dict[str, Any]] = [
    {
        "type": "p",
        "inlines": [
            {"type": "text", "text": "Rockstar Woman", "marks": ["strong"]},
            {"type": "text", "text": " helps amplify warmth, comfort and connection."},
        ],
    },
    {
        "type": "ul",
        "items": [
            {"type": "li", "inlines": [{"type": "text", "text": "Manage dryness"}]},
            {"type": "li", "inlines": [{"type": "text", "text": "Rekindle desire"}]},
        ],
    },
]


def _shape(nodes: list[dict[str, Any]]) -> list[tuple[Any, ...]]:
    """The pitch as (type, [(text, marks)…]) per node — the read fills schema defaults
    (`href: None`, `marks: []`) the write omitted, so equality is on what was said."""
    out: list[tuple[Any, ...]] = []
    for n in nodes:
        if n["type"] == "ul":
            out.append(
                (
                    "ul",
                    [
                        [(i["text"], i.get("marks") or []) for i in it["inlines"]]
                        for it in n["items"]
                    ],
                )
            )
        else:
            out.append((n["type"], [(i["text"], i.get("marks") or []) for i in n["inlines"]]))
    return out


async def _page(db_session: AsyncSession, title: str) -> Page:
    page = Page(
        slug=f"{title.split()[0].lower()}-{uuid.uuid4().hex[:8]}", title=title, status="published"
    )
    db_session.add(page)
    await db_session.commit()
    return page


def _url(page_id: uuid.UUID, tail: str = "") -> str:
    return f"/api/modules/ecom/sellables/{page_id}{tail}"


async def test_no_pitch_reads_null(editor_client: AsyncClient, db_session: AsyncSession) -> None:
    oil = await _page(db_session, "rockstar woman")
    r = await editor_client.put(_url(oil.id), json=OIL)
    assert r.status_code == 200, r.text
    assert r.json()["pitch"] is None


async def test_pitch_round_trips_and_survives_a_commerce_save(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    oil = await _page(db_session, "rockstar woman")
    assert (await editor_client.put(_url(oil.id), json=OIL)).status_code == 200
    r = await editor_client.put(_url(oil.id, "/fold"), json={"pitch": PITCH})
    assert r.status_code == 200, r.text
    assert _shape(r.json()["pitch"]) == _shape(PITCH)
    # the public read carries it
    pub = await editor_client.get(_url(oil.id))
    assert _shape(pub.json()["pitch"]) == _shape(PITCH)
    # a whole-record Commerce save changes the price and leaves the words alone
    again = await editor_client.put(_url(oil.id), json={**OIL, "price_cents": 7500})
    assert again.status_code == 200, again.text
    assert again.json()["price_cents"] == 7500
    assert _shape(again.json()["pitch"]) == _shape(PITCH)


async def test_an_empty_pitch_clears_it(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    oil = await _page(db_session, "rockstar woman")
    assert (await editor_client.put(_url(oil.id), json=OIL)).status_code == 200
    assert (
        await editor_client.put(_url(oil.id, "/fold"), json={"pitch": PITCH})
    ).status_code == 200
    r = await editor_client.put(_url(oil.id, "/fold"), json={"pitch": []})
    assert r.status_code == 200
    assert r.json()["pitch"] is None


async def test_the_pitch_is_validated_by_core_section_nodes(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A bare `li` is not a content node (it lives only inside a `ul`) and a made-up node
    type is nothing at all — core's union refuses both at the edge, the same way it refuses
    them in a Section body."""
    oil = await _page(db_session, "rockstar woman")
    assert (await editor_client.put(_url(oil.id), json=OIL)).status_code == 200
    bare_li = await editor_client.put(
        _url(oil.id, "/fold"), json={"pitch": [{"type": "li", "inlines": []}]}
    )
    assert bare_li.status_code == 422
    unknown = await editor_client.put(
        _url(oil.id, "/fold"), json={"pitch": [{"type": "marquee", "text": "hi"}]}
    )
    assert unknown.status_code == 422


async def test_pitch_is_not_on_the_commerce_write(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """`SellableExtIn` forbids extras, so a Commerce body carrying `pitch` is refused rather
    than silently accepted — the field has exactly one door."""
    oil = await _page(db_session, "rockstar woman")
    r = await editor_client.put(_url(oil.id), json={**OIL, "pitch": PITCH})
    assert r.status_code == 422


async def test_the_fold_sets_the_product_gallery_against_the_site_registry(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The gallery choice moved to the fold band with the pitch (John: "how do I set a
    product gallery?"). Same validator as the whole-record PUT: a name the SITE registry does
    not hold is refused on the field; a held one is stored; null clears it."""
    from sqlalchemy import select

    from models import SiteSettings

    settings = (await db_session.execute(select(SiteSettings))).scalars().first()
    if settings is None:
        settings = SiteSettings()
        db_session.add(settings)
    settings.galleries = [
        {
            "name": "product-oil",
            "items": [{"media_id": "dddddddd-1400-4574-91ba-38fcae0b1d5e", "alt": "Bottle"}],
        }
    ]
    await db_session.commit()

    oil = await _page(db_session, "rockstar woman")
    assert (await editor_client.put(_url(oil.id), json=OIL)).status_code == 200
    unknown = await editor_client.put(
        _url(oil.id, "/fold"), json={"pitch": PITCH, "gallery_name": "nope"}
    )
    assert unknown.status_code == 422
    assert unknown.json()["detail"][0]["loc"] == ["body", "gallery_name"]
    ok = await editor_client.put(
        _url(oil.id, "/fold"), json={"pitch": PITCH, "gallery_name": "product-oil"}
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["gallery_name"] == "product-oil"
    # the Commerce tab's whole-record save round-trips the choice, never nulls it
    again = await editor_client.put(
        _url(oil.id), json={**OIL, "gallery_name": "product-oil", "price_cents": 7500}
    )
    assert again.json()["gallery_name"] == "product-oil"
    cleared = await editor_client.put(_url(oil.id, "/fold"), json={"pitch": PITCH})
    assert cleared.json()["gallery_name"] is None
    assert _shape(cleared.json()["pitch"]) == _shape(PITCH)


async def test_pitch_404s_for_a_page_that_is_not_a_sellable(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _page(db_session, "plain page")
    r = await editor_client.put(_url(page.id, "/fold"), json={"pitch": PITCH})
    assert r.status_code == 404
