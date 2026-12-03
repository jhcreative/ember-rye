"""The Signup block a public signup came from, and what its editor saved (BACKLOG-0429, 0431).

Split out of router.py (BACKLOG-0233's 800-line review limit) when 0431 made the stored block carry
a second setting. The route calls `stored_block` once per signup that names its block.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

# A signup that names a block which is not (or no longer) a Signup on a published page. Our own
# words, the same for every way it can miss, so the answer says nothing about drafts or indexes.
_STALE_SIGNUP = "this signup form has changed — reload the page and try again"


@dataclass(frozen=True)
class StoredSignup:
    """What an editor saved on ONE Signup block, as `/signup` needs it — read once, together."""

    list_ref: str | None  # None → the site's signup list (BACKLOG-0429)
    notify_owner: bool  # email the owner on each accepted signup (BACKLOG-0431)
    page_title: str  # the notice's subject names the page


async def stored_block(
    session: AsyncSession, page_id: uuid.UUID, index: int, form_title: str
) -> StoredSignup:
    """The settings the editor saved on ONE Signup block, read from the database (BACKLOG-0429).

    WHAT THIS DEFENDS AGAINST: a browser choosing the list. `/signup` is anonymous; if it took a
    list id from the request, anyone could post any address into any form or audience the site's
    key can reach — a paid-customers list, a staff list, a list whose welcome email is a coupon —
    and the consent row would record a destination the visitor never saw named. So the request
    carries only WHERE it came from (page id + block index) and this reads what an editor stored
    there. The worst a forged request can do is pick among the lists editors already put on
    published Signup blocks, which is what any visitor can do by filling in those forms.

    Published pages only: a draft's signup is an editor's work in progress, and its list is not
    yet a destination the site offers. Anything that is not a Signup block on a published page
    (a stale page after a block moved, a forged index) is refused, not routed to the site list:
    a visitor on the wholesale page who is quietly sent to the newsletter has been lied to. So is
    a Signup at the right index whose title is not the one the visitor's form showed: the page
    moved under an open tab. (Two Signups with the same title and different lists are not told
    apart; the visitor couldn't tell them apart either.)
    `list_ref` is None when the block exists and names no list — the site's list applies.

    `notify_owner` (BACKLOG-0431) comes off the same stored block for the same reason: the request
    cannot ask for an owner notice, so a forged body cannot make `/signup` mail the owner from a
    block that never asked to. One read serves both; the page is not fetched twice.
    """
    page = await session.get(Page, page_id)
    if page is None or page.status != "published" or page.content_mode != "blocks":
        raise HTTPException(status_code=404, detail=_STALE_SIGNUP)
    blocks = page.blocks if isinstance(page.blocks, list) else []
    block = blocks[index] if index < len(blocks) else None
    if not isinstance(block, dict) or block.get("type") != "signup":
        raise HTTPException(status_code=404, detail=_STALE_SIGNUP)
    if block.get("title") != form_title:
        raise HTTPException(status_code=404, detail=_STALE_SIGNUP)
    list_ref = block.get("list_ref")
    return StoredSignup(
        list_ref=(list_ref.strip() or None) if isinstance(list_ref, str) else None,
        # `is True`, not truthiness: a hand-edited row holding "yes" or 1 is not a tick.
        notify_owner=block.get("notify_owner") is True,
        page_title=page.title or page.slug,
    )
