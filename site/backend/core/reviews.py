"""On-site reviews — the way IN to a reviews feed, and the gate (ECOM-REV-01).

THE PRINCIPLE THAT MAKES THIS SMALL: the reviews feed is the store. Every reader of reviews
— the section, the card's stars, the page's stars (0153's derivation), the schema.org
emitter — reads `ReviewItem` records from a static feed in `site_settings.feeds`. So an
approved on-site review becomes one more record THERE, in the shape every reader already
reads, and nothing new reads reviews. What is new is one way in (a form → a pending row in
`feed_review_submissions`) and one gate (a human's approve → the record joins the feed).

This module is the service layer under `routers/integrations.py`'s three review routes:

  submit   — the public write. Refuses a page that does not exist or is not published, a
             feed the page does not PLACE, a feed that is not a static reviews feed, and a
             fourth submission from one visitor on one page inside 12 hours. Stores nothing
             for a filled honeypot. Never renders anything.
  decide   — the editor's approve / reject. Approve appends through the feed's own shape
             (`StaticFeedBinding` re-validates the whole binding — the cap, the record
             bounds) so a submission can never write a record the import path would refuse.
  notify   — one line to ORDER_NOTIFY_EMAIL per submission, best-effort and never silent.

WHAT THIS DEFENDS AGAINST (Orly's read, AC-REV.09):
  • Stored XSS — `text` is stored as typed and bounded (600). It is never rendered by this
    module; on approval it is a feed record, escaped by the same `renderProse` path an
    imported review takes. No HTML is accepted, interpreted or emitted here.
  • Volume — three walls (Orly's read, 2026-09-17). The route's per-visitor limiter
    (in-memory, fast, the existing `checkout_limiter`); the durable per-visitor-per-page
    cap counted from the table (survives a restart); and a per-page ceiling on PENDING rows
    (`REVIEW_PENDING_CEILING`) that no amount of address rotation gets past — at the
    ceiling the page takes no more until a human clears the queue. "Visitor" is the /64
    for IPv6 (`visitor_key`): a residential v6 allocation hands out 2^64 addresses, so a
    per-address key there is no key at all.
  • Notification flood — the owner is mailed for the FIRST pending review on a page, not
    for every one: a queue that already has mail waiting gets no second mail. An attacker
    who fills a queue costs the owner one email, not one per row.
  • Address retention — `ip_hash` = sha256(JWT_SECRET ‖ visitor_key). The cap needs "same
    visitor", not "which visitor"; the secret keys the hash so a rainbow of IPv4 space is
    useless, and the /64 grouping means a v6 address is never stored even hashed.
  • Reviewing a page that has no reviews — the feed must be placed BY the page (a media
    block naming it). A review must be OF something; this is the backend's half of that
    rule. Whether the page is a sellable (Google's Product rich result) is the renderer's
    business: core does not import a module to ask.
"""

from __future__ import annotations

import hashlib
import logging
import uuid
from datetime import UTC, datetime, timedelta
from html import escape
from typing import cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import Settings
from core.email import EmailSendError, send_email
from core.errors import AppError
from core.rate_key import rate_key
from models import FeedReviewSubmission, Page, SiteSettings
from schemas.feeds import (
    ON_SITE_SOURCE,
    REVIEW_SUBMISSION_PER_PAGE_CAP,
    REVIEW_SUBMISSION_WINDOW_HOURS,
    RatingSummary,
    ReviewItem,
    ReviewRow,
    ReviewSubmissionIn,
    StaticFeedBinding,
    SubmissionStatus,
    validate_feed_binding,
)

_log = logging.getLogger(__name__)

# `ON_SITE_SOURCE` is declared on the schema now (BACKLOG-0185) and imported above — the
# record's provenance is part of the record's shape, not a raw key beside it.


#: A page takes no more submissions while this many are pending on it. Not a limit a real
#: shop meets (Heather reads her queue); a limit a script meets in a minute.
REVIEW_PENDING_CEILING = 50


