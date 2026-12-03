"""Two record tables the importer writes after pages: the review inbox and the audit trail.

Split out of `importer.py` (source-length review limit, BACKLOG-0233) when BACKLOG-0312 added
the audit trail: the importer was already past the limit, and the limit is not raised to fit a
feature (the v1.0.0 Providers split, C27, is the precedent). Both run inside the importer's
transaction, after pages are flushed, and both write their counts into the same `written` map.
"""

from __future__ import annotations

import sys
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.canonical import decanon_row
from models.audit_log import AuditLog
from models.feed_review_submission import FeedReviewSubmission
from schemas.site_settings import (
    HERO_SCRIM_STRENGTH_MAX,
    HERO_SCRIM_STRENGTH_MIN,
    WORDMARK_TRACKING_MAX,
    WORDMARK_TRACKING_MIN,
)


def import_review_submissions(
    session: AsyncSession,
    content: dict[str, Any],
    page_ids: set[str],
    written: dict[str, int],
) -> None:
    """BACKLOG-0182 — the review inbox, AFTER pages (its rows point at them).

    A submission whose page is not in the export is REPORTED and skipped, never a silent FK
    error and never a silent drop: the export was made from a consistent instance, so an orphan
    here is a fact about the source worth reading. `absent in source` when the key is missing —
    an export from before this table travelled — as distinct from "zero rows".
    """
    if "feed_review_submissions" not in content:
        written["feed_review_submissions: absent in source"] = 0
        return
    submissions = content.get("feed_review_submissions") or []
    orphans = [r for r in submissions if r.get("page_id") not in page_ids]
    for row in submissions:
        if row.get("page_id") in page_ids:
            session.add(FeedReviewSubmission(**decanon_row(row, FeedReviewSubmission)))
    written["feed_review_submissions"] = len(submissions) - len(orphans)
    for row in orphans:
        print(
            f"  NOTE: review submission {row.get('id')} points at page {row.get('page_id')}, "
            "which is not in this export — not imported.",
            file=sys.stderr,
        )


async def merge_audit_log(
    session: AsyncSession,
    content: dict[str, Any],
    written: dict[str, int],
) -> None:
    """BACKLOG-0312 — the audit trail, MERGED by id, never replaced.

    The trail is append-only (models/audit_log.py). `--replace` clears the content tables, but
    deleting audit rows would erase the target's own record (its first logins, the build that
    made it), and an audit trail a restore can erase is not one. So every source row whose id
    the target lacks is inserted, and every row the target has is kept. Re-importing the same
    export adds nothing. The table is not in the importer's `_DELETE_MODELS`, on purpose.

    Why it travels at all (John, 2026-10-01): a slug-swap deploy builds every new instance from
    an export, so the live site's trail started empty at each deploy, and ADR-0110's fallback for
    pre-ecom18 orders had nothing to read. `absent in source` = an export from before 1.0.1,
    distinct from an empty trail.
    """
    if "audit_log" not in content:
        written["audit_log: absent in source"] = 0
        return
    incoming = content.get("audit_log") or []
    have = {str(i).lower() for i in (await session.execute(select(AuditLog.id))).scalars().all()}
    added = 0
    for row in incoming:
        if str(row.get("id", "")).lower() in have:
            continue
        session.add(AuditLog(**decanon_row(row, AuditLog)))
        added += 1
    written["audit_log"] = added
    written["audit_log: already present"] = len(incoming) - added


def clean_wordmark(settings: dict[str, Any]) -> dict[str, Any]:
    """BACKLOG-0101 (Cesar + Orly DOD-3, 2026-10-02): the two wordmark values, checked at the door.

    The API only ever writes `uppercase`/`lowercase` and a tracking within the schema's bounds, but
    an import writes `site_settings` straight from the export. A value outside those shapes (a
    hand-edited export, or one from a later Tailor that adds a case) would import cleanly and then
    make `SiteSettingsRead` raise, so `GET /api/site-settings` (and with it the site chrome on
    every route) would 500. Such a value is cleared to NULL (as typed, the face's own tracking) and
    said, never carried. The frontend re-checks both before its inline <style> regardless.
    """
    out = dict(settings)
    case = out.get("wordmark_case")
    if case not in (None, "uppercase", "lowercase"):
        print(
            f"  NOTE: site_settings.wordmark_case {case!r} is not a known case — cleared.",
            file=sys.stderr,
        )
        out["wordmark_case"] = None
    tracking = out.get("wordmark_tracking_em")
    if tracking is not None and not (
        isinstance(tracking, (int, float))
        and not isinstance(tracking, bool)
        and WORDMARK_TRACKING_MIN <= tracking <= WORDMARK_TRACKING_MAX
    ):
        print(
            f"  NOTE: site_settings.wordmark_tracking_em {tracking!r} is out of range — cleared.",
            file=sys.stderr,
        )
        out["wordmark_tracking_em"] = None
    # BACKLOG-0546 — the hero scrim rides the same door, for the same reason: both values reach
    # SiteSettingsRead and the inline <style>. An unknown one is cleared (today's full wash).
    shape = out.get("hero_scrim_shape")
    if shape not in (None, "full", "gradient"):
        print(
            f"  NOTE: site_settings.hero_scrim_shape {shape!r} is not a known shape — cleared.",
            file=sys.stderr,
        )
        out["hero_scrim_shape"] = None
    strength = out.get("hero_scrim_strength")
    if strength is not None and not (
        isinstance(strength, int)
        and not isinstance(strength, bool)
        and HERO_SCRIM_STRENGTH_MIN <= strength <= HERO_SCRIM_STRENGTH_MAX
    ):
        print(
            f"  NOTE: site_settings.hero_scrim_strength {strength!r} is out of range — cleared.",
            file=sys.stderr,
        )
        out["hero_scrim_strength"] = None
    for key in ("hero_column_title", "drop_cap", "blog_lead_card"):  # 0546, 0549, 0577
        value = out.get(key)
        if value is not None and not isinstance(value, bool):
            print(
                f"  NOTE: site_settings.{key} {value!r} is not a boolean — cleared.",
                file=sys.stderr,
            )
            out[key] = None
    if out.get("heading_align") not in (None, "left"):  # BACKLOG-0554: an enum or nothing
        print(
            f"  NOTE: site_settings.heading_align {out['heading_align']!r} is not known — cleared.",
            file=sys.stderr,
        )
        out["heading_align"] = None
    if out.get("link_color") not in (None, "brand"):  # BACKLOG-0577: an enum or nothing
        print(
            f"  NOTE: site_settings.link_color {out['link_color']!r} is not known — cleared.",
            file=sys.stderr,
        )
        out["link_color"] = None
    return out
