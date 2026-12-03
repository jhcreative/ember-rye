"""Static feed source (FEEDS-03, ADR-0033) — author-supplied records, NO fetch.

Unlike the RSS connector, a static feed reaches nothing: its items are the records
the author stored inline in the binding (`pages.feeds` jsonb, SD-5). So there is:

  - no network I/O          → no SSRF surface (SD-1); `urlguard` stays RSS-only.
  - no cache                → the data IS the stored records; caching stored data
                              would add a staleness concept where none exists.
  - no `stale` / `error`    → nothing fetches, so nothing can fail (HS-3, HS-4).
                              Honest status is `ok` (records present) or `empty` only.

This connector's real job is therefore not fetching but DESCRIBING: it hands back
the records plus the `FeedField` list (name + kind) the composer and the renderer
template against, and the declared aggregate (never recomputed — PQ-5). Field
`kind` drives render-time escaping (§6): every kind here is text/url/date/image —
all escaped — so a static feed never opens a raw-HTML path (a `<script>` in a
review body renders inert). The one raw path (`kind == "html"`) is RSS-only.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Literal

from schemas.feeds import FeedField, RatingSummary, StaticFeedBinding

FieldKind = Literal["text", "html", "url", "date", "image"]

# RENDERER-OWNED RECORD KEYS (ADR-0084) — carried by the record, never offered to the author.
#
# A feed record is an open field-map, so every key it carries becomes a token the author can
# template against. Some keys are not FOR the author: they exist so the DEFAULT card can render
# something the author-facing value cannot express.
#
#   image_media_id   the image we own, so the card can build renditions (ADR-0083). `image_url`
#                    is the author's key and stays exactly as it was.
#   *_values         one facet value per entry, so the card can print one chip each. The joined
#                    `regions` / `services` / `tags` strings are the author's keys and keep their
#                    exact present meaning — {{regions}} on every shipped instance is unchanged.
#
# WHY AN EXPLICIT SET AND NOT A NAMING RULE. A suffix convention would be triggered by an
# author's own data key on an import nobody reviewed. A set cannot be entered by accident and
# answers "what does the renderer own?" by reading a constant.
#
# This exists because ADR-0083 added `image_media_id` and the field list had no concept of it, so
# it GUESSED: `infer_field_kind` promotes anything containing "image", which offered the author a
# bare UUID labelled as an image field — a broken <img> from the record whose own closing rule
# forbids one. Hiding the key by name would leave the next renderer-owned key to guess again.
RESERVED_RECORD_KEYS = frozenset(
    {
        "image_media_id",
        "regions_values",
        "services_values",
        "tags_values",
    }
)


def infer_field_kind(key: str) -> FieldKind:
    """Infer a record key's render kind from its name — conservatively.

    The default is `text` (HTML-escaped, XSS-safe); a key is only promoted to a
    richer kind when its name makes the intent unambiguous. Crucially we NEVER
    infer `html` for a static/module field — those records are untrusted third-party
    content with no sanitized-raw path, so every value stays escaped. (The exact
    per-field kinds for the `reviews` type are pinned in 03c; this inference keeps
    a `generic` feed sensible and every non-RSS feed escape-safe in the meantime.)

    Shared by the static connector and the module connector (FEEDS-03d): both carry
    untrusted open records, so both want the same conservative, no-raw-path inference.
    """
    k = key.lower()
    # `image_url` reads as an image (checked before the generic _url → url rule below).
    if "image" in k or "photo" in k:
        return "image"
    if k == "link" or k == "url" or k.endswith("_url"):
        return "url"
    if k == "date" or k.endswith("_date") or k.endswith("_at") or "published" in k:
        return "date"
    return "text"


def fields_from_records(records: list[dict[str, object]]) -> list[FeedField]:
    """The templatable fields across a record list, in first-seen order (untrusted-safe).

    Union of keys over all records (a record may leave a field blank on some rows),
    each mapped to a conservative render kind via `infer_field_kind`. Empty records →
    no fields, which is honest: an empty feed exposes nothing to template against.

    Renderer-owned keys (`RESERVED_RECORD_KEYS`, ADR-0084) are skipped: they are carried
    for the default card, not for the author, and offering one would offer a token whose
    only possible rendering is wrong.
    """
    seen: dict[str, FeedField] = {}
    for record in records:
        for key in record:
            if key in RESERVED_RECORD_KEYS:
                continue
            if key not in seen:
                seen[key] = FeedField(name=key, kind=infer_field_kind(key))
    return list(seen.values())


def derive_rating_summary(records: Sequence[Mapping[str, object]]) -> RatingSummary | None:
    """The mean and count over the `rating`-bearing records a feed actually holds — or
    `None` when it holds none (BACKLOG-0153).

    THE ONE PLACE the arithmetic lives. Both readers of a reviews feed's aggregate — the
    schema.org emitter (`StaticConnector.aggregate`) and the ecom product card
    (`reviews_rating_by_page`) — call this when the feed declares no `rating_summary`, so
    the page and the card cannot show different stars for one feed.

    Why derive at READ and not at import. A declared summary (Google's 4.8 over 27) is
    authoritative over a source we only partly imported, and `RatingSummary` is right to
    say "never recomputed" of it. A feed with NO declared summary — the reviews CSV, a
    hand-entered list — has no superset: its records ARE the whole source, so the mean over
    them is the honest aggregate. Freezing that mean at import would make it wrong the
    moment an author appends a second upload or deletes a review in Display; computed here,
    it is always over the records the feed holds right now. Rounded to two places, the way
    `tools/bigcommerce/import_reviews.py` already declares it.

    A record whose `rating` is missing, non-numeric or outside 0..5 (the bound
    `RatingSummary.average` enforces) is left out of both the mean and the count.
    """
    ratings: list[float] = []
    for record in records:
        value = record.get("rating")
        if isinstance(value, bool) or not isinstance(value, int | float | str):
            continue
        try:
            rating = float(value)
        except ValueError:
            continue
        if 0 <= rating <= 5:
            ratings.append(rating)
    if not ratings:
        return None
    return RatingSummary(average=round(sum(ratings) / len(ratings), 2), total_count=len(ratings))


class StaticConnector:
    """Load + describe a static feed's stored records. No fetch, no cache."""

    def __init__(self, binding: StaticFeedBinding) -> None:
        self._binding = binding

    def records(self) -> list[dict[str, object]]:
        """The stored records, newest-first as the author supplied them."""
        return list(self._binding.records)

    def fields(self) -> list[FeedField]:
        """The templatable fields discovered across the records, in first-seen order."""
        return fields_from_records(list(self._binding.records))

    def aggregate(self) -> RatingSummary | None:
        """The DECLARED aggregate when the feed's envelope carries one (PQ-5), else — for a
        reviews feed — the one derived over its own records (BACKLOG-0153).

        Declared is never recomputed from an imported subset. Derived is over the whole
        feed, which for an undeclared feed IS the whole source; see `derive_rating_summary`.
        Absent for a generic static feed and for a reviews feed with no rated records.
        """
        meta = self._binding.meta
        if meta is not None and meta.rating_summary is not None:
            return meta.rating_summary
        if self._binding.feed_type != "reviews":
            return None
        return derive_rating_summary(self._binding.records)