#: The identity the walls count by — the one key function every per-address limit shares
#: (BACKLOG-0308): the address for IPv4, the /64 for IPv6, the IPv4 for an IPv4-mapped v6, and
#: one "unknown" bucket for anything unparseable. Kept under this name because the review walls
#: and `ip_hash` were its first callers (ECOM-REV-01); there is one implementation.
visitor_key = rate_key


def ip_hash(settings: Settings, ip: str) -> str:
    """sha256(secret ‖ visitor_key), hex. Keyed so the stored value cannot be reversed by
    hashing the address space; the secret is the one the instance already keeps
    (JWT_SECRET). For IPv6 the input is the /64, so no single address is ever hashed."""
    return hashlib.sha256(f"{settings.JWT_SECRET}\x00{visitor_key(ip)}".encode()).hexdigest()


def page_places_feed(page: Page, feed_name: str) -> bool:
    """Does this page place the named feed — a media block (inline or panel) naming it?"""
    return any(
        isinstance(block, dict)
        and block.get("type") == "media"
        and block.get("feed_name") == feed_name
        for block in page.blocks or []
    )


def reviews_binding(site: SiteSettings, feed_name: str) -> StaticFeedBinding:
    """The named feed as a static reviews binding (404 / 422 as `_reviews_binding_or_422`)."""
    return _reviews_binding_or_422(site, feed_name)[1]


def _reviews_binding_or_422(site: SiteSettings, feed_name: str) -> tuple[int, StaticFeedBinding]:
    """The named binding as a static REVIEWS feed, with its index in the registry — or 404
    for an unknown name, 422 for a feed that cannot take a review (an rss feed, a custom
    static feed, a module feed)."""
    for index, raw in enumerate(site.feeds or []):
        if isinstance(raw, dict) and raw.get("name") == feed_name:
            binding = validate_feed_binding(raw)
            if not isinstance(binding, StaticFeedBinding) or binding.feed_type != "reviews":
                raise AppError(
                    "NOT_A_REVIEWS_FEED",
                    status=422,
                    message=f"feed {feed_name!r} is not a reviews feed",
                )
            return index, binding
    raise AppError("UNKNOWN_FEED", status=404)


async def submit(
    session: AsyncSession,
    settings: Settings,
    *,
    body: ReviewSubmissionIn,
    site: SiteSettings,
    client_ip: str,
) -> tuple[FeedReviewSubmission, bool] | None:
    """Store one pending submission, or None for a filled honeypot (accepted, kept nowhere).

    Returns the row and whether it is the FIRST pending review on its page — the one the
    owner is mailed about (see the module docstring on the notification flood).

    Order of the refusals is the cheap-to-expensive order, and each is honest about what
    was wrong (DOD-5): the page (404), the feed (404 / 422), the placement (422), the caps
    (429). The caps are checked LAST so a bot cannot learn a page exists by being throttled.
    """
    if body.website:
        return None
    page = (await session.execute(select(Page).where(Page.id == body.page_id))).scalar_one_or_none()
    if page is None or page.status != "published":
        raise AppError("UNKNOWN_PAGE", status=404)
    _reviews_binding_or_422(site, body.feed_name)
    if not page_places_feed(page, body.feed_name):
        raise AppError(
            "FEED_NOT_PLACED",
            status=422,
            message=f"page {page.slug!r} does not place feed {body.feed_name!r}",
        )
    visitor = ip_hash(settings, client_ip)
    since = datetime.now(UTC) - timedelta(hours=REVIEW_SUBMISSION_WINDOW_HOURS)
    recent = (
        await session.execute(
            select(func.count())
            .select_from(FeedReviewSubmission)
            .where(
                FeedReviewSubmission.ip_hash == visitor,
                FeedReviewSubmission.page_id == page.id,
                FeedReviewSubmission.submitted_at >= since,
            )
        )
    ).scalar_one()
    if recent >= REVIEW_SUBMISSION_PER_PAGE_CAP:
        raise AppError("RATE_LIMITED", status=429)
    pending_here = (
        await session.execute(
            select(func.count())
            .select_from(FeedReviewSubmission)
            .where(
                FeedReviewSubmission.page_id == page.id,
                FeedReviewSubmission.status == "pending",
            )
        )
    ).scalar_one()
    if pending_here >= REVIEW_PENDING_CEILING:
        raise AppError("RATE_LIMITED", status=429)
    row = FeedReviewSubmission(
        feed_name=body.feed_name,
        page_id=page.id,
        author_name=body.author_name,
        rating=body.rating,
        text=body.text,
        ip_hash=visitor,
        # Set here, not left to the DB default: the cap query above compares against it in
        # the same session, and SQLite (the test path) has no timezone-aware now().
        submitted_at=datetime.now(UTC),
    )
    session.add(row)
    await session.flush()
    return row, pending_here == 0


