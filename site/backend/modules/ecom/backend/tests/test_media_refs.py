"""BACKLOG-0198 — the ecom module declares what names a media row, so `DELETE /api/media/{id}`
refuses rather than blanking an option value's picture or 404ing the strip's mark."""

from __future__ import annotations

import uuid

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media, Page
from modules.ecom.backend.media_refs import media_referrers
from modules.ecom.backend.models import EcomConfig, EcomOptionValue, SellableExt


async def _photo(db_session: AsyncSession) -> uuid.UUID:
    mid = uuid.uuid4()
    db_session.add(
        Media(
            id=mid,
            filename="gold.png",
            content_type="image/png",
            size_bytes=10,
            storage_key=f"media/{mid}.png",
        )
    )
    await db_session.commit()
    return mid


async def test_an_option_values_picture_and_the_strip_mark_are_named(
    db_session: AsyncSession, editor_client: AsyncClient
) -> None:
    page = Page(slug="pendant", title="Twelve houses pendant", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=4200,
            currency="USD",
            inventory_units=10,
        )
    )
    gold = await _photo(db_session)
    db_session.add(
        EcomOptionValue(
            page_id=page.id,
            tenant_id="default",
            option_key="metal",
            option_value="gold",
            position=0,
            image_media_id=gold,
        )
    )
    db_session.add(EcomConfig(tenant_id="default", trust_strip_mark_media_id=str(gold).upper()))
    await db_session.commit()

    index = await media_referrers(db_session)
    found = index[str(gold).lower()]
    assert [(r.kind, r.label, r.href) for r in found] == [
        (
            "ecom_option_value",
            "Product: Twelve houses pendant — picture for metal gold",
            "/workbench/pendant/x/commerce",
        ),
        (
            "ecom_trust_strip_mark",
            "Shop: the trust strip's mark",
            "/workbench/commerce/ecom/orders",
        ),
    ]
    assert str(uuid.uuid4()) not in index

    # Through the router: the seam is what core's delete consults.
    res = await editor_client.delete(f"/api/media/{gold}")
    assert res.status_code == 409, res.text
    kinds = [r["kind"] for r in res.json()["error"]["details"]["referrers"]]
    assert kinds == ["ecom_option_value", "ecom_trust_strip_mark"]
