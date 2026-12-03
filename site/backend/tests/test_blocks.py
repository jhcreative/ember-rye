"""Schema-level tests for the Blocks content model (BLOCKS-01 / ADR-0023 / ADR-0024).

Pure-Pydantic validation — no DB, no client (PQ-7 clean-state by construction).
These are the executable evidence for the discriminated-union contract (AC-1), the
shared public-href edge rule (AC-2), the field bounds + block cap (AC-10), the
heading-vs-paragraph run vocabulary (BLOCKS-08 AC-5), and the publish-gate
Section-contract helper (AC-8, the pure predicate; the router integration of it is
in test_blocks_router.py).

C-pivot note (ADR-0024 + 2026-06-25 amendment): a Section is NO LONGER a flat
`{type:'section', nodes:[…]}`. It is a BOUNDED composition — a required `headline`
(h2, born-occupied, may be empty at save), an ordered `content` list of interspersed
`h3`/`p` nodes (0..N), and an optional `image` (FigureNode). Headings use `PlainInline`
(text only — no marks, no href, BLOCKS-08); paragraphs use `Inline` (text + marks + href).

AC map:
  - AC-1  : discriminated-union rejection of unknown page-block type / content-node
            type / inline mark / extra field — 422 before the DB, never a silent accept;
            plus the STRUCTURAL guarantees of the C-pivot (h2-locked headline slot,
            content closed to {h3, p} so an h2/h4+ in the body is unrepresentable).
  - AC-2  : the href edge rule, one core.href helper, shared with galleries — accept
            https/relative/fragment, reject javascript:/data:/http:/protocol-relative;
            applies to inline href AND MediaBlock.embed_url.
  - AC-5  : heading runs are text-only (PlainInline) — a mark or href on an h2/h3 run
            422s as an unknown field; only a paragraph run carries marks + href.
  - AC-10 : bounds — text min_length 1, alt required+bounded, media_id/href ceilings,
            marks subset {strong, em} + de-dupe, float_width enum, the per-page block cap.
  - AC-8  : the publish-gate predicate (first_incomplete_section_index).

BLOCKS-12 (ADR-0035): MediaBlock is feed-only again (the generic `embed_url` iframe path
is retired); a single YouTube video is the dedicated VideoBlock (11-char id + a
click-to-load facade), its id shape re-validated at the edge and parsed by core.youtube.
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from core.youtube import parse_youtube_id
from schemas.blocks import (
    DEFAULT_FLOAT_WIDTH,
    MAX_BLOCKS_PER_PAGE,
    MAX_QUOTE_LEN,
    BlockquoteBlock,
    CallToAction,
    CodeBlock,
    FigureNode,
    Headline,
    ImageBlock,
    Inline,
    ListItem,
    ListNode,
    MediaBlock,
    PageBlock,
    Paragraph,
    SectionBlock,
    SectionContentNode,
    Subheading,
    VideoBlock,
    first_incomplete_section_index,
)

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)
_node: TypeAdapter[SectionContentNode] = TypeAdapter(SectionContentNode)


# --- Inline: text bound, marks vocabulary + de-dupe, href edge (AC-1/AC-2/AC-10) ---


def test_inline_minimal_valid() -> None:
    inl = Inline.model_validate({"text": "hello"})
    assert inl.marks == [] and inl.href is None


def test_inline_text_min_length_1() -> None:
    with pytest.raises(ValidationError):
        Inline.model_validate({"text": ""})


def test_inline_strong_mark_accepted() -> None:
    assert Inline.model_validate({"text": "x", "marks": ["strong"]}).marks == ["strong"]


def test_inline_em_mark_accepted() -> None:
    # Italic joined the vocabulary 2026-08-01 (John). It is a MARK, like strong — so the
    # wire shape did not change, only the Literal's set.
    assert Inline.model_validate({"text": "x", "marks": ["em"]}).marks == ["em"]


def test_inline_both_marks_accepted() -> None:
    # The marks field is a LIST precisely so a run can carry more than one.
    assert Inline.model_validate({"text": "x", "marks": ["strong", "em"]}).marks == [
        "strong",
        "em",
    ]


@pytest.mark.parametrize("mark", ["underline", "u", "color", "italic", "EM", "highlight"])
def test_inline_unknown_mark_rejected_AC1(mark: str) -> None:
    # The vocabulary is still CLOSED — anything outside {strong, em} 422s at the edge, and
    # that includes near-misses: "italic" (the CSS word, not our mark name) and a
    # differently-cased "EM". The Literal bounds it; there is no normalisation step that
    # could quietly accept a variant.
    with pytest.raises(ValidationError):
        Inline.model_validate({"text": "x", "marks": [mark]})


def test_inline_marks_deduped_silently_AC10() -> None:
    assert Inline.model_validate({"text": "x", "marks": ["strong", "strong"]}).marks == ["strong"]


def test_inline_rejects_unknown_field_AC1() -> None:
    with pytest.raises(ValidationError):
        Inline.model_validate({"text": "x", "bogus": 1})


@pytest.mark.parametrize(
    "bad", ["javascript:alert(1)", "data:text/html,x", "http://example.com", "//evil.example"]
)
def test_inline_unsafe_href_rejected_AC2(bad: str) -> None:
    with pytest.raises(ValidationError):
        Inline.model_validate({"text": "x", "href": bad})


@pytest.mark.parametrize("ok", ["https://example.com/p", "/services/x", "#section"])
def test_inline_safe_href_accepted_AC2(ok: str) -> None:
    assert Inline.model_validate({"text": "x", "href": ok}).href == ok


# --- Heading runs are TEXT-ONLY; paragraph runs are rich (BLOCKS-08 AC-5) --------
#
# The whole of "inline formatting is allowed only in <p>" is carried by the run KIND:
# heading nodes (Headline/Subheading) use `PlainInline` (no `marks`, no `href`,
# extra="forbid"), so a mark or href on a heading run 422s as an unknown field BEFORE
# the DB — airtight by construction, not a runtime check (ADR-0024). A paragraph run
# is the SOLE node that opts into marks + href.


def test_headline_empty_inlines_is_legal_empty_node() -> None:
    # ADR-0024 C-1: the headline is born-occupied but may be empty at save/draft.
    assert Headline.model_validate({"type": "h2", "inlines": []}).inlines == []


def test_headline_plain_text_run_accepted() -> None:
    h = Headline.model_validate({"type": "h2", "inlines": [{"text": "Our studio"}]})
    assert h.inlines[0].text == "Our studio"


def test_headline_run_rejects_marks_AC5() -> None:
    # A bold run on a heading is unrepresentable — PlainInline has no `marks` field.
    with pytest.raises(ValidationError):
        Headline.model_validate({"type": "h2", "inlines": [{"text": "x", "marks": ["strong"]}]})


def test_headline_run_rejects_href_AC5() -> None:
    # A heading is a navigational label, never a citation link — no `href` field.
    with pytest.raises(ValidationError):
        Headline.model_validate({"type": "h2", "inlines": [{"text": "x", "href": "/services"}]})


def test_subheading_run_rejects_marks_AC5() -> None:
    with pytest.raises(ValidationError):
        Subheading.model_validate({"type": "h3", "inlines": [{"text": "x", "marks": ["strong"]}]})


def test_paragraph_empty_inlines_is_legal_empty_node() -> None:
    # An empty paragraph dissolves in the editor (C-5 rule 5) but is a legal empty node.
    assert Paragraph.model_validate({"type": "p", "inlines": []}).inlines == []


def test_paragraph_run_carries_marks_and_href_AC5() -> None:
    # The paragraph is the ONE node whose runs carry the rich vocabulary.
    p = Paragraph.model_validate(
        {"type": "p", "inlines": [{"text": "web design", "marks": ["strong"], "href": "/services"}]}
    )
    inl = p.inlines[0]
    assert isinstance(inl, Inline)  # narrows off CiteInline (no marks/href by design)
    assert inl.marks == ["strong"] and inl.href == "/services"


# --- Section content node union closed to {h3, p} (AC-1, the C-pivot structure) ---


def test_content_node_paragraph_accepted_AC1() -> None:
    assert isinstance(_node.validate_python({"type": "p", "inlines": []}), Paragraph)


def test_content_node_subheading_accepted_AC1() -> None:
    assert isinstance(_node.validate_python({"type": "h3", "inlines": []}), Subheading)


def test_content_node_unknown_type_rejected_AC1() -> None:
    # `blockquote` is a PAGE block (BLOCKS-11), NOT a Section content node — a blockquote
    # in the {h3, p, cta} content list still 422s (AC-6). The block-level side is
    # test_blockquote_minimal_valid_BLOCKS11; the not-a-content-node side is here.
    with pytest.raises(ValidationError):
        _node.validate_python({"type": "blockquote", "inlines": []})


def test_content_node_h2_in_body_rejected_AC1() -> None:
    # The body vocabulary is closed to {h3, p}: an h2 (or h1/h4+) in the content list is
    # unrepresentable — this is what keeps the heading hierarchy skip-proof STRUCTURALLY.
    with pytest.raises(ValidationError):
        _node.validate_python({"type": "h2", "inlines": []})


# --- FigureNode (AC-1/AC-10) -----------------------------------------------------


def _fig(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "type": "figure",
        "media_id": "m1",
        "alt": "a florist at the bench",
        "placement": "float-left",
    }
    base.update(over)
    return base


def test_figure_requires_alt_AC10() -> None:
    bad = _fig()
    del bad["alt"]
    with pytest.raises(ValidationError):
        FigureNode.model_validate(bad)


def test_figure_alt_min_length_1_AC10() -> None:
    with pytest.raises(ValidationError):
        FigureNode.model_validate(_fig(alt=""))


def test_figure_placement_full_dropped_AC1() -> None:
    # ADR-0023 ⟐: a Section figure is float-only; 'full' is NOT in the vocabulary.
    with pytest.raises(ValidationError):
        FigureNode.model_validate(_fig(placement="full"))


def test_figure_float_width_defaults_400_AC10() -> None:
    assert FigureNode.model_validate(_fig()).float_width == DEFAULT_FLOAT_WIDTH == 400


def test_figure_float_width_600_accepted() -> None:
    assert FigureNode.model_validate(_fig(float_width=600)).float_width == 600


def test_figure_float_width_300_accepted() -> None:
    assert FigureNode.model_validate(_fig(float_width=300)).float_width == 300


def test_figure_float_width_out_of_enum_rejected_AC10() -> None:
    with pytest.raises(ValidationError):
        FigureNode.model_validate(_fig(float_width=900))


def test_figure_media_id_max_64_AC10() -> None:
    with pytest.raises(ValidationError):
        FigureNode.model_validate(_fig(media_id="x" * 65))


# --- SectionBlock: the bounded named-slot composition (AC-1, the C-pivot) ---------


def test_section_block_empty_valid_at_schema_OQ3() -> None:
    # The just-created empty Section is valid at the SCHEMA level (OQ-3: the publish
    # gate, not the schema, enforces non-empty headline + p — see test_blocks_router).
    # Born-occupied: an omitted headline materialises as an empty h2 (ADR-0024 C-1).
    block = _block.validate_python({"type": "section"})
    assert isinstance(block, SectionBlock)
    assert block.content == [] and block.image is None
    assert block.headline.type == "h2" and block.headline.inlines == []


def test_section_block_full_shape_roundtrips() -> None:
    block = _block.validate_python(
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "Our work"}]},
            "content": [
                {"type": "h3", "inlines": [{"text": "Studios"}]},
                {"type": "p", "inlines": [{"text": "We build sites."}]},
            ],
            "image": None,
        }
    )
    assert isinstance(block, SectionBlock)
    assert block.headline.inlines[0].text == "Our work"
    assert isinstance(block.content[0], Subheading) and isinstance(block.content[1], Paragraph)


def test_section_headline_slot_is_h2_locked_AC1() -> None:
    # The headline slot's type is locked to h2 — an h3 in the headline 422s at the edge.
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "section", "headline": {"type": "h3", "inlines": []}})


def test_section_content_rejects_h2_AC1() -> None:
    # A second h2 cannot live in the body (content is closed to {h3, p}): structurally
    # there is no "two headlines" or "h2 in the middle" state (ADR-0024).
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "section", "content": [{"type": "h2", "inlines": []}]})


def test_section_content_unknown_node_type_rejected_AC1() -> None:
    # AC-6 (BLOCKS-11): adding a top-level BlockquoteBlock does NOT admit `blockquote` into
    # a Section's content list — the {h3, p, cta} vocabulary is unchanged, so a nested
    # blockquote still 422s.
    with pytest.raises(ValidationError):
        _block.validate_python(
            {"type": "section", "content": [{"type": "blockquote", "inlines": []}]}
        )


def test_section_rejects_unknown_field_AC1() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "section", "bogus": 1})


# ── CTA content node (ADR-0030 §CTA) ──────────────────────────────────────────


def test_section_content_accepts_cta() -> None:
    b = _block.validate_python(
        {"type": "section", "content": [{"type": "cta", "label": "Book now", "href": "/contact"}]}
    )
    assert isinstance(b, SectionBlock)
    node = b.content[0]
    assert node.type == "cta" and node.label == "Book now" and node.href == "/contact"


@pytest.mark.parametrize(
    "bad", ["javascript:alert(1)", "data:text/html,x", "//evil.example", "http://x"]
)
def test_cta_unsafe_href_rejected(bad: str) -> None:
    # A CTA href goes through the SAME allow-list as an inline link (core.href) — 422 at the edge.
    with pytest.raises(ValidationError):
        _block.validate_python(
            {"type": "section", "content": [{"type": "cta", "label": "x", "href": bad}]}
        )


@pytest.mark.parametrize("ok", ["https://example.com", "/contact", "#form"])
def test_cta_safe_href_accepted(ok: str) -> None:
    b = _block.validate_python(
        {"type": "section", "content": [{"type": "cta", "label": "Go", "href": ok}]}
    )
    assert isinstance(b, SectionBlock)
    cta = b.content[0]
    assert isinstance(cta, CallToAction)
    assert cta.href == ok


def test_cta_rejects_unknown_field() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(
            {"type": "section", "content": [{"type": "cta", "label": "x", "target": "_blank"}]}
        )


def test_cta_label_over_max_rejected() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "section", "content": [{"type": "cta", "label": "x" * 81}]})


def test_publish_gate_complete_cta_is_body() -> None:
    # A CTA/hero section is publishable on the CTA ALONE — no headline, no prose required
    # (John, 2026-07-04). A complete CTA (label + destination) stands on its own.
    blocks: list[PageBlock] = [
        _section(
            headline=[],
            content=[{"type": "cta", "label": "Contact us", "href": "/contact"}],
        )
    ]
    assert first_incomplete_section_index(blocks) is None


def test_publish_gate_incomplete_cta_not_body() -> None:
    # A CTA missing its destination is not complete body — the section is flagged.
    blocks: list[PageBlock] = [
        _section(headline=[{"text": "Ready?"}], content=[{"type": "cta", "label": "Contact us"}])
    ]
    assert first_incomplete_section_index(blocks) == 0


def test_section_image_slot_accepts_figure() -> None:
    block = _block.validate_python({"type": "section", "image": _fig(placement="float-right")})
    assert isinstance(block, SectionBlock)
    assert block.image is not None and block.image.placement == "float-right"


def test_section_keep_narrow_defaults_false() -> None:
    # The isinstance narrow is not ceremony and it is not here to quiet mypy: `_block` is a
    # TypeAdapter over the PageBlock UNION, and `keep_narrow` exists on SectionBlock alone.
    # Asserting the discriminator resolved before reading a Section-only field is part of what
    # this test means, and it is what the two tests either side of it already do. Without it
    # the line produced ELEVEN mypy errors — one per union member that has no such attribute —
    # which is how Tier 1's type step came to be permanently red (BACKLOG-0135).
    block = _block.validate_python({"type": "section"})
    assert isinstance(block, SectionBlock)
    assert block.keep_narrow is False


def test_section_keep_narrow_round_trips_true() -> None:
    block = _block.validate_python(
        {"type": "section", "image": _fig(placement="float-left"), "keep_narrow": True}
    )
    assert isinstance(block, SectionBlock)
    assert block.keep_narrow is True


# --- BACKLOG-0416: an author-set, stable Section anchor -----------------------------


def test_section_anchor_is_absent_from_the_stored_bytes_when_unset() -> None:
    # T-1: a Section with no anchor dumps exactly what v1.0.91 stored, so a rollback box reads it.
    block = _block.validate_python({"type": "section"})
    assert isinstance(block, SectionBlock)
    assert block.anchor is None
    assert "anchor" not in block.model_dump()


def test_section_anchor_round_trips() -> None:
    block = _block.validate_python({"type": "section", "anchor": "rockstar"})
    assert isinstance(block, SectionBlock)
    assert block.anchor == "rockstar"
    assert block.model_dump()["anchor"] == "rockstar"


@pytest.mark.parametrize(
    "bad",
    ["", "Rockstar", "1st", "-pov", "two words", "pov#", "a" * 61, "tlr-main", "tlr-x"],
)
def test_section_anchor_rejects_a_malformed_or_reserved_id(bad: str) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "section", "anchor": bad})


def test_section_anchor_accepts_the_longest_allowed() -> None:
    block = _block.validate_python({"type": "section", "anchor": "a" + "-1" * 29 + "b"})
    assert isinstance(block, SectionBlock)
    assert block.anchor is not None and len(block.anchor) == 60


def test_unknown_page_block_type_rejected_AC1() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "carousel"})


# --- ImageBlock xor + alt-required + caption/title (AC-1/⟐ gaps) -----------------


def test_image_block_gallery_ref_valid() -> None:
    b = _block.validate_python({"type": "image", "gallery_name": "event-recap"})
    assert isinstance(b, ImageBlock) and b.gallery_name == "event-recap"


def test_image_block_inline_single_requires_alt() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image", "media_id": "m1"})


def test_image_block_inline_single_valid_with_alt() -> None:
    b = _block.validate_python({"type": "image", "media_id": "m1", "alt": "a sunset"})
    assert isinstance(b, ImageBlock) and b.alt == "a sunset"


def test_image_block_both_sources_rejected() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image", "gallery_name": "g", "media_id": "m1", "alt": "a"})


def test_image_block_neither_source_rejected() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image"})


def test_image_block_carries_title_and_caption_gap3() -> None:
    b = _block.validate_python(
        {"type": "image", "media_id": "m", "alt": "a", "title": "Studio", "caption": "SRQ 2025"}
    )
    assert isinstance(b, ImageBlock) and b.title == "Studio" and b.caption == "SRQ 2025"


# --- ImageBlock bounds + extra=forbid (BLOCKS-05 AC-10 — edge tests against the
#     shipped model; no new schema, the bounds already exist in schemas/blocks.py) ----


def test_image_block_inline_whitespace_alt_rejected_AC2() -> None:
    # A whitespace-only alt is "no alt" — the inline single requires a NON-EMPTY alt.
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image", "media_id": "m1", "alt": "   "})


def test_image_block_alt_over_300_rejected_AC10() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image", "media_id": "m1", "alt": "a" * 301})


def test_image_block_alt_300_accepted_AC10() -> None:
    b = _block.validate_python({"type": "image", "media_id": "m1", "alt": "a" * 300})
    assert isinstance(b, ImageBlock) and b.alt is not None and len(b.alt) == 300


def test_image_block_title_over_120_rejected_AC10() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image", "media_id": "m1", "alt": "a", "title": "t" * 121})


def test_image_block_caption_over_500_rejected_AC10() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(
            {"type": "image", "media_id": "m1", "alt": "a", "caption": "c" * 501}
        )


def test_image_block_media_id_over_64_rejected_AC10() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image", "media_id": "m" * 65, "alt": "a"})


def test_image_block_unknown_field_rejected_AC10() -> None:
    # extra="forbid": an unknown field 422s before the DB (never a silent accept).
    with pytest.raises(ValidationError):
        _block.validate_python(
            {"type": "image", "media_id": "m1", "alt": "a", "placement": "float-left"}
        )


# --- MediaBlock is feed-only (embed path retired, ADR-0035 / BLOCKS-12) ----------


def test_media_block_feed_ref_valid() -> None:
    b = _block.validate_python({"type": "media", "feed_name": "news"})
    assert isinstance(b, MediaBlock) and b.feed_name == "news"


def test_media_block_no_feed_rejected() -> None:
    # A media block is a feed placement; without feed_name it has no source (was: the
    # exactly-one-of {feed_name, embed_url} rule; embed_url is retired — ADR-0035).
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "media"})


def test_media_block_embed_url_now_unknown_field_rejected() -> None:
    # The retired inline-embed path: `embed_url` is no longer a MediaBlock field, so
    # extra="forbid" 422s it as unknown (a stored legacy embed can't round-trip — none
    # exist: no editor ever authored it). BLOCKS-12 moves single video to VideoBlock.
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "media", "embed_url": "https://youtube.com/embed/x"})


# --- MediaBlock placement: inline or in a primitive (FEEDS-04) ---------------------


def test_media_block_placement_defaults_to_inline_FEEDS04() -> None:
    # THE REGRESSION THAT MATTERS. Every media block already stored in pages.blocks jsonb
    # predates `placement` and must keep validating untouched — no data migration, the same
    # invariant that kept ADR-0033's legacy bindings cheap. If this ever fails, every
    # existing feed placement on every instance stopped loading.
    b = _block.validate_python({"type": "media", "feed_name": "news"})
    assert isinstance(b, MediaBlock)
    assert b.placement == "inline" and b.panel is None


def test_media_block_panel_placement_valid_FEEDS04() -> None:
    b = _block.validate_python(
        {
            "type": "media",
            "feed_name": "providers",
            "placement": "panel",
            "panel": {
                "title": "Book a call",
                "trigger_label": "Book a call",
                "intro": "15 minutes, by video.",
            },
        }
    )
    assert isinstance(b, MediaBlock)
    assert b.placement == "panel"
    assert b.panel is not None and b.panel.title == "Book a call"


def test_media_block_panel_without_labels_rejected_FEEDS04() -> None:
    # A panel with no labels has no header and no button: it would render a mount point
    # nothing can open. Refused at the edge rather than rendered as a dead surface (PQ-5).
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "media", "feed_name": "providers", "placement": "panel"})


def test_media_block_inline_with_panel_labels_rejected_FEEDS04() -> None:
    # The other direction, and the same class of error: labels with no panel are dead data
    # that read like a panel which has stopped working.
    with pytest.raises(ValidationError):
        _block.validate_python(
            {
                "type": "media",
                "feed_name": "news",
                "placement": "inline",
                "panel": {"title": "x", "trigger_label": "y"},
            }
        )


def test_media_block_unknown_placement_rejected_FEEDS04() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "media", "feed_name": "news", "placement": "drawer"})


def test_media_block_panel_does_not_expose_primitive_width_FEEDS04() -> None:
    # `wide`/`xwide` are real side-panel props and are DELIBERATELY not author-settable
    # (see PanelPlacement's docstring). extra="forbid" is what enforces that decision, so
    # this test is the decision's tripwire: if it ever fails, someone widened the surface
    # and that needed its own case, not a field.
    with pytest.raises(ValidationError):
        _block.validate_python(
            {
                "type": "media",
                "feed_name": "providers",
                "placement": "panel",
                "panel": {"title": "x", "trigger_label": "y", "wide": True},
            }
        )


def test_media_block_panel_labels_bounded_FEEDS04() -> None:
    # Empty is as wrong as absent — a button with no words is not a control.
    with pytest.raises(ValidationError):
        _block.validate_python(
            {
                "type": "media",
                "feed_name": "p",
                "placement": "panel",
                "panel": {"title": "", "trigger_label": "y"},
            }
        )
    with pytest.raises(ValidationError):
        _block.validate_python(
            {
                "type": "media",
                "feed_name": "p",
                "placement": "panel",
                "panel": {"title": "t" * 121, "trigger_label": "y"},
            }
        )


# --- VideoBlock: a single YouTube video, id-only (BLOCKS-12 / ADR-0035) -----------


def test_video_block_valid_id() -> None:
    b = _block.validate_python({"type": "video", "youtube_id": "dQw4w9WgXcQ"})
    assert isinstance(b, VideoBlock) and b.youtube_id == "dQw4w9WgXcQ"
    assert b.title is None and b.caption is None


def test_video_block_title_and_caption() -> None:
    b = _block.validate_python(
        {
            "type": "video",
            "youtube_id": "dQw4w9WgXcQ",
            "title": "Founder intro",
            "caption": "A two-minute welcome.",
        }
    )
    assert isinstance(b, VideoBlock)
    assert b.title == "Founder intro" and b.caption == "A two-minute welcome."


def test_video_block_stores_id_not_url_AC3() -> None:
    # The persisted value is the id shape — a full URL is NOT a valid youtube_id and 422s
    # (the editor parses the URL to an id before it ever reaches the edge).
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "video", "youtube_id": "https://youtu.be/dQw4w9WgXcQ"})


@pytest.mark.parametrize(
    "bad_id",
    [
        "",  # empty
        "short",  # < 11
        "dQw4w9WgXcQextra",  # > 11
        "dQw4w9WgXc!",  # illegal char
        "dQw4 9WgXcQ",  # whitespace
    ],
)
def test_video_block_malformed_id_rejected_AC3(bad_id: str) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "video", "youtube_id": bad_id})


def test_video_block_forbids_extra_field() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(
            {"type": "video", "youtube_id": "dQw4w9WgXcQ", "embed_url": "https://x/y"}
        )


# --- VideoBlock cover (BACKLOG-0367): the author supplies the first impression ---------


def test_video_block_cover_round_trips_AC1() -> None:
    mid = "3f7c1b52-0000-4000-8000-000000000001"
    b = _block.validate_python(
        {"type": "video", "youtube_id": "dQw4w9WgXcQ", "cover_media_id": mid}
    )
    assert isinstance(b, VideoBlock) and b.cover_media_id == mid
    assert b.model_dump()["cover_media_id"] == mid


def test_video_block_without_cover_is_valid_AC1() -> None:
    # A v1.0.3-shaped block carries no key at all; it must still import (additive change).
    b = _block.validate_python({"type": "video", "youtube_id": "dQw4w9WgXcQ"})
    assert isinstance(b, VideoBlock) and b.cover_media_id is None


def test_video_block_cover_is_length_bounded_AC1() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(
            {"type": "video", "youtube_id": "dQw4w9WgXcQ", "cover_media_id": "x" * 65}
        )


def test_video_cover_counts_as_a_media_reference_AC2() -> None:
    # The `*_media_id` suffix rule in core/media_referrers.py is what keeps a delete from
    # orphaning the cover; this pins that the new field is spelled to be seen by it.
    from core.media_referrers import _media_ids_in

    blocks = [{"type": "video", "youtube_id": "dQw4w9WgXcQ", "cover_media_id": "ABC-123"}]
    assert _media_ids_in(blocks) == {"abc-123"}


# --- YouTube URL → id parse corpus (AC-1) ----------------------------------------
#
# The 11-char id used across the corpus. Each accepted URL form (with/without scheme,
# www./m., extra query params, trailing junk) must normalize to exactly this id.

_ID = "dQw4w9WgXcQ"


@pytest.mark.parametrize(
    "url",
    [
        _ID,  # bare id passes through
        f"https://www.youtube.com/watch?v={_ID}",
        f"http://youtube.com/watch?v={_ID}",
        f"https://m.youtube.com/watch?v={_ID}",
        f"https://www.youtube.com/watch?v={_ID}&t=42s",  # extra query params
        f"https://www.youtube.com/watch?list=PL123&v={_ID}",  # v not first
        f"https://youtu.be/{_ID}",
        f"youtu.be/{_ID}",  # no scheme
        f"https://youtu.be/{_ID}?t=42",  # short link + query
        f"https://www.youtube.com/embed/{_ID}",
        f"https://www.youtube-nocookie.com/embed/{_ID}?autoplay=1",
        f"https://www.youtube.com/shorts/{_ID}",
        f"https://www.youtube.com/v/{_ID}",
        f"https://www.youtube.com/live/{_ID}",
        f"  https://youtu.be/{_ID}  ",  # surrounding whitespace
    ],
)
def test_parse_youtube_id_accepts(url: str) -> None:
    assert parse_youtube_id(url) == _ID


@pytest.mark.parametrize(
    "url",
    [
        None,
        "",
        "   ",
        "https://vimeo.com/123456789",  # non-YouTube host refused
        "https://example.com/watch?v=dQw4w9WgXcQ",  # right shape, wrong host
        "https://youtube.com/watch?v=short",  # malformed id
        "https://youtube.com/watch",  # no v param
        "https://youtube.com/",  # no id anywhere
        "javascript:alert(1)",  # not a YouTube URL
        "not a url at all",
    ],
)
def test_parse_youtube_id_refuses(url: str | None) -> None:
    assert parse_youtube_id(url) is None


# --- CodeBlock (per-block raw buffers, ADR-0005) ---------------------------------


def test_code_block_defaults_empty_buffers() -> None:
    b = _block.validate_python({"type": "code"})
    assert isinstance(b, CodeBlock) and b.html == "" and b.js == "" and b.scss == ""


# --- BlockquoteBlock: a page-level featured quote (BLOCKS-11) ---------------------
#
# quote required (min_length 1) · optional attribution/source/source_url · source_url on
# the shared href allow-list · extra=forbid · block-level ONLY (not a content node, AC-6).
# Escaping is a RENDER concern (blockquote-render.ts / render tests), not a schema field.


def _quote(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "type": "blockquote",
        "quote": "Most software fails because nobody loved it enough to make it want to exist.",
    }
    base.update(over)
    return base


def test_blockquote_minimal_valid_BLOCKS11() -> None:
    b = _block.validate_python(_quote())
    assert isinstance(b, BlockquoteBlock)
    assert b.quote.startswith("Most software fails")
    assert b.attribution is None and b.source is None and b.source_url is None


def test_blockquote_quote_required_AC2() -> None:
    bad = _quote()
    del bad["quote"]
    with pytest.raises(ValidationError):
        _block.validate_python(bad)


def test_blockquote_quote_min_length_1_AC2() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_quote(quote=""))


def test_blockquote_full_shape_roundtrips() -> None:
    b = _block.validate_python(
        _quote(
            attribution="John Hiemstra",
            source="Founder, JHC",
            source_url="https://johnhiemstra.com",
        )
    )
    assert isinstance(b, BlockquoteBlock)
    assert b.attribution == "John Hiemstra" and b.source == "Founder, JHC"
    assert b.source_url == "https://johnhiemstra.com"


@pytest.mark.parametrize(
    "bad", ["javascript:alert(1)", "data:text/html,x", "//evil.example", "http://x"]
)
def test_blockquote_source_url_unsafe_rejected_AC5(bad: str) -> None:
    # source_url goes through the SAME edge allow-list as an inline link (core.href).
    with pytest.raises(ValidationError):
        _block.validate_python(_quote(source_url=bad))


@pytest.mark.parametrize("ok", ["https://example.com/paper", "/about", "#refs"])
def test_blockquote_source_url_safe_accepted_AC5(ok: str) -> None:
    b = _block.validate_python(_quote(source_url=ok))
    assert isinstance(b, BlockquoteBlock) and b.source_url == ok


def test_blockquote_quote_over_max_rejected() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_quote(quote="x" * (MAX_QUOTE_LEN + 1)))


def test_blockquote_rejects_unknown_field_AC1() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_quote(bogus=1))


def test_blockquote_background_defaults_plain() -> None:
    b = _block.validate_python(_quote())
    assert isinstance(b, BlockquoteBlock)
    assert b.background == "plain" and b.background_media_id is None


def test_blockquote_background_primary_accepted() -> None:
    b = _block.validate_python(_quote(background="primary"))
    assert isinstance(b, BlockquoteBlock) and b.background == "primary"


def test_blockquote_background_image_requires_media() -> None:
    # 'image' background without a media reference is incoherent — 422 at the edge.
    with pytest.raises(ValidationError):
        _block.validate_python(_quote(background="image"))
    b = _block.validate_python(_quote(background="image", background_media_id="m1"))
    assert isinstance(b, BlockquoteBlock) and b.background_media_id == "m1"


def test_blockquote_background_unknown_rejected() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_quote(background="rainbow"))


def test_blockquote_not_a_content_node_AC6() -> None:
    # The block-level complement of test_content_node_unknown_type_rejected_AC1: a
    # blockquote is a PageBlock, never a SectionContentNode.
    with pytest.raises(ValidationError):
        _node.validate_python({"type": "blockquote", "quote": "x"})


# --- The publish-gate predicate (AC-8 pure helper) -------------------------------


def _section(
    *,
    headline: list[dict[str, object]] | None = None,
    content: list[dict[str, object]] | None = None,
) -> SectionBlock:
    """Build a SectionBlock from headline inlines + a content list (the C-pivot shape).

    `headline=None` leaves the slot born-occupied-empty; `content=None` leaves it [].
    """
    payload: dict[str, object] = {"type": "section"}
    if headline is not None:
        payload["headline"] = {"type": "h2", "inlines": headline}
    if content is not None:
        payload["content"] = content
    return SectionBlock.model_validate(payload)


def _p(text: str) -> dict[str, object]:
    return {"type": "p", "inlines": [{"text": text}]}


def test_publish_gate_complete_section_passes() -> None:
    blocks: list[PageBlock] = [
        _section(headline=[{"text": "Heading"}], content=[_p("Some body prose.")])
    ]
    assert first_incomplete_section_index(blocks) is None


def test_publish_gate_headline_is_optional_when_there_is_a_body() -> None:
    # 0.9.50-hotfix.1 (John, 2026-09-08; ADR-0092): a section that CONTINUES prose after a
    # page-level block has a body and no new heading. It says something — it publishes.
    # (Until this hotfix the gate demanded headline text too — AC-12 — and refused 49 of 51
    # real blog posts on the first migration dry-run.)
    blocks: list[PageBlock] = [_section(headline=[], content=[_p("body")])]
    assert first_incomplete_section_index(blocks) is None


def test_publish_gate_missing_body_flagged() -> None:
    blocks: list[PageBlock] = [_section(headline=[{"text": "Heading"}], content=[])]
    assert first_incomplete_section_index(blocks) == 0


def test_publish_gate_subheading_with_text_is_content() -> None:
    # 0.9.50-hotfix.2 (ADR-0092): an h3 with text renders — "highlight title, then a pull
    # quote block" leaves a section holding only the h3, and it says something.
    blocks: list[PageBlock] = [
        _section(
            headline=[{"text": "Heading"}],
            content=[{"type": "h3", "inlines": [{"text": "A subsection"}]}],
        )
    ]
    assert first_incomplete_section_index(blocks) is None


def test_publish_gate_blank_subheading_is_not_content() -> None:
    blocks: list[PageBlock] = [
        _section(
            headline=[{"text": "Heading"}], content=[{"type": "h3", "inlines": [{"text": "   "}]}]
        )
    ]
    assert first_incomplete_section_index(blocks) == 0


def test_publish_gate_whitespace_only_body_is_not_a_body() -> None:
    blocks: list[PageBlock] = [_section(headline=[{"text": "Heading"}], content=[_p("   ")])]
    assert first_incomplete_section_index(blocks) == 0


def test_publish_gate_empty_section_flagged() -> None:
    assert first_incomplete_section_index([_section()]) == 0


def test_publish_gate_names_first_offending_index() -> None:
    good = _section(headline=[{"text": "H"}], content=[_p("b")])
    bad = _section(headline=[{"text": "H"}], content=[])
    assert first_incomplete_section_index([good, bad]) == 1


def test_publish_gate_ignores_non_section_blocks() -> None:
    blocks: list[PageBlock] = [
        _block.validate_python({"type": "image", "gallery_name": "g"}),
        _block.validate_python({"type": "code", "html": "<p>x</p>"}),
    ]
    assert first_incomplete_section_index(blocks) is None


# --- The per-page block cap (AC-10) ----------------------------------------------


def test_block_cap_is_declared_and_finite() -> None:
    # A cap exists by design (mirrors MAX_GALLERIES_PER_PAGE) — exercised on the wire
    # in test_blocks_router via PageUpdate.max_length; this asserts the constant.
    assert isinstance(MAX_BLOCKS_PER_PAGE, int) and 0 < MAX_BLOCKS_PER_PAGE <= 256


# --- The bulleted list (John, 2026-08-01): ul/li, airtight at both altitudes -----
#
# A list is a CONTENT node holding its own items. The two structural claims worth pinning
# are that an item cannot escape its list (no bare `li` in the body) and a list cannot hold
# anything else (no `p` between two `li`) — both are type facts, so they 422 at the edge
# rather than being checked at render.


def test_list_node_minimal_valid() -> None:
    ul = ListNode.model_validate({"type": "ul", "items": [{"inlines": [{"text": "one"}]}]})
    assert ul.items[0].type == "li"
    first = ul.items[0].inlines[0]
    assert isinstance(first, Inline)
    assert first.text == "one"


def test_list_empty_items_is_legal_at_save() -> None:
    # The Section-paragraph posture: incomplete is legal at draft, the publish gate decides.
    assert ListNode.model_validate({"type": "ul", "items": []}).items == []


def test_list_item_carries_the_RICH_run_vocabulary() -> None:
    # A bullet is body prose — bold, italic, a link and a citation all belong in one.
    li = ListItem.model_validate(
        {
            "type": "li",
            "inlines": [
                {"text": "a table", "marks": ["strong", "em"], "href": "/book"},
                {"type": "cite", "cite_id": "smith-2024"},
            ],
        }
    )
    first = li.inlines[0]
    assert isinstance(first, Inline)
    assert first.marks == ["strong", "em"] and first.href == "/book"


def test_list_item_unsafe_href_rejected_AC2() -> None:
    # The bullet reuses the SAME edge allow-list as every other public href — it is the
    # same `Inline` type, so this cannot drift from the paragraph rule.
    with pytest.raises(ValidationError):
        ListItem.model_validate({"type": "li", "inlines": [{"text": "x", "href": "javascript:1"}]})


def test_list_is_a_valid_section_content_node() -> None:
    node = _node.validate_python({"type": "ul", "items": [{"inlines": [{"text": "x"}]}]})
    assert isinstance(node, ListNode)


def test_bare_list_item_is_NOT_a_content_node_AC1() -> None:
    # An `li` lives only inside a `ul` — it is not in the SectionContentNode union, so a
    # bare one in the body 422s. That is what makes the emitted markup valid by
    # construction rather than by a render-time check.
    with pytest.raises(ValidationError):
        _node.validate_python({"type": "li", "inlines": [{"text": "x"}]})


def test_list_rejects_a_non_item_child_AC1() -> None:
    # A `ul` holds `li` and nothing else — a paragraph between two bullets is
    # unrepresentable (extra="forbid" on ListItem rejects the `type: p` discriminator).
    with pytest.raises(ValidationError):
        ListNode.model_validate({"type": "ul", "items": [{"type": "p", "inlines": []}]})


def test_list_rejects_unknown_field_AC1() -> None:
    with pytest.raises(ValidationError):
        ListNode.model_validate({"type": "ul", "items": [], "ordered": True})


def test_list_item_count_is_bounded_AC10() -> None:
    from schemas.blocks import MAX_LIST_ITEMS

    ok = {"type": "ul", "items": [{"inlines": [{"text": "x"}]}] * MAX_LIST_ITEMS}
    assert len(ListNode.model_validate(ok).items) == MAX_LIST_ITEMS
    too_many = {"type": "ul", "items": [{"inlines": [{"text": "x"}]}] * (MAX_LIST_ITEMS + 1)}
    with pytest.raises(ValidationError):
        ListNode.model_validate(too_many)


def test_section_carrying_a_list_round_trips() -> None:
    section = SectionBlock.model_validate(
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "What's included"}]},
            "content": [
                {"type": "p", "inlines": [{"text": "Every table gets:"}]},
                {"type": "ul", "items": [{"inlines": [{"text": "A bread course"}]}]},
            ],
        }
    )
    assert [n.type for n in section.content] == ["p", "ul"]


# --- Publish gate: a list item is body (AC-8) -----------------------------------


def test_publish_gate_accepts_a_section_whose_body_is_a_list() -> None:
    # A section headed "What's included" followed by five bullets says something; requiring
    # a paragraph beside it would gate on SHAPE rather than on content (John, 2026-08-01).
    section = SectionBlock.model_validate(
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "What's included"}]},
            "content": [{"type": "ul", "items": [{"inlines": [{"text": "A bread course"}]}]}],
        }
    )
    assert first_incomplete_section_index([section]) is None


def test_publish_gate_rejects_a_blank_list_like_a_blank_paragraph() -> None:
    section = SectionBlock.model_validate(
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "What's included"}]},
            "content": [{"type": "ul", "items": [{"inlines": [{"text": "   "}]}, {"inlines": []}]}],
        }
    )
    assert first_incomplete_section_index([section]) == 0


def test_publish_gate_accepts_a_list_body_without_a_headline() -> None:
    section = SectionBlock.model_validate(
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": []},
            "content": [{"type": "ul", "items": [{"inlines": [{"text": "A bread course"}]}]}],
        }
    )
    assert first_incomplete_section_index([section]) is None  # headline optional (ADR-0092)


def test_publish_gate_ignores_a_citation_only_bullet() -> None:
    # A bullet carrying ONLY a `[n]` marker is not prose — the same reading the paragraph
    # gate takes, and it matters because a CiteInline has no `text` to strip.
    section = SectionBlock.model_validate(
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "Sources"}]},
            "content": [
                {"type": "ul", "items": [{"inlines": [{"type": "cite", "cite_id": "smith-2024"}]}]}
            ],
        }
    )
    assert first_incomplete_section_index([section]) == 0


def test_video_cover_bound_matches_every_block_media_id() -> None:
    # video_block restates the bound because schemas.blocks imports it; this keeps them one.
    from schemas.blocks import MAX_MEDIA_ID_LEN
    from schemas.video_block import MAX_COVER_MEDIA_ID_LEN

    assert MAX_COVER_MEDIA_ID_LEN == MAX_MEDIA_ID_LEN


def test_blockquote_background_bound_matches_every_block_media_id() -> None:
    # quote_block restates the bound because schemas.blocks imports it (v1.1.0, BACKLOG-0233).
    from schemas.blocks import MAX_MEDIA_ID_LEN
    from schemas.quote_block import MAX_BACKGROUND_MEDIA_ID_LEN

    assert MAX_BACKGROUND_MEDIA_ID_LEN == MAX_MEDIA_ID_LEN


def test_section_figure_bounds_match_the_block_bounds() -> None:
    # section_figure restates them because schemas.blocks imports it (BACKLOG-0372).
    from schemas.blocks import MAX_ALT_LEN, MAX_MEDIA_ID_LEN
    from schemas.section_figure import MAX_FIGURE_ALT_LEN, MAX_FIGURE_MEDIA_ID_LEN

    assert (MAX_FIGURE_MEDIA_ID_LEN, MAX_FIGURE_ALT_LEN) == (MAX_MEDIA_ID_LEN, MAX_ALT_LEN)


def test_a_floated_figure_carries_an_optional_caption_0372() -> None:
    fig = {"type": "figure", "media_id": "m1", "alt": "A plate", "placement": "float-right"}
    assert FigureNode.model_validate(fig).caption is None  # a v1.0.3 figure (no key) is valid
    cap = "Federico Zandomeneghi, Conversation at the Table, 1890."
    assert FigureNode.model_validate({**fig, "caption": cap}).caption == cap
    with pytest.raises(ValidationError):
        FigureNode.model_validate({**fig, "caption": "x" * 501})


def test_the_float_caption_bound_is_the_image_blocks_0372() -> None:
    from schemas.blocks import ImageBlock
    from schemas.section_figure import MAX_FIGURE_CAPTION_LEN

    caption = ImageBlock.model_fields["caption"]
    assert any(getattr(m, "max_length", None) == MAX_FIGURE_CAPTION_LEN for m in caption.metadata)