def notify(
    settings: Settings, *, row: FeedReviewSubmission, page_title: str, site_name: str
) -> bool:
    """One line to the owner per submission — same sender and seam as the receipt.

    Best-effort: a submission is recorded whether or not the mail goes (the workbench list
    is the durable fact). Never silent: a wrong ORDER_NOTIFY_EMAIL is logged, and the
    caller gets False so a test can see it. No review text in the mail — the owner reads
    it in the workbench, where it is escaped; an email client is one more renderer.
    """
    to = settings.ORDER_NOTIFY_EMAIL.strip()
    if not to:
        _log.info("review submission %s: no ORDER_NOTIFY_EMAIL, owner not notified", row.id)
        return False
    text = (
        f"New review to read on {page_title} — {row.rating} star{'s' if row.rating != 1 else ''} "
        f"from {row.author_name}.\n\nApprove or reject it in the workbench, Feeds tab. "
        "You get one of these per queue: anything that arrives before you clear it is "
        "waiting there too."
    )
    try:
        send_email(
            settings,
            to=to,
            subject=f"New review to read on {page_title}",
            html=f'<pre style="font-family:inherit">{escape(text)}</pre>',
            text=text,
        )
    except EmailSendError as exc:
        _log.warning("review notification for %s failed: %s", row.id, exc)
        return False
    return True


def fold_into_declared(summary: RatingSummary, rating: int) -> RatingSummary:
    """A declared summary describes N reviews; one more is now known. The mean over N+1 is
    (avg·N + r)/(N+1) — the declared value is not RECOMPUTED from the imported subset
    (`RatingSummary`'s rule), it is EXTENDED by the one review we have whole knowledge of.
    Rounded to two places, the way the importer declares it."""
    n = summary.total_count
    return RatingSummary(
        average=round((summary.average * n + rating) / (n + 1), 2), total_count=n + 1
    )


def is_reviews_feed(binding: dict[str, object]) -> bool:
    """A static reviews binding, as stored — the only kind whose records are reviews."""
    return binding.get("kind") == "static" and binding.get("feed_type") == "reviews"


def stamp_record_ids(feeds: list[dict[str, object]]) -> tuple[list[dict[str, object]], int]:
    """Give every reviews record an `id` it lacks (migration 0050's pure half, ECOM-REV-02).

    Returns a NEW feeds list (the JSON column only sees a change on reassignment) and how
    many records were stamped — zero means nothing to write. Records that already carry an
    id keep it; every other feed kind passes through untouched. Idempotent by construction."""
    out: list[dict[str, object]] = []
    stamped = 0
    for binding in feeds:
        if not is_reviews_feed(binding):
            out.append(binding)
            continue
        records = binding.get("records")
        if not isinstance(records, list):
            out.append(binding)
            continue
        new_records: list[object] = []
        for rec in records:
            if isinstance(rec, dict) and not rec.get("id"):
                new_records.append({**rec, "id": str(uuid.uuid4())})
                stamped += 1
            else:
                new_records.append(rec)
        out.append({**binding, "records": new_records})
    return out, stamped


