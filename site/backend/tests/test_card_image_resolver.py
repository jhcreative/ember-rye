"""ALBUM-02 — unit tests for `resolve_card_image` (the card-cover fallback chain).

Pure in-memory resolver: given a Page, return the effective card cover
(media_id, focal_x, focal_y) by falling back thumbnail → hero → first gallery
image → first image block → None. No DB, no session — construct transient Page
objects and assert. (Jen owns the test strategy; these lock the fallback rungs.)
"""

from __future__ import annotations

from models.pages import Page
from routers.pages import resolve_card_image

UUID_A = "aaaaaaaa-1400-4574-91ba-38fcae0b1d5e"
UUID_B = "bbbbbbbb-1400-4574-91ba-38fcae0b1d5e"
UUID_C = "cccccccc-1400-4574-91ba-38fcae0b1d5e"
UUID_D = "dddddddd-1400-4574-91ba-38fcae0b1d5e"


def _page(**attrs) -> Page:
    p = Page(slug="x", title="X")
    for k, v in attrs.items():
        setattr(p, k, v)
    return p


def test_thumbnail_wins_and_carries_its_focal() -> None:
    p = _page(
        thumbnail_media_id=UUID_A,
        thumbnail_focal_x=0.3,
        thumbnail_focal_y=0.7,
        # everything below should be ignored — thumbnail is first
        hero_media_id=UUID_B,
        hero_focal_x=0.1,
        hero_focal_y=0.1,
        galleries=[{"name": "g", "items": [{"media_id": UUID_C}]}],
    )
    assert resolve_card_image(p) == (UUID_A, 0.3, 0.7)


def test_hero_when_no_thumbnail_carries_hero_focal() -> None:
    p = _page(
        hero_media_id=UUID_B,
        hero_focal_x=0.4,
        hero_focal_y=0.6,
        galleries=[{"name": "g", "items": [{"media_id": UUID_C}]}],
    )
    assert resolve_card_image(p) == (UUID_B, 0.4, 0.6)


def test_first_nonempty_gallery_item_no_focal() -> None:
    # galleries[0] is empty → skip to galleries[1]; gallery covers auto-centre.
    p = _page(
        galleries=[
            {"name": "empty", "items": []},
            {"name": "g", "items": [{"media_id": UUID_C}, {"media_id": UUID_D}]},
        ],
    )
    assert resolve_card_image(p) == (UUID_C, None, None)


def test_inline_image_block_media_id() -> None:
    p = _page(blocks=[{"type": "section"}, {"type": "image", "media_id": UUID_C}])
    assert resolve_card_image(p) == (UUID_C, None, None)


def test_image_block_gallery_ref_dereferenced() -> None:
    # An image block that references a gallery by name → its gallery's first item.
    p = _page(
        galleries=[{"name": "booth", "items": [{"media_id": UUID_D}]}],
        blocks=[{"type": "image", "gallery_name": "booth"}],
    )
    assert resolve_card_image(p) == (UUID_D, None, None)


def test_section_figure_media_id() -> None:
    p = _page(
        blocks=[{"type": "section", "image": {"type": "figure", "media_id": UUID_C}}]
    )
    assert resolve_card_image(p) == (UUID_C, None, None)


def test_blocks_before_galleries_is_not_the_order() -> None:
    # Gallery outranks blocks in the chain — a page with both resolves to the gallery.
    p = _page(
        galleries=[{"name": "g", "items": [{"media_id": UUID_C}]}],
        blocks=[{"type": "image", "media_id": UUID_D}],
    )
    assert resolve_card_image(p) == (UUID_C, None, None)


def test_nothing_resolves_to_none_triple() -> None:
    # No thumbnail, no hero, empty gallery, non-image blocks → title-only card.
    p = _page(
        galleries=[{"name": "empty", "items": []}],
        blocks=[{"type": "section"}, {"type": "video", "youtube_id": "abcdefghijk"}],
    )
    assert resolve_card_image(p) == (None, None, None)


