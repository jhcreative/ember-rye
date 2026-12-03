"""The CTA frame's image and the Signup block, split out of schemas/blocks.py (BACKLOG-0233).

Split when BACKLOG-0429 gave the Signup block its own destination list, rather than grow blocks.py
past its recorded ceiling. `schemas.blocks` re-exports every name here, so it stays the import path.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from core.href import safe_href
from schemas.prose import MAX_CTA_LABEL_LEN, MAX_HREF_LEN
from schemas.section_figure import MAX_FIGURE_ALT_LEN, FigurePlacement

# Signup block copy. A heading is a line, not a paragraph; the body is one or two sentences — a
# signup that needs an essay is a landing page, which is what a Section block is for.
MAX_SIGNUP_HEADING_LEN = 120
MAX_SIGNUP_BODY_LEN = 300
# A provider list id (BACKLOG-0429): a Kit form id is a number, a Mailchimp audience id a short
# token. 64 is generous for both and keeps an arbitrary blob out of the page's jsonb.
MAX_SIGNUP_LIST_REF_LEN = 64


class CtaContextImage(BaseModel):
    """The optional small image in a CTA's context frame (ADR-0085).

    Section's float model, minus the size. `media_id` REFERENCES the media library exactly as a
    Section figure does — bytes are never copied into the tree — `alt` is REQUIRED (ADR-0021's
    "no alt, no insert"), and `placement` is the same Pointer L/R toggle (ADR-0019), so an
    author who has floated an image in prose already knows this control.

    NO WIDTH AND NO HEIGHT, and that is the decision rather than an omission (John, 2026-08-12:
    *"limit by height, because the image is supporting a click and shouldn't demand scrolling to
    see the whole thing and risk scrolling the button out of user focus"*).

    A Section figure takes `float_width` because it sits in prose, where the reader is already
    scrolling and the picture is part of what they came for. A CTA frame is not prose: its job
    is to be taken in at a glance WITH THE CONTROL STILL ON SCREEN. So the renderer caps the
    height against the frame's own copy and the image never sets the frame's height — which
    makes "the button cannot scroll out of view" a property of the system instead of a thing
    an author has to get right. An author who cannot express the broken state cannot ship it.
    """

    model_config = ConfigDict(extra="forbid")

    media_id: str = Field(
        ...,
        min_length=1,
        description="Media library id (ADR-0009/0016). Referenced, never copied.",
        examples=["3f7c1b52-0000-4000-8000-000000000001"],
    )
    alt: str = Field(
        ...,
        min_length=1,
        max_length=MAX_FIGURE_ALT_LEN,
        description="Required content alt (AT/SEO) — the gallery-item rule (ADR-0021).",
        examples=["A clinician talking with a client"],
    )
    placement: FigurePlacement = Field(
        "float-left",
        description="float-left|float-right — the Pointer L/R toggle (ADR-0019), as in a Section.",
    )


class SignupBlock(BaseModel):
    """An email signup — a heading, a line of copy, one field, one button (ECOM-FRESH-M1b).

    WHY THE COPY LIVES HERE and not in an authored "signup form" entity: a signup headline is
    PAGE-SPECIFIC. A gallery is an entity because images are reused across pages; a feed is an
    entity because it is a data source. Nobody reuses "Join the list" as a thing (Jony,
    2026-07-29). So this block carries its own copy in the page's `blocks` jsonb, edited in place
    exactly like a Blockquote — no admin round-trip to write a headline.

    THE DESTINATION: the site's, unless this block names its own (BACKLOG-0429). The site-level
    `default_list_ref` (the email module's Site tab) is still where a signup goes by default. A
    per-block override was deferred "until a client genuinely needs two lists"; Rockstar Blends'
    wholesale page is that client (John, 2026-10-15): its signup must reach the wholesale-catalog
    Kit form, whose double-opt-in incentive email delivers the catalog, while every other signup
    on the site still reaches the newsletter form. So `list_ref` is optional and absent by
    default; absent means the site's list, and every existing page behaves exactly as before.

    The browser never names the list. The public signup request says WHICH BLOCK it came from
    (page id + block index) and the email module reads `list_ref` off the STORED block — see
    `public_signup` in modules/email/backend/router.py for the defence.

    THE OWNER'S NOTICE (BACKLOG-0431): `notify_owner`, optional and absent by default, asks the
    server to email the site owner once per accepted signup on this block. Rockstar Blends'
    wholesale signup is the start of a sale, and Heather replies to each one by hand; a newsletter
    signup needs no such notice, so it is per block, not per site. Like `list_ref` it is read off
    the STORED block and never rendered: the request cannot ask for a notice, so an anonymous
    caller cannot turn `/signup` into a way to mail the owner from a block that never asked to.

    Renders the house composition, system-generated and escaped: a centered `<h2>`, the copy as
    a centered `<p>`, then the field and the button on ONE line. `redirect_url` is optional —
    without it the block confirms IN PLACE, and the confirmation copy is "check your inbox to
    confirm", never "subscribed", because at that moment the subscriber genuinely is not
    (ADR-0056 §9).
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["signup"]
    # ── The CTA CONTEXT FRAME (ADR-0085) ──────────────────────────────────────────────
    # RENAMED from `heading` / `body`. One vocabulary for the framing copy, because an author
    # who learns "title" and "description" on a CTA Stay should not meet "heading" and "body"
    # on a signup — two names for one idea is exactly what John noticed, and keeping them would
    # have kept it noticed.
    #
    # The cost is a data migration over stored blocks and it is not optional: `extra="forbid"`
    # means a stored block still carrying `heading` is a 422 on save, not a soft degrade.
    #
    # `title` stays REQUIRED here where the CTA Stay's is optional, and that asymmetry is why
    # these are flat renamed fields rather than a shared nested object: a signup asks for
    # something, so it must say what; a trigger under an author's own heading need not.
    title: str = Field(
        ...,
        min_length=1,
        max_length=MAX_SIGNUP_HEADING_LEN,
        description=(
            "The centered h2. Escaped DOM text — never markup. "
            "Required (a signup asks for something)."
        ),
        examples=["Join the list"],
    )
    description: str | None = Field(
        None,
        max_length=MAX_SIGNUP_BODY_LEN,
        description="Optional centered copy above the field. Escaped DOM text.",
        examples=["One email a month. Unsubscribe any time."],
    )
    image: CtaContextImage | None = Field(
        None,
        description="Optional small image floated left or right of the frame (ADR-0085).",
    )
    submit_label: str = Field(
        "Sign up",
        min_length=1,
        max_length=MAX_CTA_LABEL_LEN,
        description="The button label, on the same line as the field.",
        examples=["Join"],
    )
    redirect_url: str | None = Field(
        None,
        max_length=MAX_HREF_LEN,
        description=(
            "Optional destination after a successful signup. Absent → the block confirms in "
            "place. Goes through the same edge allow-list as every other href."
        ),
        examples=["/thanks"],
    )
    list_ref: str | None = Field(
        None,
        max_length=MAX_SIGNUP_LIST_REF_LEN,
        pattern=r"^[A-Za-z0-9_-]+$",
        # T-1 (0416's rule): absent, never null, so a signup that does not use this stores the
        # bytes 1.1.0 stored and a rollback box (`extra="forbid"`) still reads the page.
        exclude_if=lambda v: v is None,
        description=(
            "Optional destination for THIS block's signups: the provider's list id (a Kit form "
            "id, a Mailchimp audience id). Absent → the site's signup list. Set in the page "
            "editor; the public signup request never carries a list (BACKLOG-0429)."
        ),
        examples=["8123456"],
    )

    notify_owner: bool | None = Field(
        None,
        # T-1, as for `list_ref`: absent, never null and never false, so a block whose box is
        # unticked stores the bytes 1.1.0 stored and a rollback box still reads the page.
        exclude_if=lambda v: v is None,
        description=(
            "Optional: email the site owner once per accepted signup on THIS block (the "
            "SIGNUP_NOTIFY_EMAIL setting, else ORDER_NOTIFY_EMAIL). Absent → no notice. Set in "
            "the page editor; never rendered, never carried by the signup request (BACKLOG-0431)."
        ),
        examples=[True],
    )

    @field_validator("notify_owner")
    @classmethod
    def _unticked_is_absent(cls, v: bool | None) -> bool | None:
        # An unticked box is the same as a box never shown: not stored. One stored state per
        # meaning, so `false` can never be the key that makes a 1.1.0 box refuse the page. After
        # validation, not before, so every spelling pydantic reads as false lands here too.
        return None if v is False else v

    @field_validator("list_ref", mode="before")
    @classmethod
    def _blank_list_is_site_list(cls, v: object) -> object:
        # An emptied editor field means "use the site's list", the same as never set.
        if isinstance(v, str) and v.strip() == "":
            return None
        return v.strip() if isinstance(v, str) else v

    @field_validator("redirect_url")
    @classmethod
    def _safe_redirect(cls, v: str | None) -> str | None:
        # Same allow-list as every other public href (core.href.safe_href): https:// or
        # site-relative. An open redirect here would let a page send a just-consented
        # subscriber to an attacker's origin, so it is refused before the DB, not at render.
        if v is None or v == "":
            return None
        return safe_href(v)
