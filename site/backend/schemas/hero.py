"""Hero Text composition — the `text_hero` layout's authored copy (HERO-02).

`pages.hero_layout` has admitted three values since migration 0016 — `image_hero |
text_hero | simple_text` — and only `image_hero` was ever built; `text_hero` fell
through to the plain page render. This module is the API edge for the third one.

A Hero Text page opens with AUTHOR-WRITTEN display copy where an Image Hero shows the
page title. Five optional slots, **at least one required to publish**:

    eyebrow · headline · body · cta · code

The page title keeps every other job it has (`<title>`, nav, cards, listings, JSON-LD
`WebPage.name`) — it is simply not the thing the hero features (John, req 2).

WHY ONE jsonb COLUMN, NOT SEVEN SCALARS: this is a bounded composition, which is
exactly the shape `pages.blocks` / `pages.galleries` / `pages.feeds` already take —
an opaque jsonb document revalidated at the API edge on every read/write. One
migration instead of seven columns, and a sixth slot later costs no migration at all.

SECURITY POSTURE — this module deliberately models almost NOTHING itself:

  - `cta` is the SAME `CallToAction` a Section carries (`schemas.blocks`). Its `label`
    renders as escaped DOM text and its `href` goes through the one edge allow-list,
    `core.href.safe_href`. Reused, not re-modelled — so there is no second href rule
    to keep in sync with the first (DRY / PQ-4).
  - `code` is the SAME `CodeBlock`. That makes `hero_text.code` the FOURTH container
    author markup can enter a page write through, after the html/js/scss buffers,
    `blocks[]`, and `feeds[]`. `core/content_privilege.py` is keyed BY LOCATION for
    precisely this reason (SEC-01a: privilege attaches to the content presented, not
    to the container it arrives in — a per-container trust decision is how `feeds[]`
    was missed in the first cut). **A new container here without a matching entry in
    that gate's walk is an `author`-to-`agency` escalation**, not a cosmetic omission:
    `CodeBlock.js` is handed the page's CSP nonce at render.
  - `eyebrow` / `headline` / `body` are plain author TEXT. There is no HTML in them
    and no path by which there could be — the renderer escapes every interpolated
    value, and `body` is split on blank lines into `<p>` elements by the RENDERER, not
    by any markup the author writes (ADR-0023 §7, the no-HTML-in-the-author-model rule).
  - `extra="forbid"` — an unknown field 422s before the DB.

Re-review trigger (inherited from ADR-0023 §7): if a hero renderer ever sets markup
from `eyebrow`/`headline`/`body` via a raw path, this airtightness is void.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from schemas.blocks import CallToAction, CodeBlock

# ── Bounds ───────────────────────────────────────────────────────────────────
#
# Same finite-but-generous DoS posture as every other author-text field in the
# content model (cf. MAX_QUOTE_LEN / MAX_CTA_LABEL_LEN in schemas.blocks): generous
# for real copy, finite by design so no save can fan the stored jsonb or the rendered
# DOM out without limit.

# The kicker above the headline — "From the founder", "A publication for the
# second-stop reader". A phrase, never a sentence pair.
MAX_HERO_EYEBROW_LEN = 120

# The display headline. The reference compositions run to ~100 characters over three
# or four lines at display scale; 240 is well past the point where the type stops
# being a headline, while still bounding a payload.
MAX_HERO_HEADLINE_LEN = 240

# The hero's body copy — a short standfirst, not an article (the article is the page
# below it). Two or three paragraphs; 2000 matches the blockquote ceiling.
MAX_HERO_BODY_LEN = 2000


class HeroText(BaseModel):
    """The `text_hero` composition — five optional slots, ≥1 required to publish.

    ALTITUDE (the OQ-3 convention this codebase already uses): a HeroText may be EMPTY
    or incomplete at save/draft — an author who picks the Hero Text layout and has not
    typed anything yet must be able to save. The "at least one of five" rule is a
    PUBLISH gate (`hero_text_is_complete`), not a schema constraint, exactly as a
    Section's headline-and-a-paragraph contract is.

    Note what carries the background image: NOT this model. A Hero Text page reuses the
    existing `pages.hero_media_id` column (and its focal point) for an optional
    background, so an image is one media reference for both hero layouts rather than
    two columns that could disagree (John, 2026-07-28).
    """

    model_config = ConfigDict(extra="forbid")

    eyebrow: str = Field(
        default="",
        max_length=MAX_HERO_EYEBROW_LEN,
        description=(
            "The kicker line above the headline. Escaped DOM text — never markup. "
            "Rendered as a paragraph, NEVER a heading: it sits above the h1 visually "
            "and a heading there would invert the document hierarchy (AEO)."
        ),
        examples=["From the founder"],
    )
    headline: str = Field(
        default="",
        max_length=MAX_HERO_HEADLINE_LEN,
        description=(
            "The display headline — the page's single h1 when set. Escaped DOM text. "
            "This is the slot that docks into the settled header band on scroll."
        ),
        examples=["I built this publication because the writing I needed didn't exist."],
    )
    body: str = Field(
        default="",
        max_length=MAX_HERO_BODY_LEN,
        description=(
            "The hero's body copy. PLAIN TEXT: blank lines separate paragraphs and the "
            "renderer emits one escaped <p> per paragraph. No markup, no inline marks."
        ),
        examples=["The science your doctor didn't have time to explain."],
    )
    cta: CallToAction | None = Field(
        default=None,
        description=(
            "The optional call-to-action button. The SAME CallToAction a Section "
            "carries — escaped label, href through core.href.safe_href (reuse, DRY)."
        ),
    )
    code: CodeBlock | None = Field(
        default=None,
        description=(
            "The optional raw-code slot, rendered BESIDE the text at desktop and "
            "stacked beneath it on mobile. The SAME CodeBlock a page's Blocks stack "
            "carries, and gated identically per field by core/content_privilege "
            "(html/scss → editor, js → AGENCY). SEC-01a: same content, same privilege, "
            "whichever container it arrives in."
        ),
    )


def hero_text_is_complete(hero: HeroText | None) -> bool:
    """True iff the composition carries at least one filled slot (John, req 4).

    Called on the `status` → `published` transition for a `text_hero` page, alongside
    `first_incomplete_section_index` — the same altitude and the same honest-422 shape.
    A hero that renders to nothing is the empty-arrival failure PQ-5 forbids: a
    full-viewport takeover with no content in it.

    A CTA counts only when it carries BOTH a label and a destination, mirroring
    `_section_is_complete`'s CTA short-circuit — a label with nowhere to go is dropped
    at render, so counting it here would publish a hero the visitor sees as empty.

    A code slot counts when ANY of its three buffers carries content. `html` alone is a
    complete hero (a hand-built card), and so is `scss` alone in principle; the gate's
    job is "does this render as something", not "is it well-formed code".
    """
    if hero is None:
        return False
    if hero.eyebrow.strip() or hero.headline.strip() or hero.body.strip():
        return True
    if hero.cta is not None and hero.cta.label.strip() and hero.cta.href:
        return True
    if hero.code is not None and (
        hero.code.html.strip() or hero.code.js.strip() or hero.code.scss.strip()
    ):
        return True
    return False


def prune_hero_text(hero: HeroText | None) -> HeroText | None:
    """Collapse an all-empty composition to None (PQ-21 — incomplete data never persists).

    An author who selects Hero Text, types nothing, and navigates away would otherwise
    store `{"eyebrow":"","headline":"","body":"","cta":null,"code":null}` — a row that
    reads as "a hero was authored" when none was. The editor prunes at the save boundary
    and this is the server-side backstop, so the honest empty is stored either way.

    Also drops an EMPTY `cta`/`code` sub-object for the same reason: a just-added CTA the
    author never filled is not a CTA. Note the asymmetry with `hero_text_is_complete` —
    that predicate answers "may this publish", this one answers "what do we store"; a
    hero with only an eyebrow stores fine and does not publish.
    """
    if hero is None:
        return None
    cta = hero.cta if (hero.cta and (hero.cta.label.strip() or hero.cta.href)) else None
    code = (
        hero.code
        if (
            hero.code
            and (hero.code.html.strip() or hero.code.js.strip() or hero.code.scss.strip())
        )
        else None
    )
    pruned = hero.model_copy(update={"cta": cta, "code": code})
    if (
        not pruned.eyebrow.strip()
        and not pruned.headline.strip()
        and not pruned.body.strip()
        and pruned.cta is None
        and pruned.code is None
    ):
        return None
    return pruned
