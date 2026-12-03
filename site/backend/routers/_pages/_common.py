"""Rules more than one pages surface applies: the block adapter, the 422 helpers, the
installed-module and module-feed checks, and the pillar cap.

Moved verbatim out of `routers/pages.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import status
from pydantic import TypeAdapter
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from core.integrations.module_feeds import is_known_module_feed
from core.modules import is_module_installed
from models import Page
from schemas.blocks import PageBlock
from schemas.feeds import ModuleFeedBinding

# `PageBlock` is an Annotated discriminated union, not a BaseModel — a TypeAdapter is
# the Pydantic v2 way to validate a raw jsonb dict into the right union member and to
# dump a member back to a json-safe dict for storage. Built once at import (it compiles
# the discriminator) and reused for every read/update — the same role model_validate /
# model_dump play for GalleryBinding, lifted to the union.
_block_adapter: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


def _raise_422() -> None:
    raise AppError("VALIDATION_ERROR", status=status.HTTP_422_UNPROCESSABLE_CONTENT)


def _require_installed_module(module_key: str | None) -> None:
    """422 UNKNOWN_MODULE unless `module_key` names a module installed here (ADR-0029).

    The Pydantic coupling validator guarantees module_key is present when
    page_mode='module'; this adds the check the schema cannot make — that the key
    names a module actually vendored into THIS instance (core.modules registry).
    A page cannot mount a module the scaffold never installed.
    """
    if not module_key or not is_module_installed(module_key):
        raise AppError("UNKNOWN_MODULE", status=status.HTTP_422_UNPROCESSABLE_CONTENT)


async def _require_module_unmounted(
    session: AsyncSession,
    module_key: str | None,
    parent_id: uuid.UUID | None,
    exclude_id: uuid.UUID | None = None,
) -> None:
    """409 MODULE_ALREADY_MOUNTED when another top-level page already mounts `module_key`.

    v1.1.6 review M-1 / MAJOR-1. A module's pillar is the top-level page that mounts it
    (0501), and every pillar lookup reads one row; a second mount 500s every surface of the
    module. A child mount is never a pillar, so only a top-level one is refused. `exclude_id`
    leaves the page being saved out, so a pillar re-saving itself is not its own conflict.

    `no_autoflush`: the caller has already moved the candidate on the ORM object, and on
    Postgres flushing it now would trip migration 0069's partial unique index inside this
    SELECT and answer an IntegrityError 500 in place of the 409.
    """
    if module_key is None or parent_id is not None:
        return
    clauses: list[Any] = [
        Page.parent_id.is_(None),
        Page.page_mode == "module",
        Page.module_key == module_key,
    ]
    if exclude_id is not None:
        clauses.append(Page.id != exclude_id)
    with session.no_autoflush:
        holder = (
            await session.execute(select(Page.title).where(*clauses).limit(1))
        ).scalar_one_or_none()
    if holder is not None:
        # Names the page holding the mount, as PILLAR_LIMIT names its five: the editor's
        # next move is that page, and they can already list it.
        raise AppError(
            "MODULE_ALREADY_MOUNTED",
            status=status.HTTP_409_CONFLICT,
            message=(
                f"This module is already on the page \"{holder}\". A site shows each "
                "module on one top-level page. Rename that page, or add this one under a pillar."
            ),
        )


def _require_known_module_feeds(feeds: list[Any] | None) -> None:
    """422 UNKNOWN_MODULE_FEED for a `module` binding naming a feed no installed module declares.

    Defense in depth (FEEDS-03d, ADR-0033 §5), mirroring _require_installed_module: Pydantic
    validates a ModuleFeedBinding's shape, but only the build-time manifest knows whether
    `module_key`/`feed_ref` is actually declared HERE. A binding to an unknown module feed is
    rejected at save rather than silently resolving to an honest-error at render.
    """
    for binding in feeds or []:
        if isinstance(binding, ModuleFeedBinding) and not is_known_module_feed(
            binding.module_key, binding.feed_ref
        ):
            raise AppError("UNKNOWN_MODULE_FEED", status=status.HTTP_422_UNPROCESSABLE_CONTENT)


# A site is capped at this many pillars — non-home, top-level pages (John,
# 2026-06-09). Children live under a pillar and don't count. Keeps the top-level
# nav flat and navigable for a small-business site (UPM).
MAX_PILLARS = 5


def _pillar_where(exclude_id: uuid.UUID | None = None) -> list[Any]:
    """The clauses that define a pillar: non-home, top-level, HEADER.

    FOOTERNAV: footer/private pages are also top-level (parent_id IS NULL) but are
    NOT pillars — they don't appear in the header and must not consume the 5-pillar
    cap. So the set is scoped to `nav_area = 'header'`.

    `exclude_id` LEAVES OUT ONE PAGE, and on the PUT path that is not optional — see
    `_pillar_count`.
    """
    clauses: list[Any] = [
        Page.parent_id.is_(None),
        Page.is_home.is_(False),
        Page.nav_area == "header",
    ]
    if exclude_id is not None:
        clauses.append(Page.id != exclude_id)
    return clauses


async def _pillar_count(session: AsyncSession, exclude_id: uuid.UUID | None = None) -> int:
    """How many pillars exist now (non-home, top-level, HEADER pages).

    `exclude_id` EXISTS BECAUSE OF AUTOFLUSH, and without it the cap was off by one.
    The PUT handler assigns `page.nav_area = "header"` on the ORM object BEFORE asking
    this question. Issuing a SELECT autoflushes that pending change, so the count
    included the very page being promoted: four existing pillars plus the candidate
    read as five, `5 >= 5` rejected, and the site was capped at FOUR.

    The error message proved it by naming the page the operator was moving — John,
    2026-09-11, promoting `about` to a fifth pillar on a site with four: "The 5 in use:
    About, Digital, Analog, Services, Tailor", against a header nav showing four.

    Excluding the candidate asks the question the cap actually means: how many OTHER
    pages hold a slot. `no_autoflush` would also work and is worse — it would leave the
    count correct only while nothing else in the request had flushed first, which is a
    property of call order rather than of this function.
    """
    stmt = select(func.count()).select_from(Page).where(*_pillar_where(exclude_id))
    return int((await session.execute(stmt)).scalar_one())


async def _pillar_limit_error(
    session: AsyncSession, exclude_id: uuid.UUID | None = None
) -> AppError:
    """PILLAR_LIMIT, naming the pages actually holding the slots.

    "A site can have at most 5 pillars" is true and useless: it states the rule the
    caller just broke and leaves them to go and count. The operator's real question is
    *which five*, and the answer is frequently a page they did not choose — a module
    seeds its own pillar at boot, so a site can reach the cap without anyone having
    placed a fifth page (BACKLOG-0045: the blog pillar spent a slot Bloom's accepted
    sitemap needed, and 12 of 21 pages failed downstream of that one placement).

    The titles belong to pages this caller is already authorised to list, so naming them
    discloses nothing new. This is the message-override case `AppError` documents:
    context the registry cannot carry.
    """
    stmt = (
        select(Page.title)
        .where(*_pillar_where(exclude_id))
        .order_by(Page.sort_order, Page.title)
    )
    titles = list((await session.execute(stmt)).scalars().all())
    return AppError(
        "PILLAR_LIMIT",
        status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        message=(
            f"A site can have at most {MAX_PILLARS} pillars (top-level header pages). "
            f"The {len(titles)} in use: {', '.join(titles)}. "
            "Move one to the footer, or add this page under a pillar instead."
        ),
    )
