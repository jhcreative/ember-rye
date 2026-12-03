"""Card-image resolution (BACKLOG-0106): the one resolver every card surface uses — core's
listings and the blog and ecom modules (imported through `routers.pages`, which re-exports it).

Moved verbatim out of `routers/pages.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import re
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, SiteSettings
from schemas.pages import MEDIA_ID_REGEX

# A card cover media_id MUST be UUID-shaped (ALBUM-02, Orly M-1). thumbnail/hero are
# UUID-constrained at the write edge (MEDIA_ID_REGEX on PageCreate/PageUpdate), but
# gallery-item and block media_ids are NOT (only max_length=64) — so a rung sourced from
# them could otherwise surface an arbitrary author-controlled string in card_media_id,
# re-opening the inline-CSS-url() injection the ALBUM-01 edge constraint closed (see
# [[reference_media_id_css_url_sink]]). card_media_id is a read PROJECTION with no write
# edge, so the resolver IS the choke point: guarding here makes the field uniformly
# "UUID-shaped or null", so the ALBUM-03 grid is safe BY CONSTRUCTION regardless of its
# render sink — not dependent on each renderer remembering to encode.
_MEDIA_ID_RE = re.compile(MEDIA_ID_REGEX)


def _valid_card_id(media_id: str | None) -> bool:
    """True iff media_id is a canonical UUID — a safe card-cover reference (Orly M-1)."""
    return media_id is not None and _MEDIA_ID_RE.match(media_id) is not None


# The jsonb columns (`galleries`, `blocks`) are deliberately typed `list[dict[str, object]]`
# — opaque documents validated at the API EDGE (schemas/galleries, schemas/blocks), not
# here. So a reader must NARROW every hop rather than assume the shape; `mypy --strict`
# enforces exactly that, and it is the right posture for a security-relevant read: a
# hand-edited or legacy row that does not match the schema must be skipped, never crash a
# page render and never surface an unvalidated value as a cover.
def _as_node(value: object) -> dict[str, object] | None:
    """A jsonb node as a mapping, or None when it is not one."""
    return value if isinstance(value, dict) else None


def _as_nodes(value: object) -> list[object]:
    """A jsonb node as a list, or [] when it is not one."""
    return value if isinstance(value, list) else []


def _as_str(value: object) -> str | None:
    """A jsonb node as a string, or None when it is not one."""
    return value if isinstance(value, str) else None


def _first_gallery_item_media_id(gallery: dict[str, object]) -> str | None:
    """First item's media_id in one gallery binding, or None."""
    items = _as_nodes(gallery.get("items"))
    first = _as_node(items[0]) if items else None
    return _as_str(first.get("media_id")) if first is not None else None


# `{{gallery.NAME}}` — the same token the public render expands
# (frontend-react content-placed-galleries.ts `galleryTokenNamesInHtml`) and the same name
# shape `schemas.galleries.GalleryBinding.name` admits.
_GALLERY_TOKEN_RE = re.compile(r"\{\{gallery\.([a-z][a-z0-9_-]*)\}\}")


def _gallery_registry(
    page: Page, site_galleries: Sequence[dict[str, object]]
) -> dict[str, dict[str, object]]:
    """Name → binding across the page's legacy copy and the site registry; SITE WINS.

    BACKLOG-0106. BIND-01 moved authoring to `site_settings.galleries` and stopped writing
    `pages.galleries`, which survives only as a pre-migration copy kept for rollback. A name
    in both is the site's current binding, never the stale copy — the Content-tab picker's
    merge (2014a59c), so the editor and the card agree on what `booth` is.
    """
    registry: dict[str, dict[str, object]] = {}
    for gallery in [*(page.galleries or []), *site_galleries]:
        name = _as_str(gallery.get("name"))
        if name:
            registry[name] = gallery
    return registry


