"""The VIDEO page blocks: one YouTube video behind a click-to-load facade (BLOCKS-12, ADR-0035), and
the VIDEO GALLERY, a slider of them (BACKLOG-0393, ADR-0112's amendment).

Its own module, as `schemas/content_blocks.py` is, because `schemas/blocks.py` sits past its
BACKLOG-0233 ceiling and may not grow; BACKLOG-0367 added the author's cover here.
`schemas.blocks` re-exports both blocks, so every import path, the block union and the OpenAPI
schema name are unchanged.

SECURITY POSTURE: the module docstring of `schemas/blocks.py` governs, and the class docstring
below states the one external-embed input this block carries.
"""

from __future__ import annotations

import re
from datetime import date
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
    model_validator,
)

from schemas.video_moments import (
    TranscriptAnchor,
    VideoDuration,
    VideoMoments,
    VideoStart,
    cap_moments,
    check_timeline,
    duration_field,
    moments_field,
    start_field,
    transcript_anchor_field,
)

# Video bounds (BLOCKS-12 — a single YouTube video). The id is fixed-shape (11 chars); the
# optional on-site title/caption are short editorial labels, capped like the image block's.
MAX_VIDEO_TITLE_LEN = 160
MAX_VIDEO_CAPTION_LEN = 300
# BACKLOG-0396: the film's description, for its VideoObject (Google reads it; the page does not
# show it). A paragraph or three, room for a YouTube description's opening; the field stops here.
MAX_VIDEO_DESCRIPTION_LEN = 1000
_ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# The cover is a media-library id, bounded like every block's (`schemas.blocks.MAX_MEDIA_ID_LEN`;
# restated, not imported, because `schemas.blocks` imports this module). A test pins the two equal.
MAX_COVER_MEDIA_ID_LEN = 64


def _no_nul(v: object) -> object:
    """A NUL in a video's text is a 422 here, never a 500 at the database (v1.1.1 review, Orly L-2).

    Postgres jsonb cannot store `\\u0000`, so a pasted NUL in a title, caption or description failed
    the write as a server error. Refused at the edge, as `CodeSampleBlock` refuses one in its code.
    """
    if isinstance(v, str) and "\x00" in v:
        raise ValueError("a video's title, caption and description must not contain a NUL")
    return v


def _blank_is_absent(v: str | None) -> str | None:
    """A description of only spaces is no description: not stored (T-1, one state per meaning)."""
    if v is None:
        return None
    text = v.strip()
    return text or None


def _iso_date_only(v: object) -> object:
    """An upload date is a calendar day written YYYY-MM-DD, nothing looser.

    Pydantic's lax `date` also takes a Unix timestamp and a midnight datetime; neither is what the
    author typed, and either would read back as a different string. A blank field is no date.
    """
    if v is None or isinstance(v, date):
        return v
    if isinstance(v, str):
        if not v.strip():
            return None
        if _ISO_DATE.fullmatch(v):
            return v
    raise ValueError("an upload date is a calendar day, written YYYY-MM-DD")


# The two author fields a film's VideoObject needs and the page does not show (BACKLOG-0396), on the
# single video and on every gallery film. Both optional AT THE EDGE, so every page stored before
# 1.1.1 still reads and saves (its films have neither); the Workbench is where they are required: a
# film without both is flagged and held back until the author fills them (PQ-21). Both absent,
# never null (T-1), so a film without them stores 1.1.0's bytes and only a film that has them is a
# one-way door. Declared once here and placed after each model's own fields, so a stored block
# still opens with its `type` and its id.
VideoDescription = Annotated[str | None, AfterValidator(_blank_is_absent)]
VideoUploadDate = Annotated[date | None, BeforeValidator(_iso_date_only)]


def _description_field() -> Any:
    return Field(
        default=None,
        max_length=MAX_VIDEO_DESCRIPTION_LEN,
        exclude_if=lambda v: v is None,
        description=(
            "What the film is about, in a sentence or a paragraph: the VideoObject's description "
            "for answer engines (BACKLOG-0396). Plain text, escaped into the JSON-LD; not shown on "
            "the page."
        ),
    )


def _upload_date_field() -> Any:
    return Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "The day the film went up on YouTube (YYYY-MM-DD). The VideoObject's uploadDate is "
            "that day at 12:00 UTC with an offset, e.g. 2026-10-16T12:00:00+00:00 (BACKLOG-0396, "
            "0461). The editor fills today's date for a new film."
        ),
        examples=["2026-10-16"],
    )