def unfold_from_declared(summary: RatingSummary, rating: int) -> RatingSummary | None:
    """The inverse of `fold_into_declared`: a declared summary describes N reviews and one of
    them is leaving. The mean over N−1 is (avg·N − r)/(N−1). None when the last one leaves —
    a summary of nothing is not a summary, and 0153's rule already hides the band then."""
    n = summary.total_count
    if n <= 1:
        return None
    return RatingSummary(
        average=round((summary.average * n - rating) / (n - 1), 2), total_count=n - 1
    )


def remove_from_feed(site: SiteSettings, row: FeedReviewSubmission) -> bool | None:
    """Delete of an APPROVED submission → its record leaves the feed it joined (ECOM-REV-02).

    The record is found by id — `append_to_feed` gave it the submission's own id, so there
    is no text matching and no guessing. Absent (an author already removed it in the Feeds
    editor), nothing changes and the caller still deletes the row. Present, the declared
    summary is unfolded by exactly what approval folded in, so the band's number moves back
    by the one review it moved forward for. Returns whether a record was removed — or None
    when the FEED itself is gone from the registry (an author removed the whole reviews feed
    on the Feeds tab, BACKLOG-0181 #2): there is nothing to remove FROM, and refusing the
    delete would leave an approved submission that can never be deleted."""
    try:
        index, binding = _reviews_binding_or_422(site, row.feed_name)
    except AppError as exc:
        if exc.code == "UNKNOWN_FEED":
            return None
        raise
    key = str(row.id)
    kept = [r for r in binding.records if str(r.get("id")) != key]
    if len(kept) == len(binding.records):
        return False
    meta = binding.meta
    if meta is not None and meta.rating_summary is not None:
        meta = meta.model_copy(
            update={"rating_summary": unfold_from_declared(meta.rating_summary, row.rating)}
        )
    updated = binding.model_copy(update={"records": kept, "meta": meta})
    validated = validate_feed_binding(updated.model_dump(mode="json"))
    feeds = list(site.feeds or [])
    feeds[index] = validated.model_dump(mode="json")
    site.feeds = feeds
    return True


def append_to_feed(
    site: SiteSettings, row: FeedReviewSubmission, *, published_at: datetime
) -> None:
    """Approve → the submission becomes a `ReviewItem` record at the head of its feed.

    Through the feed's OWN shape: the record is a validated `ReviewItem` (so it can never be
    one the import path would refuse), the binding is re-validated as a whole (the
    MAX_STATIC_ITEMS cap included — an over-cap feed 422s here rather than storing a blob),
    and the registry is written the way `PUT /api/site-settings` writes it. Newest first,
    as the author supplies records. The declared summary, when the feed carries one, is
    folded forward so the band's number and the section's count move together (AC-REV.05).
    """
    index, binding = _reviews_binding_or_422(site, row.feed_name)
    item = ReviewItem(
        id=str(row.id),
        author_name=row.author_name,
        rating=row.rating,
        text=row.text,
        published_at=published_at,
        source=ON_SITE_SOURCE,
    )
    record: dict[str, object] = item.model_dump(mode="json")
    meta = binding.meta
    if meta is not None and meta.rating_summary is not None:
        meta = meta.model_copy(
            update={"rating_summary": fold_into_declared(meta.rating_summary, row.rating)}
        )
    updated = binding.model_copy(update={"records": [record, *binding.records], "meta": meta})
    # model_copy skips validation; validate_feed_binding runs the cap and every bound.
    validated = validate_feed_binding(updated.model_dump(mode="json"))
    feeds = list(site.feeds or [])
    feeds[index] = validated.model_dump(mode="json")
    # A new list, not a mutated one: the JSON column only sees a change on reassignment.
    site.feeds = feeds


