"""Schema-level tests for gallery bindings (GALLERY-01 / ADR-0021).

Pure-Pydantic validation — no DB, no client (PQ-7 clean-state by construction).
These are the executable evidence for the contract + the security-relevant edge
validators Orly signs off on (BP-6): alt≠caption (AC-2), safe href, keyword
honesty (AC-9), the per-page/per-gallery caps, and the layout enum default.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from schemas.galleries import (
    MAX_ITEMS_PER_GALLERY,
    GalleryBinding,
    GalleryItem,
)


def _item(**over: object) -> dict[str, object]:
    base: dict[str, object] = {"media_id": "abc-123", "alt": "a person speaking at a booth"}
    base.update(over)
    return base


# --- GalleryItem: the content model + AC-2 + safe href ----------------------


def test_minimal_item_is_valid() -> None:
    it = GalleryItem.model_validate(_item())
    assert it.caption is None and it.keywords is None and it.href is None


def test_alt_must_differ_from_caption_AC2() -> None:
    # Byte-identical alt/caption is a redundant signal — rejected at the edge.
    with pytest.raises(ValidationError):
        GalleryItem.model_validate(_item(alt="At the booth", caption="At the booth"))


def test_alt_equal_caption_after_trim_rejected() -> None:
    with pytest.raises(ValidationError):
        GalleryItem.model_validate(_item(alt="At the booth", caption="  At the booth  "))


def test_distinct_alt_and_caption_ok() -> None:
    it = GalleryItem.model_validate(
        _item(alt="Heather speaking on a panel", caption="On the sourcing panel")
    )
    assert it.caption == "On the sourcing panel"


def test_empty_caption_is_valid_plain_image() -> None:
    # Empty caption = a plain accessible image (PRD §7) — not a conflict with alt.
    it = GalleryItem.model_validate(_item(caption=""))
    assert it.caption == ""


@pytest.mark.parametrize(
    "bad",
    ["javascript:alert(1)", "data:text/html,x", "http://example.com", "//evil.example"],
)
def test_unsafe_href_rejected(bad: str) -> None:
    with pytest.raises(ValidationError):
        GalleryItem.model_validate(_item(href=bad))


@pytest.mark.parametrize("ok", ["https://example.com/p", "/products/x", "#section"])
def test_safe_href_accepted(ok: str) -> None:
    assert GalleryItem.model_validate(_item(href=ok)).href == ok


def test_keywords_blanks_dropped_and_empty_becomes_none_AC9() -> None:
    it = GalleryItem.model_validate(_item(keywords=["expo", "  ", "", "Sarasota"]))
    assert it.keywords == ["expo", "Sarasota"]
    assert GalleryItem.model_validate(_item(keywords=["   "])).keywords is None


def test_item_rejects_unknown_field() -> None:
    with pytest.raises(ValidationError):
        GalleryItem.model_validate(_item(bogus=1))


# --- GalleryBinding: name shape, layout enum, caps --------------------------


def test_binding_defaults_layout_slide() -> None:
    b = GalleryBinding.model_validate({"name": "event-recap"})
    assert b.layout == "slide" and b.items == [] and b.title is None
    assert b.lightbox is True  # zoom on by default; an independent per-gallery toggle


def test_binding_lightbox_can_be_disabled() -> None:
    assert GalleryBinding.model_validate({"name": "g", "lightbox": False}).lightbox is False


def test_binding_layout_grid_ok() -> None:
    assert GalleryBinding.model_validate({"name": "g", "layout": "grid"}).layout == "grid"


def test_binding_layout_logos_ok() -> None:
    assert GalleryBinding.model_validate({"name": "g", "layout": "logos"}).layout == "logos"


def test_binding_layout_invalid_rejected() -> None:
    with pytest.raises(ValidationError):
        GalleryBinding.model_validate({"name": "g", "layout": "carousel"})


@pytest.mark.parametrize("bad_name", ["Bad Name", "has space", "UPPER", "-leading", ""])
def test_binding_name_must_be_slug(bad_name: str) -> None:
    with pytest.raises(ValidationError):
        GalleryBinding.model_validate({"name": bad_name})


def test_binding_items_cap_enforced() -> None:
    too_many = [_item() for _ in range(MAX_ITEMS_PER_GALLERY + 1)]
    with pytest.raises(ValidationError):
        GalleryBinding.model_validate({"name": "g", "items": too_many})