# ── BACKLOG-0447: the film's name without its caption, and the page that features it ──────────
#
# AC-1 `show_title`: the title is the film's NAME (its VideoObject name, its play button's name,
# its cover's alt) whether or not the page prints it; this switch is only the printing. Strict, so
# "yes" or 1 never passes for a boolean the editor did not send. Absent, never null (T-1): every
# film stored before 1.1.3 keeps its bytes, and an absent key means what it meant then (the title
# prints when it is set). The editor writes it only when it makes a film or the author flips it.
#
# AC-5 `featured_in`: the published page that features the film, as that page's own ADDRESS, the
# path the site serves it at without the leading slash (`about`, or `blog/a-post` for a child,
# UPM-01's one level). SECURITY POSTURE: it is never a URL. The shape is two slugs at most
# (core.pages.SLUG_REGEX, each at most 64 characters, so the whole is at most 129) joined by one
# `/`: no scheme, no host, no leading `/` (so never `//host`), no `.`, `?`, `#`, `%`, whitespace
# or NUL can survive it. At render it is looked up among the PUBLISHED pages and only a match
# becomes a link, built same-origin (`/` + the address) and escaped; a path that resolves to
# nothing renders nothing (honest-empty). A blank value is no value.
MAX_FEATURED_IN_LEN = 129
_FEATURED_IN = r"^[a-z0-9][a-z0-9-]*(/[a-z0-9][a-z0-9-]*)?$"


def _blank_path_is_absent(v: object) -> object:
    """An emptied Featured in is no page: not stored (T-1, one state per meaning)."""
    if isinstance(v, str) and not v.strip():
        return None
    return v


VideoShowTitle = StrictBool | None
VideoFeaturedIn = Annotated[str | None, BeforeValidator(_blank_path_is_absent)]


def _show_title_field() -> Any:
    return Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Whether the page prints the film's title (BACKLOG-0447 AC-1): under a gallery film, "
            "above the single video. The title names the film either way. Absent → printed when "
            "set (the behaviour before 1.1.3); the editor makes a film with it off."
        ),
    )


def _featured_in_field() -> Any:
    return Field(
        default=None,
        exclude_if=lambda v: v is None,
        max_length=MAX_FEATURED_IN_LEN,
        pattern=_FEATURED_IN,
        description=(
            "The published page that features this film, by its address without the leading "
            "slash ('about', 'blog/a-post'), never a URL (BACKLOG-0447 AC-5). The frame links "
            "to it ('Watch & read') and the VideoObject carries it as its url, only while it "
            "resolves to a published page."
        ),
        examples=["blog/menopause-toolkit"],
    )