def test_defaults_all_none_is_safe() -> None:
    # A bare page (galleries/blocks unset → None) must not raise.
    assert resolve_card_image(_page()) == (None, None, None)


# -- Orly M-1: card_media_id must be uniformly UUID-shaped-or-null -------------
# gallery/block media_ids are NOT UUID-constrained at the write edge, so a non-UUID
# authored there must be SKIPPED, never surfaced into card_media_id (else a CSS
# url() break-out reaches the ALBUM-03 grid). Pairs with test_media_id_css_breakout.
BREAKOUT = '1");background:url(//attacker.test/b'


def test_non_uuid_gallery_media_id_is_skipped() -> None:
    p = _page(galleries=[{"name": "g", "items": [{"media_id": BREAKOUT}]}])
    assert resolve_card_image(p) == (None, None, None)


def test_non_uuid_block_media_id_is_skipped() -> None:
    p = _page(blocks=[{"type": "image", "media_id": BREAKOUT}])
    assert resolve_card_image(p) == (None, None, None)


def test_guard_skips_forward_to_a_valid_source() -> None:
    # A non-UUID first gallery is skipped; a later valid item wins (not a hard stop).
    p = _page(
        galleries=[
            {"name": "bad", "items": [{"media_id": BREAKOUT}]},
            {"name": "good", "items": [{"media_id": UUID_C}]},
        ]
    )
    assert resolve_card_image(p) == (UUID_C, None, None)


# -- BACKLOG-0106: the gallery tier reads the SITE registry --------------------------------
# BIND-01 (2026-08-17) moved gallery authoring to `site_settings.galleries`; nothing writes
# `pages.galleries` any more. A page reaches a site gallery two ways — a `{{gallery.NAME}}`
# token in its HTML, or an Image block's `gallery_name` — and both must resolve against the
# site registry (site ∪ page, site wins a name collision — the Content-tab picker's merge).
# Every one of these returned (None, None, None) before the fix: that is the red.

SITE_BOOTH: list[dict[str, object]] = [{"name": "booth", "items": [{"media_id": UUID_D}]}]


def test_site_gallery_referenced_by_image_block_resolves() -> None:
    p = _page(galleries=[], blocks=[{"type": "image", "gallery_name": "booth"}])
    assert resolve_card_image(p, SITE_BOOTH) == (UUID_D, None, None)


def test_site_gallery_referenced_by_html_token_resolves() -> None:
    p = _page(galleries=[], html="<p>Our booth</p>{{gallery.booth}}")
    assert resolve_card_image(p, SITE_BOOTH) == (UUID_D, None, None)


def test_site_wins_a_name_collision_with_the_stale_page_copy() -> None:
    # The page column holds a pre-BIND-01 copy of `booth`; the site registry is the live one.
    p = _page(
        galleries=[{"name": "booth", "items": [{"media_id": UUID_C}]}],
        blocks=[{"type": "image", "gallery_name": "booth"}],
    )
    assert resolve_card_image(p, SITE_BOOTH) == (UUID_D, None, None)


def test_unreferenced_site_gallery_is_never_a_cover() -> None:
    # The registry is SITE-wide: a gallery this page does not render must not become its
    # cover, or every image-less page would show the same unrelated picture.
    p = _page(galleries=[], blocks=[{"type": "section"}], html="<p>No gallery here</p>")
    assert resolve_card_image(p, SITE_BOOTH) == (None, None, None)


def test_html_token_gallery_outranks_blocks_like_the_page_gallery_did() -> None:
    p = _page(html="{{gallery.booth}}", blocks=[{"type": "image", "media_id": UUID_C}])
    assert resolve_card_image(p, SITE_BOOTH) == (UUID_D, None, None)


def test_non_uuid_site_gallery_item_is_skipped() -> None:
    p = _page(html="{{gallery.bad}}")
    site: list[dict[str, object]] = [{"name": "bad", "items": [{"media_id": BREAKOUT}]}]
    assert resolve_card_image(p, site) == (None, None, None)