def authored_cover(page: Page) -> tuple[str | None, float | None, float | None]:
    """The cover the author CHOSE — thumbnail, else hero — or (None, None, None). BACKLOG-0254.

    The first two rungs of `resolve_card_image`, and nothing it borrows from content. A post's
    own lead image reads this, not the card: the card may borrow a picture from the post's
    body (it is shown elsewhere, where that picture is not), the post page may not borrow from
    itself, or a single-image post renders its one photograph twice.
    """
    if _valid_card_id(page.thumbnail_media_id):
        return page.thumbnail_media_id, page.thumbnail_focal_x, page.thumbnail_focal_y
    if _valid_card_id(page.hero_media_id):
        return page.hero_media_id, page.hero_focal_x, page.hero_focal_y
    return None, None, None


def resolve_card_image(
    page: Page,
    site_galleries: Sequence[dict[str, object]] = (),
) -> tuple[str | None, float | None, float | None]:
    """A page's EFFECTIVE card cover (media_id, focal_x, focal_y) — ALBUM-02.

    The pillar card grid (album index) shows one cover per child. An author may set
    an explicit thumbnail; if not, we fall back so a child still gets a sensible cover
    instead of a blank card. First hit wins:

      1. authored thumbnail  (carries its own focal point)
      2. hero image          (carries the hero focal point)
      3. first non-empty gallery THIS PAGE RENDERS — a `{{gallery.NAME}}` token in its HTML,
         in body order, then the legacy per-page bindings — resolved against the site
         registry (BACKLOG-0106). A site gallery the page does not render is never its
         cover: the registry is site-wide, and "first site gallery" would give every
         image-less page the same unrelated picture.
      4. first image-bearing block — an inline `image` (media_id), a gallery-ref
         `image` (dereferenced through the same registry), or a `section`'s figure
      5. nothing → (None, None, None): the caller renders a title-only card

    Blockquote image backgrounds (`background_media_id`) are deliberately EXCLUDED — a
    scrimmed decorative background is a poor cover and sits low in the visual hierarchy.
    Only the thumbnail and hero carry a focal point; gallery/block covers auto-centre
    (focal None). Every candidate is UUID-guarded (`_valid_card_id`), so card_media_id is
    uniformly UUID-shaped-or-null (Orly M-1) — a non-UUID media_id authored into a gallery
    item or block is skipped, never surfaced. Pure + in-memory — `page` is already fully
    loaded (galleries/blocks are eager jsonb columns) and the caller fetches
    `site_galleries` once per request (`load_site_galleries`), so this adds no N+1.
    """
    authored = authored_cover(page)
    if authored[0] is not None:
        return authored
    registry = _gallery_registry(page, site_galleries)
    rendered = [
        registry[name]
        for name in dict.fromkeys(_GALLERY_TOKEN_RE.findall(page.html or ""))
        if name in registry
    ]
    legacy = [registry.get(_as_str(g.get("name")) or "", g) for g in page.galleries or []]
    for gallery in [*rendered, *legacy]:
        gallery_mid = _first_gallery_item_media_id(gallery)
        if _valid_card_id(gallery_mid):
            return gallery_mid, None, None
    for block in page.blocks or []:
        btype = block.get("type")
        if btype == "image":
            mid = _as_str(block.get("media_id"))
            if _valid_card_id(mid):
                return mid, None, None
            gname = _as_str(block.get("gallery_name"))
            if gname:
                named = registry.get(gname)
                gmid = _first_gallery_item_media_id(named) if named is not None else None
                if _valid_card_id(gmid):
                    return gmid, None, None
        elif btype == "section":
            fig = _as_node(block.get("image"))
            if fig is not None:
                fig_mid = _as_str(fig.get("media_id"))
                if _valid_card_id(fig_mid):
                    return fig_mid, None, None
    return None, None, None


async def load_site_galleries(session: AsyncSession) -> list[dict[str, object]]:
    """The site gallery registry (BIND-01), read ONCE per request and handed to every
    `resolve_card_image` call that request makes (BACKLOG-0106) — never once per card."""
    galleries = (
        await session.execute(select(SiteSettings.galleries).where(SiteSettings.id == 1))
    ).scalar_one_or_none()
    return list(galleries or [])
