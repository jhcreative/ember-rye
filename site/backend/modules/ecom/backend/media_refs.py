"""The ecom module's answer to "what names each media row?" (core.media_referrers, BACKLOG-0198).

Two places keep a media reference here, and neither is a cascade the DB would honour the
way a merchant expects: an option value's picture (`EcomOptionValue.image_media_id`, a
`SET NULL` FK — a delete would silently blank Small's photo) and the trust strip's mark
(`EcomConfig.trust_strip_mark_media_id`, a string — a delete would 404 the mark on every
product page). Both are declared so the delete is refused and names them.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.media_referrers import MediaReferrer
from models import Page

from .models import EcomConfig, EcomOptionValue


async def media_referrers(session: AsyncSession) -> dict[str, list[MediaReferrer]]:
    index: dict[str, list[MediaReferrer]] = {}
    values = (
        await session.execute(
            select(
                Page.slug,
                Page.title,
                EcomOptionValue.option_key,
                EcomOptionValue.option_value,
                EcomOptionValue.image_media_id,
            )
            .join(Page, Page.id == EcomOptionValue.page_id)
            .where(EcomOptionValue.image_media_id.is_not(None))
            .order_by(Page.slug, EcomOptionValue.option_key, EcomOptionValue.option_value)
        )
    ).all()
    for slug, title, key, value, mid in values:
        index.setdefault(str(mid).lower(), []).append(
            MediaReferrer(
                "ecom_option_value",
                f"Product: {title} — picture for {key} {value}",
                f"/workbench/{slug}/x/commerce",
            )
        )
    config = (await session.execute(select(EcomConfig))).scalars().first()
    mark = (config.trust_strip_mark_media_id or "").lower() if config else ""
    if mark:
        index.setdefault(mark, []).append(
            MediaReferrer(
                "ecom_trust_strip_mark",
                "Shop: the trust strip's mark",
                "/workbench/commerce/ecom/orders",
            )
        )
    return index