class VideoBlock(BaseModel):
    """A single embedded YouTube video, click-to-load privacy facade (BLOCKS-12, ADR-0035).

    Stores a NORMALIZED 11-char `youtube_id` — never a URL. The editor parses any pasted
    YouTube link (`watch?v=`, `youtu.be/`, `embed/`, `shorts/`, …) to the id client-side;
    the backend re-derives nothing but RE-VALIDATES the shape here, so a client bug or a
    direct API caller cannot persist anything but a bounded id.

    SECURITY POSTURE — the id is the ONLY external-embed input in the whole block model, and
    it is shape-bounded to `^[A-Za-z0-9_-]{11}$` (no `/`, `?`, `#`, `"`, or whitespace can
    survive). At render it flows into a `youtube-nocookie.com/embed/{id}` iframe (loaded only
    on click) and an `i.ytimg.com/vi/{id}` poster; the strict shape means neither URL can be
    broken out of, and CSP `frame-src` is pinned to the single nocookie origin (BP-6, Orly).
    `title`/`caption` are escaped DOM text like every other author label — never markup. The
    optional cover (BACKLOG-0367) is our own media, served same-origin, referenced by id. The
    description and upload date (BACKLOG-0396) reach only the JSON-LD, escaped there.
    `featured_in` (BACKLOG-0447) is a same-site page address, never a URL (see above).
    The timeline (BACKLOG-0498: start, duration, moments, transcript_anchor) is digits, escaped
    labels and a Section anchor's shape (`schemas/video_moments.py`).
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["video"]
    youtube_id: str = Field(
        ...,
        pattern=r"^[A-Za-z0-9_-]{11}$",
        description=(
            "The normalized 11-char YouTube video id (NOT a URL). The editor parses a pasted "
            "YouTube URL to this id; the backend re-validates the shape (core.youtube)."
        ),
        examples=["dQw4w9WgXcQ"],
    )
    title: str | None = Field(
        default=None,
        max_length=MAX_VIDEO_TITLE_LEN,
        description=(
            "Optional film name: its VideoObject name, its play button's name and its cover's "
            "alt; printed above the video unless show_title is false. Escaped DOM text."
        ),
        examples=["Founder introduction"],
    )
    caption: str | None = Field(
        default=None,
        max_length=MAX_VIDEO_CAPTION_LEN,
        description="Optional caption below the video. Escaped DOM text; shown only when set.",
    )
    cover_media_id: str | None = Field(
        default=None,
        # T-1 (v1.0.6 DOD-3): absent, never null, so a video with no cover stores what 1.0.3 read.
        exclude_if=lambda v: v is None,
        max_length=MAX_COVER_MEDIA_ID_LEN,
        description=(
            "Optional cover image (BACKLOG-0367): a media-library reference, referenced, never "
            "copied. Shown in place of YouTube's 480px thumbnail; a clean 16:9 frame with no "
            "play button in it, since the player draws the one play affordance. Absent → "
            "YouTube's poster."
        ),
    )
    description: VideoDescription = _description_field()
    upload_date: VideoUploadDate = _upload_date_field()
    show_title: VideoShowTitle = _show_title_field()
    featured_in: VideoFeaturedIn = _featured_in_field()
    start: VideoStart = start_field()
    duration: VideoDuration = duration_field()
    moments: VideoMoments = moments_field()
    transcript_anchor: TranscriptAnchor = transcript_anchor_field()

    @field_validator("title", "caption", "description", mode="before")
    @classmethod
    def _text_has_no_nul(cls, v: object) -> object:
        return _no_nul(v)

    @field_validator("moments", mode="before")
    @classmethod
    def _moment_cap(cls, v: object) -> object:
        return cap_moments(v)

    @model_validator(mode="after")
    def _timeline_is_coherent(self) -> VideoBlock:
        check_timeline(self.start, self.duration, self.moments)
        return self


# ── The VIDEO GALLERY (BACKLOG-0393, ADR-0112 amendment) ──────────────────────────────────
#
# A strip of films on the image gallery's slider rail, one aspect per gallery, each film the
# player above. Its own block, not a mode of the image gallery (John, 2026-10-06: "should be own
# primitive and block"). The caps keep the gallery's DoS posture (MAX_GALLERIES_PER_PAGE = 4):
# twelve films is the DEMO series with room for a year of monthly Shorts, and a rail swiped more
# than a dozen times has become a channel page, which YouTube already is.
MAX_FILMS_PER_GALLERY = 12
MAX_VIDEO_GALLERIES_PER_PAGE = 4

VideoAspect = Literal["16:9", "9:16"]
# BACKLOG-0433 (John, 2026-10-16: "we also want video gallery grid option (like images)"): the films
# on the slider rail (the default) or in a wrapping grid. Two options, like the aspect (PQ-27).
VideoGalleryLayout = Literal["slide", "grid"]


class VideoGalleryItem(BaseModel):
    """One film in a video gallery: the single player's fields, under the same bounds.

    SECURITY POSTURE: identical to `VideoBlock` — the id is shape-bounded here and is the only
    external-embed input; title/caption are escaped DOM text; the cover is our own media by id;
    the description and upload date reach only the JSON-LD (BACKLOG-0396); `featured_in` is a
    same-site page address, never a URL (BACKLOG-0447).
    """

    model_config = ConfigDict(extra="forbid")

    youtube_id: str = Field(
        ...,
        pattern=r"^[A-Za-z0-9_-]{11}$",
        description=(
            "The normalized 11-char YouTube id (NOT a URL). A Shorts link "
            "(youtube.com/shorts/ID) is parsed to its id by the editor, like every other form."
        ),
        examples=["dQw4w9WgXcQ"],
    )
    title: str | None = Field(
        default=None,
        max_length=MAX_VIDEO_TITLE_LEN,
        description=(
            "Optional film name: its VideoObject name and its player's name; printed under its "
            "frame unless show_title is false (BACKLOG-0447). Escaped DOM text."
        ),
    )
    caption: str | None = Field(
        default=None,
        max_length=MAX_VIDEO_CAPTION_LEN,
        description="Optional caption under the film title. Escaped DOM text.",
    )
    cover_media_id: str | None = Field(
        default=None,
        max_length=MAX_COVER_MEDIA_ID_LEN,
        description=(
            "Optional cover for THIS film: a media-library reference. Wins over the gallery's "
            "cover. Absent with no gallery cover → YouTube's poster (16:9) or a black stage "
            "with the title (9:16)."
        ),
    )
    description: VideoDescription = _description_field()
    upload_date: VideoUploadDate = _upload_date_field()
    show_title: VideoShowTitle = _show_title_field()
    featured_in: VideoFeaturedIn = _featured_in_field()

    @field_validator("title", "caption", "description", mode="before")
    @classmethod
    def _text_has_no_nul(cls, v: object) -> object:
        return _no_nul(v)


class VideoGalleryBlock(BaseModel):
    """A slider of YouTube films, 16:9 or 9:16 (Shorts) — BACKLOG-0393.

    Rendered on the shared slider rail, or as a grid (`layout`, BACKLOG-0433); each film is
    ADR-0112's click-to-load facade, and a press opens it enlarged in the house lightbox. Nothing
    reaches YouTube until that press.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["video_gallery"]
    aspect: VideoAspect = Field(
        default="16:9",
        description="One aspect for every film in the gallery: '16:9' or '9:16' (Shorts).",
    )
    layout: VideoGalleryLayout | None = Field(
        default=None,
        # T-1 (0416's rule): absent, never null, so a gallery on the rail stores the bytes 1.1.0
        # stored and a rollback box (`extra="forbid"`) still reads the page. "slide" IS the rail,
        # so it is normalised to absent (`_slide_is_absent`): one stored state per meaning.
        exclude_if=lambda v: v is None,
        description=(
            "How the films lay out: absent (or 'slide') → the slider rail; 'grid' → a wrapping "
            "grid like the image gallery's (BACKLOG-0433). Every film opens in the lightbox."
        ),
    )
    title: str | None = Field(
        default=None,
        max_length=MAX_VIDEO_TITLE_LEN,
        description="Optional gallery title: an h2 above the rail, and the rail's accessible name.",
    )
    cover_media_id: str | None = Field(
        default=None,
        max_length=MAX_COVER_MEDIA_ID_LEN,
        description="Optional cover for every film that has none of its own (John's ruling 3).",
    )
    items: list[VideoGalleryItem] = Field(
        ...,
        min_length=1,
        max_length=MAX_FILMS_PER_GALLERY,
        description=f"The films, in order. 1 to {MAX_FILMS_PER_GALLERY}.",
    )

    @field_validator("title", mode="before")
    @classmethod
    def _title_has_no_nul(cls, v: object) -> object:
        return _no_nul(v)

    @field_validator("layout")
    @classmethod
    def _slide_is_absent(cls, v: VideoGalleryLayout | None) -> VideoGalleryLayout | None:
        # The rail is the default: a stored "slide" would be a key a 1.1.0 box refuses for a page
        # that uses nothing new. After this, a gallery stores `layout` only when it is a grid.
        return None if v == "slide" else v

    @field_validator("items", mode="before")
    @classmethod
    def _film_cap(cls, v: object) -> object:
        # Ahead of `max_length`, so the 422 an author sees says what the limit is, in words.
        if isinstance(v, list) and len(v) > MAX_FILMS_PER_GALLERY:
            raise ValueError(
                f"a video gallery holds {MAX_FILMS_PER_GALLERY} films at most; this has {len(v)}"
            )
        return v


def cap_video_galleries(blocks: list[BaseModel]) -> list[BaseModel]:
    """The per-page cap, counted across a page's whole stack (`schemas.blocks.PageBlockStack`)."""
    n = sum(1 for b in blocks if isinstance(b, VideoGalleryBlock))
    if n > MAX_VIDEO_GALLERIES_PER_PAGE:
        raise ValueError(
            f"a page holds {MAX_VIDEO_GALLERIES_PER_PAGE} video galleries at most; this has {n}"
        )
    return blocks
