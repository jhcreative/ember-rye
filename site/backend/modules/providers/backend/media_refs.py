"""The providers module's answer to "what names each media row?" (core.media_referrers,
BACKLOG-0198): a provider's portrait (`Provider.image_media_id`, a `SET NULL` FK that would
otherwise blank the portrait silently on delete).
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.media_referrers import MediaReferrer

from .models import Provider


async def media_referrers(session: AsyncSession) -> dict[str, list[MediaReferrer]]:
    rows = (
        await session.execute(
            select(Provider.slug, Provider.name, Provider.image_media_id)
            .where(Provider.image_media_id.is_not(None))
            .order_by(Provider.slug)
        )
    ).all()
    index: dict[str, list[MediaReferrer]] = {}
    # No per-provider URL exists; the admin list is where a portrait is changed.
    for slug, name, mid in rows:
        index.setdefault(str(mid).lower(), []).append(
            MediaReferrer("provider_portrait", f"Provider: {name} ({slug}) — portrait", None)
        )
    return index