async def decide(
    session: AsyncSession,
    *,
    row: FeedReviewSubmission,
    site: SiteSettings,
    decision: str,
    note: str | None,
    actor: str | None,
) -> FeedReviewSubmission:
    """Approve or reject. Terminal: a decided row 409s on a second decision — a review
    that joined the feed cannot be un-joined from here (delete it in the Feeds editor),
    and a rejected one is a kept record of the reason, not a queue item."""
    if row.status != "pending":
        raise AppError("ALREADY_DECIDED", status=409, message=f"submission is {row.status}")
    # Whole seconds: the instant becomes the record's `published_at`, which the card shows as
    # a date and the JSON-LD emits as `datePublished` — microseconds there are noise.
    now = datetime.now(UTC).replace(microsecond=0)
    if decision == "approve":
        append_to_feed(site, row, published_at=now)
    row.status = "approved" if decision == "approve" else "rejected"
    row.decided_at = now
    row.decided_by = actor
    row.decision_note = note
    await session.flush()
    return row


async def delete(
    session: AsyncSession, *, row: FeedReviewSubmission, site: SiteSettings
) -> bool | None:
    """Remove a submission from the dataset, in any state (ECOM-REV-02 — the Reviews tab's
    delete). Pending and rejected rows simply go. An approved row takes its feed record with
    it (`remove_from_feed`), so "deleted" means gone from the page, not only from the list —
    the one place the two stores are edited together, and the reason this is not a plain
    `DELETE` on the row. Returns whether a feed record was removed with it — None when the
    feed itself no longer exists (the row still goes)."""
    removed: bool | None = False
    if row.status == "approved":
        removed = remove_from_feed(site, row)
    await session.delete(row)
    await session.flush()
    return removed


def placed_reviews_feeds(site: SiteSettings, page: Page) -> list[str]:
    """The names of the static reviews feeds this page places — where its imported
    reviews live. Usually one; a page may place several (each becomes rows here)."""
    return [
        str(b["name"])
        for b in site.feeds or []
        if isinstance(b, dict) and is_reviews_feed(b) and page_places_feed(page, str(b.get("name")))
    ]


def _feed_rows(site: SiteSettings, feed_name: str, listed: set[str]) -> list[ReviewRow]:
    """Every record of the feed the submissions side did NOT already list.

    An imported record is listed as `imported`. An approved on-site review is in this feed
    too (`source: "on-site"`, the submission's own id) and is normally listed from the
    submissions table WITH its decision — so it is skipped here when its id is in `listed`.
    When it is not (BACKLOG-0185: the submissions table did not travel through a rebuild),
    the record is an ORPHAN — public, counted in the summary, and until now unlisted — and
    it is listed from here as `on-site` · `submission_missing`, so the owner can see it and
    delete it. The dedupe key is the submission id, never the `source` tag alone."""
    binding = reviews_binding(site, feed_name)
    rows: list[ReviewRow] = []
    for rec in binding.records:
        item = ReviewItem.model_validate(rec)
        on_site = item.source == ON_SITE_SOURCE
        if on_site and item.id in listed:
            continue
        rows.append(
            ReviewRow(
                id=item.id,
                kind="on-site" if on_site else "imported",
                feed_name=feed_name,
                author_name=item.author_name,
                rating=item.rating,
                text=item.text,
                at=item.published_at,
                status="approved" if on_site else "imported",
                submission_missing=on_site,
                source_url=item.source_url,
                image_url=item.image_url,
            )
        )
    return rows


def _on_site_row(row: FeedReviewSubmission) -> ReviewRow:
    return ReviewRow(
        id=str(row.id),
        kind="on-site",
        feed_name=row.feed_name,
        author_name=row.author_name,
        rating=row.rating,
        text=row.text,
        at=row.submitted_at,
        status=cast(SubmissionStatus, row.status),  # the column's CHECK is this Literal
        decided_at=row.decided_at,
        decided_by=row.decided_by,
        decision_note=row.decision_note,
    )


