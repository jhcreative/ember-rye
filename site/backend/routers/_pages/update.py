"""The shared update and delete cores behind the per-address PUT and DELETE routes, with the
tier checks they apply (SEC-01's stored-state half, the published_at and byline gates).

Moved verbatim out of `routers/pages.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import status
from pydantic import TypeAdapter
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import ROLES_EDITOR_TIER
from core.errors import AppError
from core.pages import is_generated_post_slug
from core.post_slug import derive_first_publish_slug, slug_taken_in_group
from models import Page, page_tags
from routers._pages._common import (
    MAX_PILLARS,
    _block_adapter,
    _pillar_count,
    _pillar_limit_error,
    _raise_422,
    _require_installed_module,
    _require_known_module_feeds,
    _require_module_unmounted,
)
from routers._pages.resolution import (
    _clean_byline,
    _clean_og_title,
    _is_module_pillar,
    _is_pillar,
    _reconcile_tags,
    _resolve_parent_id,
)
from schemas.blocks import first_incomplete_section_index
from schemas.hero import HeroText, hero_text_is_complete, prune_hero_text
from schemas.pages import PageUpdate

_log = logging.getLogger(__name__)
_DATETIME: TypeAdapter[datetime] = TypeAdapter(datetime)


def _require_code_page_tier(page: Page, claims: dict[str, Any]) -> None:
    """403 unless `claims` may write a page whose STORED content_mode is 'code' (SEC-01).

    The stored-state half of the raw-code gate. The router-level dependency
    (`core.content_privilege.enforce_content_privilege`) judges what the PAYLOAD
    presents; it cannot see what the row already holds. This closes that gap: a
    code-mode page's entire content surface is raw code, so writing it at all is an
    editor-tier act — even when the buffers on this particular request happen to be
    empty and the payload therefore demands nothing.

    Why this is the ruling (the "author PUTs a page that already has editor-set
    buffers" question, SEC-01):

      - Rejecting only a CHANGED buffer would make a security decision depend on a
        string comparison across whitespace, unicode, line endings, JSON escaping,
        and a Postgres round-trip. Every one of those normalizations is a potential
        bypass, and a comparison bug here is an escalation bug.
      - Silently stripping the buffers from an under-privileged write would return
        200 for content we discarded — dishonest (PQ-5), and it would hide an
        attempt from anyone reading the logs.
      - So: an `author` may not write a code-mode page at all. Loudly, with a code
        the editor can render as "this page is Code mode — ask an editor."

    How an `author` ends up owning one (new pages default to 'blocks', and they
    cannot create 'code'): an editor switched their page to Code mode, the row
    pre-dates the role model, or — the case that matters — an editor was DEMOTED to
    author. A demotion must actually reduce privilege; if it didn't, the tier would
    be advisory.

    Scoped to UPDATE only, deliberately. DELETE stays on `require_page_owner`
    alone: removing a page they own injects nothing and authors nothing, and
    blocking it would strand the page with no self-service remedy.
    """
    if page.content_mode == "code" and claims.get("role") not in ROLES_EDITOR_TIER:
        raise AppError(
            "CONTENT_PRIVILEGE",
            status=status.HTTP_403_FORBIDDEN,
            message=(
                "This page is in Code mode, whose content is raw HTML/JS/SCSS. "
                "Editing it requires the editor role."
            ),
        )


def _require_editor_for_explicit_published_at(claims: dict[str, Any]) -> None:
    """403 CONTENT_PRIVILEGE unless `claims` is editor-tier — gate on an EXPLICIT
    `published_at` write (BLOG-06, AC-06.04).

    What this defends against: an `author`-tier operator setting, backdating, or
    clearing `published_at` on a post — including their OWN. Both write routes admit
    `author` (create is `require_user`; the per-page PUT gets the ownership carve-out,
    ADR-0027), so an author reaches this code. `published_at` is the durable signal
    every feed and post card reads: it drives newest-first ordering AND the visible
    date on each card. Letting an author choose it arbitrarily lets them forge a post's
    apparent publication date — jump the feed order, antedate a post to look
    long-established, or wipe the date entirely. Curating the publication timeline is an
    editorial act, reserved to editor-tier (agency/admin/editor).

    Only the EXPLICIT operator-provided value is gated here. The auto-set-on-first-
    publish path (draft→published stamping `now()`) stays open to any authenticated
    writer — it writes the server clock, not an operator-chosen value, so it cannot be
    forged. Mirrors the `_require_code_page_tier` CONTENT_PRIVILEGE idiom above.
    """
    if claims.get("role") not in ROLES_EDITOR_TIER:
        raise AppError(
            "CONTENT_PRIVILEGE",
            status=status.HTTP_403_FORBIDDEN,
            message=(
                "Setting an explicit publication date (published_at) requires the "
                "editor role. Publishing a post stamps the date automatically."
            ),
        )


# BACKLOG-0454 AC-4, capped by the INSTANT (cold review, 2026-10-22). How far ahead of the clock an
# explicit `published_at` may be: UTC+14 (Kiribati) is the earliest zone, so 14 hours is "now,
# somewhere on Earth" and no further.
_MAX_LEAD = timedelta(hours=14)
# The Workbench field's own value is a day at 12:00:00 UTC (AC-3), which for an editor east of
# UTC+2 in their morning is MORE than 14 hours ahead (UTC+11 at local midnight: 23 hours). It is
# accepted while that day is today somewhere in AC-3's range, UTC−11 to UTC+11.
_EASTERNMOST_SERVED = timedelta(hours=11)


def _refuse_future_published_at(value: datetime | None, *, now: datetime | None = None) -> None:
    """422 PUBLISHED_AT_IN_FUTURE when an explicit `published_at` is in the future (BACKLOG-0454
    AC-4).

    What this defends against: a post dated in the future sorts above every real post in the
    blog index, the RSS feed and the sitemap, and tells readers and crawlers it was published at a
    time that has not happened. Scheduling (a future date that publishes itself) is a different
    feature, and this field must not pass for it.

    The rule, two parts:
      - Any instant may be at most 14 hours ahead (`_MAX_LEAD`): it is then already "now" at
        UTC+14. The first cut compared calendar DAYS at UTC+14, which let an API caller set an
        instant ~38 hours ahead between 10:00 and 23:59 UTC.
      - The Workbench's value, a day at exactly 12:00:00 UTC, is accepted while that day is not
        after today at UTC+11. So every editor from UTC−11 to UTC+11 can choose their own today
        (at most 23 hours ahead, at UTC+11's midnight), and nothing later.

    The edge this leaves, on purpose: noon UTC reads as the NEXT day at UTC+12/+13 (and +14), so
    the Workbench's day convention does not serve editors there anyway (AC-3's range stops at
    +11). An editor there choosing their own today is refused only in its first hours, while noon
    UTC is still more than 14 hours ahead and it is not yet that day at UTC+11: local 00:00–01:00
    at UTC+12, 00:00–02:00 at UTC+13 and 00:00–03:00 at UTC+14 (second cold review #6; the old
    wording here said "before their local noon", which was wrong). The Workbench field refuses in
    the same window, in the same words (`apiRefusesDay` in published-date.ts). A value with no
    zone is read as UTC, as the column stores it.
    `now` is the clock, a parameter so the edges are testable exactly.
    """
    if value is None:
        return
    clock = now or datetime.now(UTC)
    when = (value if value.tzinfo else value.replace(tzinfo=UTC)).astimezone(UTC)
    if when <= clock + _MAX_LEAD:
        return
    workbench_day = (when.hour, when.minute, when.second, when.microsecond) == (12, 0, 0, 0)
    if workbench_day and when.date() <= (clock + _EASTERNMOST_SERVED).date():
        return
    raise AppError("PUBLISHED_AT_IN_FUTURE", status=status.HTTP_422_UNPROCESSABLE_CONTENT)


def _require_editor_for_byline(claims: dict[str, Any]) -> None:
    """403 CONTENT_PRIVILEGE unless `claims` is editor-tier — gate on CHANGING a byline.

    What this defends against: an `author`-tier account (the podcast pipeline's credential,
    a guest writer) publishing its post under someone else's name — "Heather Reilly
    Hiemstra", a doctor, a guest. The byline is what `BlogPosting.author` asserts to every
    crawler; choosing it is editorial, like `published_at` above. An author's own posts
    still carry the author's own name without any write (resolution step 2 in
    `_byline_of`).
    """
    if claims.get("role") not in ROLES_EDITOR_TIER:
        raise AppError(
            "CONTENT_PRIVILEGE",
            status=status.HTTP_403_FORBIDDEN,
            message="Changing a page's byline requires the editor role.",
        )


def _as_utc(moment: datetime) -> datetime:
    """The same instant, timezone-aware. SQLite hands `updated_at` back naive (it stores no
    zone) while Postgres hands it back aware; a client may echo either shape, or re-serialise
    it with an offset. Naive means UTC here: that is what both the trigger and the ORM stamp."""
    return moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)


async def _require_current_base(session: AsyncSession, page: Page, body: PageUpdate) -> None:
    """409 PAGE_CHANGED unless the write is based on the stored version (BACKLOG-0456 AC-1).

    What this defends against: a write that was composed against an OLDER copy of the page
    replacing the newer one whole. A page PUT carries the full `blocks` list, so "last write
    wins" is not a merge, it is a delete of everything the other writer added. On RSB
    (2026-10-22) a Workbench tab loaded before a scripted write saved its one-block gallery
    over twelve blocks, under a 200, and nobody was told.

    The stored `updated_at` is re-read under `FOR UPDATE` before comparing. Without the row
    lock two writers holding the same base could both pass the check and the second would
    still silently win (check-then-write race); with it, the second waits for the first to
    commit, then sees the moved stamp and is refused. SQLite has no row locks and SQLAlchemy
    renders nothing there; Postgres is where it matters.

    No base is not refused: every script written before v1.1.3 sends none, and refusing them
    would break restores and content loops on the client sites (AC-4 updates them on their
    own lanes). It is logged, so the remaining unguarded writers can be found. The base is a
    comparator only: a client that lies about it bypasses its OWN protection, nothing else,
    which is no more than omitting it already allows. Runs after the tier check, so a caller
    who may not write the page learns nothing from the answer.
    """
    if body.base_updated_at is None:
        # Slug and role only: the login email (`sub`) is PII and stays out of the log (SEC-04).
        _log.warning(
            "page PUT without base_updated_at: slug=%s (unguarded, last write wins; "
            "BACKLOG-0456 AC-1)",
            page.slug,
        )
        return
    await session.refresh(page, attribute_names=["updated_at"], with_for_update=True)
    if _as_utc(body.base_updated_at) != _as_utc(page.updated_at):
        raise AppError(
            "PAGE_CHANGED",
            status=status.HTTP_409_CONFLICT,
            # Serialised by the same pydantic rule PageRead uses, so the string is byte-equal
            # to what a GET of the page returns (isoformat() writes "+00:00" where pydantic
            # writes "Z", and the Workbench compares the strings it was given).
            details={"current_updated_at": _DATETIME.dump_python(page.updated_at, mode="json")},
        )


def _signup_lists(blocks: list[Any]) -> set[str]:
    """The `list_ref` values the Signup blocks in `blocks` carry (BACKLOG-0429), as a set.

    Takes stored dicts or parsed blocks alike: the stored page is jsonb dicts, the request is
    validated `SignupBlock`s (already trimmed and blank-to-absent by its validator), and both
    spell the same value the same way once stored.
    """
    found: set[str] = set()
    for block in blocks:
        kind = block.get("type") if isinstance(block, dict) else getattr(block, "type", None)
        ref = block.get("list_ref") if isinstance(block, dict) else getattr(block, "list_ref", None)
        if kind == "signup" and isinstance(ref, str) and ref:
            found.add(ref)
    return found


def _require_editor_for_new_signup_list(
    page: Page, body: PageUpdate, claims: dict[str, Any]
) -> None:
    """403 CONTENT_PRIVILEGE unless `claims` is editor-tier, when the request gives a Signup
    block a list the STORED page does not already carry (BACKLOG-0441).

    What this defends against (Orly, v1.1.1 reviews, Medium-2): `list_ref` routes a public
    signup form's addresses to a list of the site's own provider account (a Kit form, a Mailchimp
    audience), read off the stored block by the email module. Any list the site's API key
    reaches is a valid target. Open to every role that may edit a page, an `author` (a guest
    writer, the podcast pipeline's credential) could point the wholesale page's form at a list
    of their choosing: subscribe the site's visitors to a list they were not offered, or route a
    form's signups away from the list the business set. Choosing where a public form's
    subscribers go is an editorial act, like the byline and `published_at` above.

    The shape is GATE-ON-CHANGE, not gate-on-presence, and it reads the stored page. A
    presence gate would lock an author out of every page that carries a list, since the editor
    round-trips the whole stack on each save. So an author may keep, move, copy or remove a
    signup block that has one, and may clear a block back to the site's list (absent).
    Clearing grants nothing: the site's list is where every new signup block goes anyway, and
    an author may always delete the block and add a fresh one.

    HOW BLOCKS ARE MATCHED ACROSS A REORDER: they are not, deliberately. A block has no
    identity of its own in `blocks[]`: an index changes on every insert or move, and there is
    no stable id to join on, so joining by index would read a plain move as a change and 403
    it. So the rule is about VALUES, as Orly wrote it: every list the request names must
    already be stored somewhere on this page. A set, not a multiset: a second block on a list
    this page already uses names no new destination, so copying a block is allowed. The one
    thing values cannot see is two signup blocks trading their (stored) lists; that is
    accepted, because both destinations are ones an editor already chose for this page.
    Comparison is exact, so a re-cased id is refused as a change, though the email module's
    `normalize_list_ref` lower-cases it before the provider sees it (the same list). That only
    makes the refusal stricter than it needs to be, which is the safe side for this gate.
    """
    if claims.get("role") in ROLES_EDITOR_TIER or body.blocks is None:
        return
    new_lists = _signup_lists(list(body.blocks)) - _signup_lists(list(page.blocks or []))
    if new_lists:
        raise AppError(
            "CONTENT_PRIVILEGE",
            status=status.HTTP_403_FORBIDDEN,
            message=(
                "Setting or changing a signup block's list requires the editor role. "
                "You can keep, move or remove a signup block that already has one."
            ),
        )


async def _apply_update(
    session: AsyncSession, page: Page, body: PageUpdate, *, claims: dict[str, Any]
) -> Page:
    """Apply a PageUpdate to a resolved row (title + buffers, optional reparent).

    Reparenting (UPM-01) is applied only if `parent_slug` was present in the
    request body — `model_fields_set` distinguishes "omitted (leave parent)" from
    "explicit null (promote to top-level)". Reparent enforces, at the app layer:
      - the new parent (if any) is a top-level page (via _resolve_parent_id → 422);
      - this page has no children when being given a parent (a pillar can't become
        a child — the DB trigger is the prod backstop, this is the friendly 422);
      - the slug stays unique within the destination group.

    Status (the Publish/Unpublish path) is applied only when a value is sent — a
    plain Save omits it and the status is left unchanged (edit-in-place). The home
    row cannot be set to 'draft' (a draft home = no site root) → 422. Every save
    stamps `last_edited_by` with the saving operator (the create-time `author`
    is never rewritten here).

    SEC-01: this is the ONE shared write core both PUT routes funnel through, so
    the stored-state tier check lives here — a future update route cannot reach the
    buffers without passing it. The payload-side check is the router-level
    dependency; see `core/content_privilege.py`.
    """
    _require_code_page_tier(page, claims)
    # BACKLOG-0441 — judged against the STORED blocks, so it runs before `page.blocks` is
    # reassigned below.
    _require_editor_for_new_signup_list(page, body, claims)
    # BACKLOG-0456 AC-1 — before ANY field is touched: a refused write must write nothing.
    await _require_current_base(session, page, body)
    # BACKLOG-0253 — set by the status block below on a page's FIRST publish only.
    first_publish = False

    page.title = body.title
    page.js = body.js
    page.scss = body.scss
    page.last_edited_by = claims.get("sub")

    # ── Content-mode / Blocks exclusivity (BLOCKS-01 / ADR-0023 Decision 4, AC-7) ──
    #
    # The page is EITHER the html buffer (Code mode) OR the ordered blocks[] (Blocks
    # mode) — never both authoritative. This block enforces, AT THE EDGE, that the
    # contract cannot lie about which surface the operator's edits land in.
    #
    # `effective_mode` is the mode AFTER this request (the body's content_mode if
    # present, else the page's current mode). `switching_to_blocks` is the Code→Blocks
    # flip on this very request.
    mode_in_body = "content_mode" in body.model_fields_set and body.content_mode is not None
    effective_mode = body.content_mode if mode_in_body else page.content_mode
    switching_to_blocks = (
        mode_in_body and body.content_mode == "blocks" and page.content_mode != "blocks"
    )

    if effective_mode == "blocks":
        # In Blocks mode, `html` is the SYSTEM-COMPILED render cache, never client
        # source. A PUT that presents a non-empty `html` as source is incoherent —
        # the operator's prose edits belong in `blocks`, not the buffer. Reject so the
        # contract cannot silently accept edits into the wrong surface (PQ-5). The
        # exception is the Code→Blocks switch itself (OQ-1 (a), John 2026-06-22): the
        # switch RETAINS the existing html as a recoverable artifact, so a non-empty
        # html riding the switch request is the artifact being preserved, not source.
        if not switching_to_blocks and body.html.strip():
            _raise_422()
        if switching_to_blocks:
            # OQ-1 (a): the switch does NOT auto-import the old html into blocks (no
            # HTML parser, non-lossy) — the existing html is KEPT on the row as a
            # recoverable artifact (flip back to recover it). But the operator may
            # author blocks IN THE SAME editing session that flips the mode: the editor
            # flips content_mode→'blocks' and saves the authored stack together on
            # navigate (BLOCKS-03). So apply `body.blocks` when the operator supplied
            # them; only start empty when the switch carries no authored stack. The old
            # bug here unconditionally zeroed blocks, discarding the very content the
            # author just typed (the BLOCKS-03 instance truth-pass round-trip failure).
            page.blocks = (
                [_block_adapter.dump_python(b, mode="json") for b in body.blocks]
                if body.blocks
                else []
            )
            # Retain the page's existing compiled/authored html; do NOT overwrite it
            # with the body's html (which on a switch is the old buffer round-tripped).
        else:
            # Already in Blocks mode: html stays as the system render cache (untouched
            # here — BLOCKS-02 writes it). Apply a `blocks` reconcile when present.
            if body.blocks is not None:
                page.blocks = [_block_adapter.dump_python(b, mode="json") for b in body.blocks]
    else:
        # Code mode. The html buffer is authoritative (today's behavior) — apply it.
        # `blocks` MUST be empty in Code mode: a PUT that presents a non-empty blocks
        # while in (or switching to) Code mode is incoherent — reject (AC-7). Switching
        # Blocks→Code leaves the last compiled html as the now-authoritative buffer
        # (the honest degrade, mirroring the downgrade posture) and clears blocks.
        page.html = body.html
        if body.blocks:
            _raise_422()  # non-empty blocks presented for a Code-mode page
        if "content_mode" in body.model_fields_set and page.content_mode == "blocks":
            # Explicit Blocks→Code switch: clear the (now non-authoritative) stack.
            page.blocks = []
        elif body.blocks is not None:
            page.blocks = []  # explicit [] reconcile in Code mode

    if mode_in_body and body.content_mode is not None:
        page.content_mode = body.content_mode

    # Hero composition (HERO-01 + HERO-02) — applied HERE, before the status transition,
    # and the position is load-bearing. The publish gate below reads `page.hero_layout`
    # and `page.hero_text`; assigning them after it would judge the page's PREVIOUS hero
    # and reject the ordinary editing act of filling a hero and publishing in one save
    # (the editor's save-on-navigate does exactly that). This mirrors `blocks`, which is
    # reconciled above the same gate for the same reason.
    #
    # hero_layout is NOT NULL → only assign a real value; hero_media_id is nullable → an
    # explicit null clears it.
    if "hero_layout" in body.model_fields_set and body.hero_layout is not None:
        page.hero_layout = body.hero_layout
    if "hero_media_id" in body.model_fields_set:
        page.hero_media_id = body.hero_media_id
    # Hero focal point (D-08) — nullable fractions; an explicit null clears (reverts to
    # auto-centre), mirroring hero_media_id's clear-on-null semantics.
    if "hero_focal_x" in body.model_fields_set:
        page.hero_focal_x = body.hero_focal_x
    if "hero_focal_y" in body.model_fields_set:
        page.hero_focal_y = body.hero_focal_y
    # Hero Text composition (HERO-02) — present-in-body gates the write; an explicit null
    # clears, and so does an all-blank composition (pruned to None, PQ-21). Deliberately
    # NOT cleared when hero_layout switches away from 'text_hero': switching back must
    # reuse the copy, the same rule hero_media_id follows (PP-8, never a destructive flip).
    if "hero_text" in body.model_fields_set:
        pruned = prune_hero_text(body.hero_text)
        page.hero_text = pruned.model_dump(mode="json") if pruned else None
    # Page-level structured data (BACKLOG-0149) — present-in-body gates the write; an
    # explicit null clears.
    if "structured_data" in body.model_fields_set:
        page.structured_data = (
            body.structured_data.model_dump(mode="json") if body.structured_data else None
        )

    # Status transition. A null/omitted status leaves it unchanged; only an
    # explicit 'draft'/'published' applies. Home stays published.
    if body.status is not None:
        if page.is_home and body.status == "draft":
            _raise_422()  # home is always published — it cannot be unpublished
        # Publish gate (BLOCKS-01 / ADR-0023 OQ-3, AC-8): the status→published
        # transition is the hard Section contract. A Blocks-mode page whose stack
        # contains a Section lacking ≥1 h2 or ≥1 non-empty p is rejected 422 — `save`/
        # `draft` stays permissive (the just-created empty Section authors freely).
        # Evaluated against the page's FINAL block state (post-reconcile above).
        if body.status == "published" and page.content_mode == "blocks":
            stack = [_block_adapter.validate_python(b) for b in (page.blocks or [])]
            bad_index = first_incomplete_section_index(stack)
            if bad_index is not None:
                raise AppError(
                    "SECTION_INCOMPLETE",
                    status=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    message=(
                        f"block {bad_index}: a Section must have at least one non-empty "
                        "paragraph, list item or subheading (or a complete CTA) before publishing"
                    ),
                )
        # Hero Text publish gate (HERO-02, John req 4: "requires one of the four/five").
        # Same altitude as the Section contract above — permissive at save, hard at the
        # publish transition — and evaluated against the page's FINAL hero state, so a
        # single PUT that both fills the hero and publishes is judged on what it wrote.
        # A text_hero page with nothing in it renders a full-viewport takeover the
        # visitor sees as empty, which is precisely the dishonest surface PQ-5 forbids.
        # Layout-scoped: a page carrying leftover hero copy under another layout is not
        # rendering it, so it is not a reason to refuse the publish.
        if body.status == "published" and page.hero_layout in ("text_hero", "text_banner"):
            hero = HeroText.model_validate(page.hero_text) if page.hero_text else None
            if not hero_text_is_complete(hero):
                raise AppError(
                    "HERO_TEXT_INCOMPLETE",
                    status=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    message=(
                        "a Hero Text page needs at least one of headline, eyebrow, body, "
                        "CTA or code before publishing"
                    ),
                )
        page.status = body.status
        # published_at set-on-first-publish (BLOG-06, AC-06.02). A draft→published
        # transition with a still-null published_at stamps the server clock. A
        # republish (status→published while published_at is already non-null, e.g.
        # after an unpublish/republish) does NOT overwrite it — the first-publish
        # date is the durable signal feeds order by. AC-06.03 (immune to content
        # edits) falls out for free: a plain Save omits status, so this block and
        # published_at are never touched.
        if body.status == "published" and page.published_at is None:
            page.published_at = datetime.now(UTC)
        # BACKLOG-0259 — "first" is the server's own record, never the editable date above.
        # Keying on `published_at is None` got both directions wrong: an editor who backdated
        # a draft made its first publish look like a republish (the post went public at its
        # placeholder), and one who cleared the date on a public post made the next publish
        # look like a first one (its public address moved, with no 301).
        if body.status == "published" and page.first_published_at is None:
            first_publish = True
            page.first_published_at = datetime.now(UTC)
    # published_at editor-settable override (BLOG-06, AC-06.04). Applied only when the
    # field is present in the body (`model_fields_set`) so a round-trip GET→modify→PUT
    # that omits it leaves the stored value untouched — the same lenient idiom as the
    # fields below. An explicit value backdates (overriding any auto-set above); an
    # explicit null clears it. Setting/clearing published_at explicitly is EDITOR-TIER
    # (AC-06.04): this route admits `author` via the per-page ownership carve-out
    # (ADR-0027), so gate it here — an author must not forge, backdate, or wipe their
    # own post's publication date. `model_fields_set` fires the gate on any explicit
    # write (a set value OR an explicit null), never on omission. The
    # auto-set-on-first-publish above stays open to any writer (server clock).
    if "published_at" in body.model_fields_set:
        _require_editor_for_explicit_published_at(claims)
        _refuse_future_published_at(body.published_at)
        page.published_at = body.published_at
    # Byline (BACKLOG-0209). Applied only when present. CHANGING it is editor-tier: an
    # author owns its page but does not choose the public name it is published under — a
    # byline is an attribution claim a reader and a search engine take at face value, the
    # same editorial act `published_at` is. Sending the STORED value back is accepted, so
    # a GET → PUT round trip by an author never 403s on a field it did not touch.
    if "byline" in body.model_fields_set:
        new_byline = _clean_byline(body.byline)
        if new_byline != page.byline:
            _require_editor_for_byline(claims)
            page.byline = new_byline
    # Feed bindings reconcile to the exact set when present (None = leave
    # unchanged, [] = clear) — same semantics as tag_slugs below.
    if body.feeds is not None:
        _require_known_module_feeds(body.feeds)
        # `created_at` is the site registry's server stamp (BACKLOG-0301); a page binding
        # has no registry to date it, so a client-sent one is dropped rather than stored.
        page.feeds = [fb.model_dump(mode="json", exclude={"created_at"}) for fb in body.feeds]
    # Gallery bindings reconcile to the exact set when present (None = leave
    # unchanged, [] = clear) — same semantics as feeds above (GALLERY-01).
    if body.galleries is not None:
        page.galleries = [
            gb.model_dump(mode="json", exclude={"created_at"}) for gb in body.galleries
        ]
    # Template choice + AEO phrase (EDITOR-2P). Only applied when present in the
    # body (`model_fields_set`) so a partial round-trip GET → modify → PUT that
    # omits them leaves the stored values untouched — same lenient idiom as the
    # fields above. `layout` is independent of `parent_id`; assigning it does not
    # touch the hierarchy.
    # Page mode (ADR-0029). Applied only when present. The schema's coupling
    # validator guarantees within-body consistency when page_mode is sent; here we
    # resolve the effective (post-update) mode and keep page_mode/module_key coupled
    # on the ORM so the DB CHECK is never tripped, plus require an installed module.
    # The mount is RESOLVED here and ASSIGNED after the reparent below (M-1): whether it
    # is a second top-level mount depends on the final placement, and assigning it now
    # would let the reparent's SELECTs autoflush a duplicate into Postgres's index (0069).
    was_mount = page.module_key if page.parent_id is None else None
    mount: tuple[str, str | None] = (page.page_mode, page.module_key)
    if "page_mode" in body.model_fields_set and body.page_mode is not None:
        if body.page_mode == "module":
            _require_installed_module(body.module_key)
            mount = ("module", body.module_key)
        else:  # 'navigation' — clear the key so the null-coupling holds
            mount = ("navigation", None)
    elif "module_key" in body.model_fields_set:
        # module_key sent without page_mode: only meaningful on an already-'module'
        # page (re-point it). On a 'navigation' page that would break the coupling.
        if page.page_mode != "module":
            _raise_422()
        _require_installed_module(body.module_key)
        mount = ("module", body.module_key)
    # `is not None` matches nav_area below and is load-bearing: `layout` is
    # nullable=False, so an explicit `{"layout": null}` would otherwise write None
    # and 500 on the NOT NULL constraint instead of leaving the layout unchanged,
    # which is what the field's contract promises.
    if "layout" in body.model_fields_set and body.layout is not None:
        page.layout = body.layout
    # nav_area (FOOTERNAV). Capture whether this page is a pillar BEFORE mutating
    # parent_id/nav_area, so the cap guard below can distinguish a transition INTO
    # the pillar set (a real add) from a no-op re-save of an existing pillar.
    was_pillar = (
        page.parent_id is None and page.nav_area == "header" and not page.is_home
    )
    if "nav_area" in body.model_fields_set and body.nav_area is not None:
        page.nav_area = body.nav_area
    # NB: the hero composition is applied EARLIER, above the status transition — its
    # position is load-bearing for the HERO-02 publish gate. See the block there.
    # Card thumbnail (ALBUM-01) — nullable media ref + own focal point; present-in-body
    # gates the write, an explicit null clears (mirrors hero_media_id/focal semantics).
    if "thumbnail_media_id" in body.model_fields_set:
        page.thumbnail_media_id = body.thumbnail_media_id
    if "thumbnail_focal_x" in body.model_fields_set:
        page.thumbnail_focal_x = body.thumbnail_focal_x
    if "thumbnail_focal_y" in body.model_fields_set:
        page.thumbnail_focal_y = body.thumbnail_focal_y
    if "search_phrase" in body.model_fields_set:
        page.search_phrase = body.search_phrase
    if "meta_description" in body.model_fields_set:
        page.meta_description = body.meta_description
    # BACKLOG-0226 — the share title. Applied only when sent, like meta_description.
    if "og_title" in body.model_fields_set:
        page.og_title = _clean_og_title(body.og_title)
    if "subtitle" in body.model_fields_set:
        page.subtitle = body.subtitle
    if "card_aspect" in body.model_fields_set:  # BACKLOG-0499; null returns the cards to 4:3
        page.card_aspect = body.card_aspect

    if "parent_slug" in body.model_fields_set:
        # Reparent (the child-placement path). Each failure raises a SPECIFIC code
        # (BLOG-02b / DOD-5): re-pointing a child off a module pillar like /blog used
        # to fail as the opaque generic VALIDATION_ERROR, which hid the whole broken
        # blog-publish workflow. Resolution accepts a module-mode parent; the ADR-0047
        # §1 refusal of a MOVE onto a module pillar is applied just below (on a real
        # parent change), so re-saving an existing module child keeps working.
        new_parent_id = await _resolve_parent_id(
            session, body.parent_slug, code="UNKNOWN_PARENT"
        )
        if new_parent_id == page.id:
            raise AppError("PARENT_IS_SELF", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
        if new_parent_id is not None:
            # A page with children cannot be demoted into a child (one-level).
            has_children = (
                await session.execute(
                    select(Page.id).where(Page.parent_id == page.id).limit(1)
                )
            ).scalar_one_or_none() is not None
            if has_children:
                raise AppError(
                    "ONE_LEVEL_VIOLATION", status=status.HTTP_422_UNPROCESSABLE_CONTENT
                )
        if await slug_taken_in_group(
            session, new_parent_id, page.slug, exclude_id=page.id
        ):
            raise AppError("DUPLICATE_SLUG", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
        # ADR-0047 §1 backstop (AC-MA1.04): reject MOVING a page onto a module pillar —
        # nothing legitimately reparents onto a module pillar (the console CREATES its
        # items, never reparents plain pages in). Guarded on an actual change
        # (new_parent_id != current) so re-saving an EXISTING module child keeping its
        # own pillar (e.g. a product's own editor save) stays idempotent, not a 422.
        # No opt-in here: unlike create, there is no console reparent path. Generic.
        if new_parent_id != page.parent_id and await _is_module_pillar(
            session, new_parent_id
        ):
            raise AppError(
                "MODULE_PILLAR_PARENT", status=status.HTTP_422_UNPROCESSABLE_CONTENT
            )
        # Same rule as create: a child may only hang off a pillar. Guarded on an actual
        # CHANGE of parent so a page that already sits under a non-pillar (one placed
        # before this rule existed) can still be saved and, crucially, MOVED BACK OUT —
        # a validation that traps a page where it already is fixes nothing.
        if new_parent_id != page.parent_id and not await _is_pillar(
            session, new_parent_id
        ):
            raise AppError(
                "PARENT_NOT_PILLAR", status=status.HTTP_422_UNPROCESSABLE_CONTENT
            )
        page.parent_id = new_parent_id

    # M-1: one top-level mount per module, judged on the final placement and only on a
    # transition into it, so a pillar re-saving itself (or a duplicate a database already
    # holds) never traps its own save.
    if mount[1] != was_mount:
        await _require_module_unmounted(session, mount[1], page.parent_id, exclude_id=page.id)
    page.page_mode, page.module_key = mount

    # BACKLOG-0253 — a post goes public at an address its title describes. `+Post` creates
    # the row before a title exists, as `untitled-post-<suffix>`. On the FIRST publish, and
    # only while the slug is still that untouched placeholder, the slug becomes the title's.
    # Never on a later save: once a page has been public its address is a promise (links,
    # search results), and changing it is a Rename, which leaves a 301. An author who set
    # the slug themselves never matches the placeholder, so their choice is never overridden.
    # Placed after reparent so uniqueness is judged in the page's final sibling group.
    if first_publish and is_generated_post_slug(page.slug):
        await derive_first_publish_slug(session, page)

    # Pillar-cap guard (FOOTERNAV, generalised from the old child→top-level check).
    # After parent_id and nav_area are both resolved, a page is a pillar iff it is
    # top-level AND nav_area='header' AND not home. Enforce the cap only on a
    # TRANSITION into the pillar set (was_pillar False → now a pillar): a child
    # promoted to top-level, OR a footer/private page flipped to header. A page
    # already a pillar is already counted, so re-saving it needs no check.
    now_pillar = (
        page.parent_id is None and page.nav_area == "header" and not page.is_home
    )
    # EXCLUDE THIS PAGE FROM ITS OWN CAP CHECK. `page.nav_area` is already "header" on
    # the ORM object by now, and the SELECT inside `_pillar_count` autoflushes it — so
    # counting without the exclusion counts the candidate and caps the site at four.
    if (
        now_pillar
        and not was_pillar
        and await _pillar_count(session, exclude_id=page.id) >= MAX_PILLARS
    ):
        raise await _pillar_limit_error(session, exclude_id=page.id)

    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        _raise_422()
    await session.refresh(page)
    # Tag reconciliation (UPM-02). `[]` clears; `None` (omitted or null) leaves
    # the existing tags untouched — the clear signal is an explicit empty list.
    if body.tag_slugs is not None:
        await _reconcile_tags(session, page.id, body.tag_slugs)
    return page


async def _do_delete(session: AsyncSession, page: Page) -> None:
    """Delete a resolved row. Rejects the home page and pillars-with-children.

    409 HOME_PAGE_PROTECTED on the home row (defense-in-depth on the partial home
    index). 409 HAS_CHILDREN if the row still has children — deletion is never a
    silent cascade (PQ-5); the operator moves/removes children first. The FK's
    ON DELETE RESTRICT is the DB backstop for the same rule.
    """
    if page.is_home:
        raise AppError("HOME_PAGE_PROTECTED", status=status.HTTP_409_CONFLICT)
    has_children = (
        await session.execute(
            select(Page.id).where(Page.parent_id == page.id).limit(1)
        )
    ).scalar_one_or_none() is not None
    if has_children:
        raise AppError("HAS_CHILDREN", status=status.HTTP_409_CONFLICT)
    # Clear the page's tag associations explicitly before deleting it. On Postgres
    # the page_tags FK is ON DELETE CASCADE, but SQLite does not enforce FKs by
    # default — so the explicit cleanup keeps both paths honest and consistent with
    # the tag-delete endpoint (review finding, Cesar, 2026-06-02).
    await session.execute(delete(page_tags).where(page_tags.c.page_id == page.id))
    await session.delete(page)
