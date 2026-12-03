"""BACKLOG-0498 — a Video block's start time, its key moments, its length and its transcript.

Its own module, as the cover and 0447's fields sit in `schemas/video_block.py`: that file is the
block, this is the timeline, and `schemas/blocks.py` may not grow (BACKLOG-0233).

Google shows key moments in a video result only when the watch page states them as `Clip`s (a
name, a `startOffset` and a `url` carrying `?t=`) and the page's player starts there. Four
optional fields on the single Video block carry that (the gallery's films do not: a watch page
opens with ONE film, 0447's "two jobs"):

  start              the second the player starts at when no moment or `?t=` says otherwise
  duration           the film's length in seconds: the VideoObject's ISO 8601 `duration`, and the
                     last moment's `endOffset`
  moments            up to eight (label, seconds), ascending: the row of links under the player and
                     one `Clip` each in the VideoObject's `hasPart`
  transcript_anchor  a Section anchor on the same page (BACKLOG-0416) whose text is the film's
                     transcript: the VideoObject's `transcript`

All four absent by default, never null (T-1): a video stored before 1.1.8 stores its old bytes, and
only a video that uses one is a one-way door for a rollback box (`extra="forbid"`).

SECURITY POSTURE: seconds are strict integers inside [0, MAX_VIDEO_SECONDS], so a moment's
`?t=` link and the embed's `start=` carry digits only. A label is escaped DOM text, refused with a
NUL (jsonb cannot store one). The anchor is SectionAnchor's shape (lowercase, digits, hyphens) and
is only ever compared against the page's own Section anchors, never emitted as a URL.
"""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictInt, field_validator

from schemas.section_anchor import SectionAnchor

# Twelve hours: longer than any film a small-business watch page carries, short enough that a
# typo of extra digits is a 422 rather than a moment nobody can reach.
MAX_VIDEO_SECONDS = 43_200
# Google's key moments: a handful per film; eight fill the row under the player at a phone's
# width in two lines and keep the row a summary, not a table of contents (the ticket's cap).
MAX_VIDEO_MOMENTS = 8
# A moment's label is a chapter name ("The chain begins"), not a sentence.
MAX_MOMENT_LABEL_LEN = 80

VideoSeconds = Annotated[StrictInt, Field(ge=0, le=MAX_VIDEO_SECONDS)]
VideoDuration = Annotated[StrictInt, Field(ge=1, le=MAX_VIDEO_SECONDS)] | None


def _label_text(v: object) -> object:
    if isinstance(v, str):
        if "\x00" in v:
            raise ValueError("a key moment's label must not contain a NUL")
        return v.strip()
    return v


class VideoMoment(BaseModel):
    """One key moment: where it starts, and what to call it (a `Clip` in the VideoObject)."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(
        ...,
        min_length=1,
        max_length=MAX_MOMENT_LABEL_LEN,
        description="The moment's name, shown on its link and stated as the Clip's name.",
        examples=["The chain begins"],
    )
    seconds: VideoSeconds = Field(
        ...,
        description="Where the moment starts, in whole seconds from the film's start.",
        examples=[77],
    )

    @field_validator("label", mode="before")
    @classmethod
    def _label(cls, v: object) -> object:
        return _label_text(v)


def _zero_is_absent(v: int | None) -> int | None:
    """A start at 0:00 is the film's own start: not stored (T-1, one state per meaning)."""
    return None if v == 0 else v


def _no_moments_is_absent(v: list[VideoMoment] | None) -> list[VideoMoment] | None:
    """An emptied moments list is no moments: not stored (T-1)."""
    return v or None


VideoStart = Annotated[VideoSeconds | None, AfterValidator(_zero_is_absent)]
VideoMoments = Annotated[list[VideoMoment] | None, AfterValidator(_no_moments_is_absent)]


def start_field() -> Any:
    return Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Where the player starts, in whole seconds (BACKLOG-0498), when neither a key moment "
            "nor the page's ?t= names a time. Absent or 0 → the film's start."
        ),
        examples=[12],
    )


def duration_field() -> Any:
    return Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "The film's length in whole seconds (BACKLOG-0498): the VideoObject's duration, "
            "stated in ISO 8601 (PT4M32S), and the last key moment's endOffset."
        ),
        examples=[272],
    )


def moments_field() -> Any:
    return Field(
        default=None,
        exclude_if=lambda v: v is None,
        max_length=MAX_VIDEO_MOMENTS,
        description=(
            f"Up to {MAX_VIDEO_MOMENTS} key moments, in time order with no two at the same second "
            "(BACKLOG-0498): links under the player that start it there (plain ?t= links without "
            "JavaScript), and one Clip each in the VideoObject's hasPart."
        ),
    )


def transcript_anchor_field() -> Any:
    return Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "The anchor of a Section on the same page that holds the film's transcript "
            "(BACKLOG-0498, BACKLOG-0416). Its text becomes the VideoObject's transcript; an "
            "anchor no Section carries states none."
        ),
        examples=["transcript"],
    )


TranscriptAnchor = SectionAnchor | None


def cap_moments(v: object) -> object:
    """Ahead of `max_length`, so the 422 an author sees says what the limit is, in words."""
    if isinstance(v, list) and len(v) > MAX_VIDEO_MOMENTS:
        raise ValueError(
            f"a video holds {MAX_VIDEO_MOMENTS} key moments at most; this has {len(v)}"
        )
    return v


def check_timeline(
    start: int | None, duration: int | None, moments: list[VideoMoment] | None
) -> None:
    """The timeline's own coherence, which no single field can see. Raises ValueError (a 422)."""
    seconds = [m.seconds for m in moments or []]
    if any(b <= a for a, b in zip(seconds, seconds[1:], strict=False)):
        raise ValueError("key moments run in time order, no two at the same second")
    if duration is None:
        return
    if start is not None and start >= duration:
        raise ValueError("a video's start must fall before its end (its duration)")
    if seconds and seconds[-1] >= duration:
        raise ValueError("every key moment must fall before the video's end (its duration)")