async def dataset_for_page(
    session: AsyncSession, *, site: SiteSettings, page: Page, limit: int
) -> tuple[list[ReviewRow], bool]:
    """The page's whole review dataset (ECOM-REV-02): its submissions in every state, plus
    the imported records of every reviews feed it places. Newest first by `at`, bounded.

    Returns the rows and whether `site.feeds` was CHANGED and needs committing: a record
    stored without an `id` (anything imported before migration 0050, or a store the
    migration never reached) is stamped here, the same rule as the migration, and saved —
    because an id the read invented and never kept is an identity the delete can never
    find. Once, then never again for that record."""
    stamped_feeds, stamped = stamp_record_ids(list(site.feeds or []))
    if stamped:
        site.feeds = stamped_feeds
    subs = (
        await session.execute(
            select(FeedReviewSubmission)
            .where(FeedReviewSubmission.page_id == page.id)
            .order_by(FeedReviewSubmission.submitted_at.desc())
        )
    ).scalars()
    rows = [_on_site_row(r) for r in subs]
    # The dedupe set is EVERY submission the placed feeds have — on any page, not just this
    # one (Cesar's cold read, 2026-09-21). A reviews feed is a site-level binding two products
    # may share: a review approved on product A lives in the feed with A's submission id; from
    # B's Reviews tab it must still read as "listed elsewhere", not as an orphan whose delete
    # would take the record path and strand A's row.
    feeds = list(placed_reviews_feeds(site, page))
    known = (
        set(
            (
                await session.execute(
                    select(FeedReviewSubmission.id).where(FeedReviewSubmission.feed_name.in_(feeds))
                )
            ).scalars()
        )
        if feeds
        else set()
    )
    listed = {str(i) for i in known}
    for feed_name in feeds:
        rows.extend(_feed_rows(site, feed_name, listed))

    def _key(r: ReviewRow) -> datetime:
        # SQLite hands a naive datetime back; the feed's are aware. Compare on one footing.
        return r.at if r.at.tzinfo else r.at.replace(tzinfo=UTC)

    rows.sort(key=_key, reverse=True)
    return rows[:limit], stamped > 0


def remove_record_by_id(site: SiteSettings, page: Page, record_id: str) -> tuple[str, bool] | None:
    """Delete of a feed RECORD by id (ECOM-REV-02): an imported review, or an on-site one
    whose submission row is gone (BACKLOG-0185 — the route tries the submissions path
    first, so a record reached here has no row). Find it across the reviews feeds this
    page places, remove it, unfold the declared summary by its rating — it was counted in
    the declared N, so it leaves the way an approved one does. Returns the feed it left and
    whether it was on-site, or None when no placed feed carries the id."""
    for feed_name in placed_reviews_feeds(site, page):
        index, binding = _reviews_binding_or_422(site, feed_name)
        hit = next((r for r in binding.records if str(r.get("id")) == record_id), None)
        if hit is None:
            continue
        kept = [r for r in binding.records if str(r.get("id")) != record_id]
        item = ReviewItem.model_validate(hit)
        rating = item.rating
        meta = binding.meta
        if meta is not None and meta.rating_summary is not None:
            meta = meta.model_copy(
                update={"rating_summary": unfold_from_declared(meta.rating_summary, rating)}
            )
        updated = binding.model_copy(update={"records": kept, "meta": meta})
        validated = validate_feed_binding(updated.model_dump(mode="json"))
        feeds = list(site.feeds or [])
        feeds[index] = validated.model_dump(mode="json")
        site.feeds = feeds
        return feed_name, item.source == ON_SITE_SOURCE
    return None


async def pending_counts(session: AsyncSession) -> dict[str, int]:
    """feed_name → pending count, for the Feeds tab's **Pending (n)**."""
    rows = await session.execute(
        select(FeedReviewSubmission.feed_name, func.count())
        .where(FeedReviewSubmission.status == "pending")
        .group_by(FeedReviewSubmission.feed_name)
    )
    return {name: int(count) for name, count in rows.all()}


async def submission_or_404(
    session: AsyncSession, submission_id: uuid.UUID
) -> FeedReviewSubmission:
    row = (
        await session.execute(
            select(FeedReviewSubmission).where(FeedReviewSubmission.id == submission_id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise AppError("NOT_FOUND", status=404)
    return row
