"""RENAME-01's atomic rename-and-cascade core behind the two POST .../rename routes.

Moved verbatim out of `routers/pages.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

from typing import Any

from fastapi import status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from core.post_slug import slug_taken_in_group
from core.redirects import apply_redirect_rules
from models import Page
from models.redirects import Redirect
from routers._pages._common import _raise_422
from routers._pages.resolution import _children_of, _to_read
from routers._pages.update import _require_code_page_tier
from schemas.pages import PageRenameRedirect, PageRenameResult


def _full_path(parent_slug: str | None, slug: str) -> str:
    """A page's public path from its (unchanging, for this call) parent + its slug."""
    return f"/{slug}" if parent_slug is None else f"/{parent_slug}/{slug}"


async def _repoint_rules_at_old_paths(session: AsyncSession, rules: list[tuple[str, str]]) -> None:
    """BACKLOG-0508 — collapse the chain a rename would otherwise make, before writing its rules.

    Every existing rule that points AT an old path (`A → B` when B is renamed to C, or a manual
    `X → /b`) is re-pointed at the new path, so each old address reaches the live page in one
    hop. A rule that would become a self-redirect is the undo (`A → B` when B is renamed back to
    A): it is dropped, since A is a live page again. Without this a page could be renamed only
    once: the redirect map refuses chains in both directions, rightly for the importer.

    Only rules whose `new_path` is one of THIS rename's old paths are touched; a manual rule
    pointing elsewhere (the decoy in test_pages_rename) still conflicts and refuses the rename.
    Never commits (the caller's transaction, see below).
    """
    renames = dict(rules)
    pointing = (
        (await session.execute(select(Redirect).where(Redirect.new_path.in_(list(renames)))))
        .scalars()
        .all()
    )
    for row in pointing:
        target = renames[row.new_path]
        if row.old_path == target:
            await session.delete(row)
        else:
            row.new_path = target
    await session.flush()


async def _rename_and_cascade(
    session: AsyncSession,
    page: Page,
    new_slug: str,
    *,
    claims: dict[str, Any],
    parent_slug: str | None,
) -> PageRenameResult:
    """Rename `page`'s slug and cascade a 301 for it + every child, atomically
    (RENAME-01). `parent_slug` is the page's CURRENT parent (unchanged by a
    rename — this is not a reparent, see `_apply_update` for that) — `None` for
    a top-level rename, the parent's slug for a child rename.

    Atomicity (the fault-injection requirement — a failure partway through
    must not leave a partial rename): this function never commits. It only
    `flush()`es (to surface an IntegrityError early with a friendly 422) and
    otherwise leaves every write — the slug change AND every Redirect row — in
    the caller's session. `get_session` (core/db.py) commits once, at the very
    end of the request, and rolls back the WHOLE session on any exception. So
    raising `REDIRECT_CONFLICT` after `page.slug` has already been mutated in
    memory (and flushed) is safe: nothing in that transaction reaches disk
    until this function returns normally. This is real Postgres transactional
    atomicity, not a code-level "undo" — there is nothing to undo because
    nothing committed.

    Guards, in order:
      - home is protected (409 HOME_PAGE_PROTECTED) — its slug isn't the
        page's public address (home renders at "/"), so a redirect for it
        would never be consulted, and freeing the literal string "home" back
        into the sibling group would reopen the exact shadow RESERVED_SLUGS
        exists to prevent.
      - a code-mode page needs editor-tier to write AT ALL (_require_code_page_tier)
        — a rename is a write to the row, even though it touches no buffer.
      - new_slug == old_slug is a 422 (VALIDATION_ERROR): nothing to redirect
        from, and the caller should not have called rename for a no-op.
      - sibling-group uniqueness — the same check create/reparent use
        (_slug_taken_in_group), scoped to `page.parent_id` (rename never moves
        a page between groups).

    Then: compute the full old/new paths for `page` and (only for a top-level
    page) every child — a child's OWN slug is unchanged by a parent rename,
    but its full path changes because the parent segment does. Apply all of
    them through `core.redirects.apply_redirect_rules`, which returns one
    `RedirectOutcome` per pair; if ANY has a `skip_reason` (a genuine chain
    against an existing manual redirect rule — a live-page collision cannot
    occur here, since the old path stops resolving to any page the instant
    `page.slug` changes, within this same uncommitted transaction), the whole
    rename is rejected 409 REDIRECT_CONFLICT.
    """
    if page.is_home:
        raise AppError("HOME_PAGE_PROTECTED", status=status.HTTP_409_CONFLICT)
    _require_code_page_tier(page, claims)

    old_slug = page.slug
    if new_slug == old_slug:
        _raise_422()

    if await slug_taken_in_group(session, page.parent_id, new_slug, exclude_id=page.id):
        _raise_422()

    old_full_path = _full_path(parent_slug, old_slug)

    # Children exist only for a top-level page (the one-level model); a child
    # rename's `page.parent_id` is never None, so this is always `[]` there —
    # no special-casing needed to keep the child-rename path a single-redirect
    # cascade.
    children: list[Page] = []
    if page.parent_id is None:
        children = await _children_of(session, page.id, include_drafts=True)

    page.slug = new_slug
    page.last_edited_by = claims.get("sub")

    new_full_path = _full_path(parent_slug, new_slug)
    rules: list[tuple[str, str]] = [(old_full_path, new_full_path)]
    for child in children:
        rules.append((f"{old_full_path}/{child.slug}", f"{new_full_path}/{child.slug}"))

    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        _raise_422()

    await _repoint_rules_at_old_paths(session, rules)
    outcomes = await apply_redirect_rules(session, rules)
    conflict = next((o for o in outcomes if o.skip_reason is not None), None)
    if conflict is not None:
        raise AppError(
            "REDIRECT_CONFLICT",
            status=status.HTTP_409_CONFLICT,
            message=(
                f"cannot create the redirect {conflict.old_path} -> {conflict.new_path}: "
                f"{conflict.skip_reason}"
            ),
        )

    await session.refresh(page)
    read = await _to_read(session, page, parent_slug=parent_slug, include_drafts=True)
    return PageRenameResult(
        page=read,
        redirects_created=[
            PageRenameRedirect(old_path=o.old_path, new_path=o.new_path) for o in outcomes
        ],
    )
