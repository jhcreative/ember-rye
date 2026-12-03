"""Redirect-application core (REDIRECTS-01) — reusable, transaction-agnostic.

Extracted from `routers/redirects.py` (PQ-4 DRY) so a SECOND write path — the
page-rename cascade (RENAME-01, `routers/pages.py`) — can create 301s under the
exact same self/chain/live-page-collision invariants the redirect map's integrity
depends on, without a second implementation of those rules drifting from the first.

Two callers, two failure policies, one classifier:

  - The bulk-upsert importer (`routers/redirects.py`) treats a rejected rule as a
    SKIP — the honest manifest (AC-R1.06) reports it and the rest of the batch
    still lands. Idempotent, importer-friendly.
  - The page-rename cascade (`routers/pages.py`) treats ANY rejected rule as a
    reason to abort the WHOLE rename: a page whose slug changed but is missing a
    redirect for it (or for one of its children) is worse off than before the
    rename (PQ-5) — a stale inbound link now 404s with no honest map entry
    explaining where the content went.

Neither function here commits. The caller's session lifecycle owns that — the
per-request `get_session` commit for the rename path, or the bulk-upsert route's
own explicit `commit()` (it also writes an audit row in the same call, which the
rename path does not need — a slug rename is already audited as an ordinary page
update via `last_edited_by`).
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from models.redirects import Redirect


async def is_live_page_path(session: AsyncSession, path: str) -> bool:
    """True if `path` resolves to an existing page row (AC-R1.03's write-side check).

    Pages exist at exactly two depths (UPM-01's one-level hierarchy): a top-level
    `/slug` (parent_id IS NULL — top-level slugs are unique) and a child
    `/parent/child` (slug unique per sibling group). A deeper path can never be a
    page, so it can never collide. Draft pages count as live here: a draft's path is
    reserved (it 404s publicly today but publishes tomorrow) — shadowing it with a
    redirect would boobytrap the publish.
    """
    segments = [s for s in path.split("/") if s]
    if len(segments) == 1:
        stmt = select(Page.id).where(Page.slug == segments[0], Page.parent_id.is_(None))
    elif len(segments) == 2:
        # Child: slug matches under a TOP-LEVEL parent with the first segment's
        # slug — the same resolution shape the hierarchical GET uses (UPM-01).
        parent_ids = select(Page.id).where(
            Page.slug == segments[0], Page.parent_id.is_(None)
        )
        stmt = select(Page.id).where(
            Page.slug == segments[1], Page.parent_id.in_(parent_ids)
        )
    else:
        return False
    return (await session.execute(stmt.limit(1))).first() is not None


@dataclass(frozen=True)
class RedirectOutcome:
    """One rule's fate — mirrors `RedirectSkipped`'s shape plus the applied case.

    `skip_reason` is `None` for an applied rule (inserted, or updated in place —
    the upsert-replace exemption); otherwise the same reason strings the bulk
    upsert has always reported (`"self-redirect"`, a `"chain: …"` message, or
    `"old_path collides with a live page"`).
    """

    old_path: str
    new_path: str
    skip_reason: str | None


async def apply_redirect_rules(
    session: AsyncSession, rules: list[tuple[str, str]]
) -> list[RedirectOutcome]:
    """Apply each `(old_path, new_path)` pair, in order, under the redirect map's
    invariants — self-redirect, chain (both directions, vs the table AND this
    batch), live-page collision — then upsert (insert, or update-in-place by the
    `old_path` key).

    One read of the existing table up front (the bulk-upsert's own optimization,
    preserved here): the whole map is small even for a large site, and the chain
    check needs set membership over all of it regardless of caller. `rules` is
    assumed already normalized/validated as site paths — the importer's schema
    layer does that for `RedirectRule`; the rename cascade constructs paths
    directly from already-slug-shape-validated segments, which are normalized by
    construction (no trailing slash, always a leading `/`).

    Does not commit — see the module docstring.
    """
    existing = {
        old: new
        for old, new in (
            await session.execute(select(Redirect.old_path, Redirect.new_path))
        ).all()
    }
    existing_new_paths = set(existing.values())

    accepted: dict[str, str] = {}  # old_path -> new_path, this batch
    outcomes: list[RedirectOutcome] = []

    for old, new in rules:
        if old == new:
            outcomes.append(RedirectOutcome(old, new, "self-redirect"))
            continue
        # CHAIN, forward: our destination is itself a redirected path (…→ new → X).
        if new in existing or new in accepted:
            outcomes.append(
                RedirectOutcome(
                    old, new, "chain: new_path is itself a redirected old_path"
                )
            )
            continue
        # CHAIN, backward: some live rule already points AT our old_path.
        pointers_at_old = existing_new_paths | set(accepted.values())
        if old in pointers_at_old:
            outcomes.append(
                RedirectOutcome(
                    old, new, "chain: an existing rule's new_path targets this old_path"
                )
            )
            continue
        if await is_live_page_path(session, old):
            outcomes.append(
                RedirectOutcome(old, new, "old_path collides with a live page")
            )
            continue

        row = (
            await session.execute(select(Redirect).where(Redirect.old_path == old).limit(1))
        ).scalar_one_or_none()
        if row is None:
            session.add(Redirect(old_path=old, new_path=new))
        else:
            row.new_path = new  # idempotent re-run / re-map in place
        accepted[old] = new
        outcomes.append(RedirectOutcome(old, new, None))

    return outcomes


__all__ = ["RedirectOutcome", "apply_redirect_rules", "is_live_page_path"]
