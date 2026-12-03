"""The page about a post's author: where `BlogPosting.author.url` points (BACKLOG-0582, Madi).

Google recommends an author `url` that ties the name to a page about the person. The site
already keeps that fact: a page whose own structured data (BACKLOG-0149/0500) declares a
`Person` or `ProfilePage` says "this page is about that person". So the author's page is the
published page that declares the byline's name. No column, no setting, nothing to keep in step:
rename the person or unpublish the page and the link goes with it.

Matching is by name, case and whitespace aside (a lower-case site bylines "heather reilly
hiemstra"; a no-runts name may carry U+00A0). A `ProfilePage` outranks a `Person` (the stronger
claim, 0500), a top-level page outranks a child, then the slug decides, so two pages naming the
same person resolve the same way every time. A child page counts only under a published parent.

WHAT THE TRUST RULE DEFENDS AGAINST (Orly, 2026-12-02): an `author`-tier writer may publish a
page, so without it one could publish a ProfilePage in another writer's name, sort it first, and
take that writer's author url. A page counts only when its LAST EDITOR is editor-tier or above
(`ROLES_EDITOR_TIER`, the existing ladder) or is the named person's own account (their name on
their User row). An editor's save or rename of the page records them as its last editor, and
so vouches for it. A page with no recorded last editor (one seeded or imported straight into the
table) does not count: it gives no url until an editor saves it once.

Returns a site-relative path; the frontend makes it absolute with the site's domain.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import ROLES_EDITOR_TIER
from models import Page, User
from schemas.pages import PublicAuthorName

_PERSON_TYPES = {"ProfilePage": 0, "Person": 1}


def _norm(name: object) -> str:
    return " ".join(name.casefold().split()) if isinstance(name, str) else ""


async def author_page_path(session: AsyncSession, author: PublicAuthorName | None) -> str | None:
    if author is None:
        return None
    want = _norm(" ".join(p for p in (author.first_name, author.last_name) if p))
    if not want:
        return None
    # The type filter runs in SQL: SQLAlchemy's JSON `["type"].as_string()` compiles to
    # `structured_data ->> 'type'` on Postgres and `JSON_EXTRACT(structured_data, '$."type"')`
    # on SQLite (the default test database), so one expression serves both. The name stays in
    # Python: matching ignores case and whitespace, which neither dialect does portably.
    rows = (
        await session.execute(
            select(
                Page.slug,
                Page.is_home,
                Page.parent_id,
                Page.structured_data,
                User.role,
                User.first_name,
                User.last_name,
            )
            .outerjoin(User, User.email == Page.last_edited_by)
            .where(
                Page.status == "published",
                Page.structured_data["type"].as_string().in_(tuple(_PERSON_TYPES)),
            )
        )
    ).all()
    candidates = sorted(
        (
            (_PERSON_TYPES[sd["type"]], r.parent_id is not None, r.slug, r)
            for r in rows
            if isinstance(sd := r.structured_data, dict)
            and sd.get("type") in _PERSON_TYPES
            and _norm(sd.get("name")) == want
            and (
                r.role in ROLES_EDITOR_TIER
                or (
                    r.role is not None
                    and _norm(f"{r.first_name or ''} {r.last_name or ''}") == want
                )
            )
        ),
        key=lambda c: c[:3],
    )
    for *_, r in candidates:
        if r.parent_id is None:
            return "/" if r.is_home else f"/{r.slug}"
        parent = (
            await session.execute(
                select(Page.slug).where(Page.id == r.parent_id, Page.status == "published")
            )
        ).scalar_one_or_none()
        if parent is not None:
            return f"/{parent}/{r.slug}"
    return None
