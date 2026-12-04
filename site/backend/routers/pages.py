"""Page CRUD endpoints — /api/pages*.

Surface (S2-CMS-01, extended by UPM-01 / ADR-0010 for the one-level hierarchy):

  GET    /api/pages                        — public list (slim; carries parent_slug)
  GET    /api/pages/{slug}                 — public top-level detail (+ children)
  GET    /api/pages/{parent}/{child}       — public child detail
  POST   /api/pages                        — any authenticated role create (optional parent_slug)
  PUT    /api/pages/order                  — editor-tier+ reorder (parent-scoped)
  PUT    /api/pages/{slug}                 — update top-level page (author: own pages only)
  PUT    /api/pages/{parent}/{child}       — update child page (author: own pages only)
  POST   /api/pages/{slug}/rename          — rename top-level page; cascades 301s (RENAME-01)
  POST   /api/pages/{parent}/{child}/rename — rename child page; cascades a 301 (RENAME-01)
  DELETE /api/pages/{slug}                 — delete top-level (author: own; rejects home / pillars)
  DELETE /api/pages/{parent}/{child}       — delete child (author: own pages only)

ADR-0027 role hierarchy: `agency`/`admin`/`editor` may write ANY page;
`author` may write only pages where `Page.author` matches their own email —
enforced per-object inside each write route (`core.page_ownership.require_page_owner`),
not by excluding `author` from the route entirely (that's why these routes
gate on `require_user`, not `require_editor` — see `core/auth.py`'s
`require_editor` docstring for why pages.py is the one router that differs).
`PUT /order` is the exception: it reorders a whole sibling group, not a
single page, so it stays `require_editor` (agency/admin/editor) — an
`author` doesn't get to reorder pages they don't own.

SEC-01 (paying ADR-0005's deferred security sign-off): owning a page does NOT
entitle you to author RAW CODE on it. `require_user` + ownership answers "may you
write this ROW"; it says nothing about "may you write raw HTML/JS/SCSS", which
ADR-0005 gated on an "admin is trusted — one operator" premise that ADR-0026/0027
deleted. Those are now two separate questions, gated in two places:

  - the PAYLOAD (html/scss → editor, js → agency, CodeBlock → both, per field) —
    `enforce_content_privilege`, attached to the router below so no handler has to
    remember it;
  - the STORED row (an `author` may not write a page already in Code mode) —
    `_require_code_page_tier`, called from the shared `_apply_update` core.

`js` is agency-only because the renderer hands that buffer our CSP nonce
(page-view.tsx:134), which makes the CSP no defense at all against it. See
`core/content_privilege.py` for the escalation chain this closes.

Addressing (Pete's UPM-01 contract decision, 2026-06-01): slugs are no longer
globally unique, so a bare `/{slug}` resolves **top-level** pages only (top-level
slugs ARE unique). Children are addressed by their hierarchical path
`/{parent}/{child}`. This matches the frontend route shape (UPM-03) and breaks no
shipped route (all current data is top-level).

Route ordering matters: `/order` is declared before `/{slug}` so the literal wins;
the two-segment child routes never conflict with one-segment routes.

ORM-only — no raw SQL (AC-CMS01.12). Composite-slug uniqueness and the one-level
rule are enforced here at the app layer (a friendly 422) AND in the database (the
partial unique indexes + `pages_one_level_trigger` from the migration). The app
check is the one the SQLite test path exercises — the partial indexes use
`postgresql_where` and do not exist on SQLite (Pete review, UPM-01).

Error semantics:
  - 401 UNAUTHENTICATED      — admin gate, identical shape to AUTH-min.
  - 403 FORBIDDEN            — authenticated, but not this page's owner (author-tier).
  - 403 CONTENT_PRIVILEGE    — authenticated (and possibly the owner), but the write
                                presents raw code above the caller's tier (SEC-01).
  - 404 NOT_FOUND            — slug / hierarchical path doesn't resolve.
  - 409 HOME_PAGE_PROTECTED  — DELETE, or RENAME, on the home row (RENAME-01: home's
                                slug isn't a public address — it renders at "/" — so a
                                rename would write a redirect nothing ever consults).
  - 409 HAS_CHILDREN         — DELETE on a pillar that still has children (UPM-01).
  - 409 REDIRECT_CONFLICT    — RENAME-01: the rename's cascade needs a redirect that
                                would form a chain against an existing manual redirect
                                rule. The whole rename is refused, atomically — see
                                `_rename_and_cascade`.
  - 422 VALIDATION_ERROR     — schema rejection or a state-dependent business-rule
                                violation (duplicate slug on create, reorder list
                                violations, renaming a page to its own current slug).
  - 422 UNKNOWN_PARENT /     — the reparent (child-placement) path names each failure
    PARENT_IS_SELF /           specifically rather than the opaque generic above
    ONE_LEVEL_VIOLATION /      (DOD-5, BLOG-02b): unknown/non-top-level parent,
    DUPLICATE_SLUG             self-parent, a pillar-with-children being demoted, or a
                                slug already taken in the destination group. A MODULE-
                                mode parent (e.g. /blog) is a VALID parent — none fire
                                merely because the parent mounts a module (ADR-0039).

RENAME-01 (John, 2026-08-20 — slugs were immutable by design, see PageUpdate's
docstring; the decision to make them editable, with an automatic redirect, is not
re-litigated here): a dedicated `POST .../rename` verb, not a `PageUpdate.slug`
field. A rename is a URL-relocating action with a mandatory side effect (a 301 for
every affected path) — folding that into PUT's "replace this resource" semantics
would make an ordinary content save capable of silently rewiring the site's address
space if a client ever sent `slug` in a PUT body again. A distinct, explicit verb
also gives the rename its own auditable, atomic transaction (`_rename_and_cascade`)
without touching PUT's simpler one. See `core/redirects.py` for the reused
self/chain/live-page-collision rules the cascade's redirects are checked against —
shared with the bulk-upsert importer (`routers/redirects.py`) so the two write paths
into the `redirects` table can't drift apart on what a valid rule is.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import authenticated_claims_or_none, require_editor, require_user
from core.content_privilege import enforce_content_privilege
from core.db import get_session
from core.errors import AppError
from core.hero_warm import schedule_page_warm
from core.page_ownership import require_page_owner
from core.post_slug import group_filter, slug_taken_in_group
from models import Page
from routers._pages._common import (
    MAX_PILLARS,
    _pillar_count,
    _pillar_limit_error,
    _raise_422,
    _require_installed_module,
    _require_known_module_feeds,
    _require_module_unmounted,
)
from routers._pages.card_image import authored_cover, load_site_galleries, resolve_card_image
from routers._pages.error_docs import (
    _401_DOC,
    _403_DOC,
    _404_DOC,
    _409_HOME_DOC,
    _409_MODULE_MOUNTED_DOC,
    _409_PUT_DOC,
    _409_REDIRECT_CONFLICT_DOC,
    _409_RENAME_TOPLEVEL_DOC,
    _422_DOC,
)
from routers._pages.rename import _rename_and_cascade
from routers._pages.resolution import (
    _child_or_404,
    _clean_og_title,
    _is_module_pillar,
    _is_pillar,
    _list_item,
    _ordered_select,
    _reconcile_tags,
    _resolve_parent_id,
    _to_read,
    _toplevel_or_404,
)
from routers._pages.update import (
    _apply_update,
    _do_delete,
    _refuse_future_published_at,
    _require_editor_for_explicit_published_at,
)
from schemas.hero import prune_hero_text
from schemas.pages import (
    PageCreate,
    PageListItem,
    PageOrderUpdate,
    PageRead,
    PageRenameRequest,
    PageRenameResult,
    PageUpdate,
)

# SEC-01 — the raw-code gate rides the ROUTER, not the handlers.
#
# `enforce_content_privilege` 403s any write whose body presents raw code above the
# caller's tier (html/scss → editor, js → agency, CodeBlock → both, per field). It
# is attached here rather than to each write route on purpose (Orly's standing
# rule: "a module/route must not be trusted to remember"): every route on this
# router — including ones nobody has written yet — inherits the gate with no action
# from its author. Removing this line reopens `author` → `editor`/`admin` privilege
# escalation via a nonce-blessed <script>. See core/content_privilege.py for the
# full chain and for why ADR-0005's "admin is trusted" premise no longer holds.
#
# It is a no-op on the public GET routes (non-write methods return immediately) and
# never 401s an anonymous caller — that stays `require_user`'s uniform contract.
router = APIRouter(
    prefix="/api/pages",
    tags=["pages"],
    dependencies=[Depends(enforce_content_privilege)],
)

# Bound at import to keep `Depends(...)` out of route signature defaults
# (ruff B008). FastAPI evaluates the dep on every request regardless.
_SESSION_DEP = Depends(get_session, scope="function")
_USER_DEP = Depends(require_user)
_EDITOR_DEP = Depends(require_editor)


# ---- Resolution helpers ----------------------------------------------------


# `include_drafts` threads through every read helper: True for any authenticated
# user (the editor lists/edits drafts), False for the public. When False,
# the helpers add `status == 'published'` so a draft is invisible — a direct hit
# 404s, and it is absent from listings/children. Home is always 'published', so
# the filter never hides it. Mutation routes pass True (behind require_user, with
# an author-tier ownership check per ADR-0027 — see `core.page_ownership`).


# ---- GET (public) ---------------------------------------------------------


@router.get(
    "",
    response_model=list[PageListItem],
    summary="List all pages (slim; carries parent_slug for tree composition).",
)
async def list_pages(
    request: Request,
    covers: bool = Query(
        False,
        description=(
            "Resolve each row's EFFECTIVE cover into card_media_id / card_focal_* through the "
            "card chain (thumbnail → hero → first gallery the page renders → first image "
            "block). The Workbench page list asks for it (ADR-0105); the public nav and the "
            "sitemap do not, and pay nothing for a picture they never draw."
        ),
    ),
    session: AsyncSession = _SESSION_DEP,
) -> list[PageListItem]:
    """Public list — AC-CMS01.03 + UPM-01 (parent_slug).

    Ordered home-first, then `sort_order ASC, created_at ASC`. Body fields omitted
    (BP-3). Each item carries `parent_slug` (null for top-level) so the editor/nav
    build the tree without a second fetch (AC-UPM01.08).

    Auth-aware visibility: an authenticated user sees every status (the editor
    lists drafts); the public sees only published pages. A published child
    whose parent is a draft is unreachable publicly (its `/{parent}/{child}` URL
    404s), so it is omitted from the public list too — listing it would put a dead
    URL in the nav/sitemap. For an authenticated non-`author` every row is
    visible, so the omission never fires for them.

    ADR-0027: an `author`-role viewer's list is additionally scoped to pages
    they created (`Page.author == their email`) — their `/workbench` dashboard
    shows only what they can act on, rather than everyone's pages with most
    rows un-clickable. Every other role sees the full list, unchanged.
    """
    claims = await authenticated_claims_or_none(request, session)
    include_drafts = claims is not None
    author_scope = (
        claims.get("sub") if claims is not None and claims.get("role") == "author" else None
    )
    rows = list(
        (
            await session.execute(_ordered_select(include_drafts, author_scope=author_scope))
        )
        .scalars()
        .all()
    )
    id_to_slug = {p.id: p.slug for p in rows}
    # One registry read per request, handed to every row (BACKLOG-0106's no-N+1 rule), and
    # only when the caller asked for covers.
    site_galleries = await load_site_galleries(session) if covers else []
    items: list[PageListItem] = []
    for p in rows:
        parent = None if p.parent_id is None else id_to_slug.get(p.parent_id)
        if p.parent_id is None or parent is not None:
            items.append(_list_item(p, parent, resolve_card=covers, site_galleries=site_galleries))
        # else: child whose parent is not visible (draft parent, public view) —
        # omit it; unreachable until the parent is published. Never fires for admin.
    return items


@router.get(
    "/{slug}",
    response_model=PageRead,
    responses={404: _404_DOC},
    summary="Get a top-level page by slug, including body fields and children.",
)
async def get_page(
    slug: str,
    request: Request,
    preview: bool = False,
    session: AsyncSession = _SESSION_DEP,
) -> PageRead:
    """Public top-level detail — AC-CMS01.04 + UPM-01.

    Resolves a top-level page (a child slug does not resolve here). For a pillar,
    the response carries its `children`; for a leaf, `children` is empty.

    DRAFT VISIBILITY (D-03 — content-leak fix). A draft 404s for the public. It is
    revealed ONLY when the caller BOTH asks to preview (`?preview=1`, set solely by
    the workbench "View ↗" and the editor's own load) AND presents a valid session
    cookie. Gating on cookie-presence ALONE was the leak: the public SSR render path
    forwards the visitor's cookie, so a merely-authenticated user (e.g. an admin just
    browsing the site) rendered drafts at their real URL. The preview flag is not a
    secret — the cookie is the credential — so an anonymous `?preview=1` still 404s.
    Draft preview is deliberately NOT `author`-scoped (ADR-0027): every internal role
    may preview any page, mirroring the anonymous published view; the list route is
    where ownership scoping matters (it's the dashboard, not a preview link). Mirrors
    the tag-hub fix (SEC-02) and ADR-0028's draft-visibility envelope.
    """
    include_drafts = (
        preview and (await authenticated_claims_or_none(request, session)) is not None
    )
    page = await _toplevel_or_404(session, slug, include_drafts=include_drafts)
    return await _to_read(session, page, parent_slug=None, include_drafts=include_drafts)


@router.get(
    "/{parent_slug}/{child_slug}",
    response_model=PageRead,
    responses={404: _404_DOC},
    summary="Get a child page by its hierarchical path.",
)
async def get_child_page(
    parent_slug: str,
    child_slug: str,
    request: Request,
    preview: bool = False,
    session: AsyncSession = _SESSION_DEP,
) -> PageRead:
    """Public child detail — UPM-01 AC-UPM01.06.

    Resolves `/{parent}/{child}`. 404 if the path doesn't resolve, or if a draft
    sits anywhere on the path for a non-preview visitor. Drafts are revealed only
    under the `preview AND authenticated` gate — same content-leak fix and reasoning
    as `get_page`, above (D-03). A draft parent OR child collapses to the same 404.
    """
    include_drafts = (
        preview and (await authenticated_claims_or_none(request, session)) is not None
    )
    child = await _child_or_404(
        session, parent_slug, child_slug, include_drafts=include_drafts
    )
    return await _to_read(
        session, child, parent_slug=parent_slug, include_drafts=include_drafts
    )


# ---- POST (admin create) --------------------------------------------------


@router.post(
    "",
    response_model=PageRead,
    status_code=status.HTTP_201_CREATED,
    responses={401: _401_DOC, 403: _403_DOC, 409: _409_MODULE_MOUNTED_DOC, 422: _422_DOC},
    summary="Create a new (non-home) page, optionally under a parent.",
)
async def create_page(
    body: PageCreate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> PageRead:
    """Create — AC-CMS01.05 + UPM-01. Any authenticated role, including `author`
    (ADR-0027) — the creator is stamped as `author`/`last_edited_by` below, which
    is exactly what makes the new page "their own" for every later ownership check.

    Schema has already enforced slug shape + reserved-slug rejection. State-
    dependent rules enforced here:
      - parent_slug, if given, must name a top-level page (else 422; the one-level
        rule — a child can't be a parent).
      - slug must be unique within the chosen sibling group (composite rule).
      - sort_order = max(sort_order)+1 among non-home siblings sharing the parent.
    """
    parent_id = await _resolve_parent_id(session, body.parent_slug)

    # ADR-0047 §1 backstop (AC-MA1.04): a `page_mode='module'` pillar is not an allowed
    # parent for the GENERIC create flow — a plain page must not be made a child of a
    # module pillar (a headless product/post in the global tree). The module console's
    # `+Product`/`+Post` opts past this with `under_module_pillar` (then fills the module
    # extension). Belt-and-braces behind the picker's UI exclusion; generic (page_mode).
    parent_is_module_pillar = await _is_module_pillar(session, parent_id)
    if not body.under_module_pillar and parent_is_module_pillar:
        raise AppError(
            "MODULE_PILLAR_PARENT", status=status.HTTP_422_UNPROCESSABLE_CONTENT
        )

    # A child may only hang off a PILLAR (John, 2026-09-11). `_resolve_parent_id` proves
    # TOP-LEVEL, which is weaker: footer and private pages are top-level too, so a footer
    # page resolved as a valid parent and the child landed at a path no navigation
    # offers. Checked AFTER the module guard so a module pillar keeps its own, more
    # specific message.
    #
    # AND IT STANDS DOWN FOR A MODULE PILLAR, which is not a special case so much as the
    # other half of the rule. `modules/blog/backend/seed.py` declares its pillar
    # `nav_area='footer'` deliberately (ADR-0074 — a header slot is scarce and blog is a
    # utility destination), so /blog is top-level and NOT a header pillar. Applying the
    # header rule to it would refuse every +Post on every blog instance. A module pillar's
    # placement is its module's decision; who may parent there was already decided one
    # line up, by the flag the console sends.
    if not parent_is_module_pillar and not await _is_pillar(session, parent_id):
        raise AppError(
            "PARENT_NOT_PILLAR", status=status.HTTP_422_UNPROCESSABLE_CONTENT
        )

    # nav_area (FOOTERNAV): omitted → 'header' (the pre-existing default, a pillar).
    # 'footer'/'private' are top-level too, but are NOT pillars — see the cap gate.
    nav_area = body.nav_area or "header"

    # A new top-level HEADER page is a new pillar — enforce the cap (UPM). Footer
    # and private pages are top-level but excluded from the header, so they neither
    # count toward nor are limited by the 5-pillar cap.
    if (
        parent_id is None
        and nav_area == "header"
        and await _pillar_count(session) >= MAX_PILLARS
    ):
        raise await _pillar_limit_error(session)

    if await slug_taken_in_group(session, parent_id, body.slug):
        _raise_422()

    # A `module` feed binding must name a feed an installed module actually declares
    # (FEEDS-03d) — the schema validates shape, this validates existence (like module mode).
    _require_known_module_feeds(body.feeds)

    max_stmt = select(func.coalesce(func.max(Page.sort_order), -1)).where(
        group_filter(parent_id), Page.is_home.is_(False)
    )
    next_sort = (await session.execute(max_stmt)).scalar_one() + 1

    # New pages are created `draft` (invisible to the public until published) and
    # stamped with the creating operator's email as both `author` (set once) and
    # `last_edited_by` (rewritten on each later save).
    actor_email = _claims.get("sub")
    page = Page(
        slug=body.slug,
        title=body.title,
        html=body.html,
        js=body.js,
        scss=body.scss,
        sort_order=next_sort,
        is_home=False,
        status="draft",
        author=actor_email,
        last_edited_by=actor_email,
        parent_id=parent_id,
        # A page binding never stores the registry's server stamp (BACKLOG-0301).
        feeds=[fb.model_dump(mode="json", exclude={"created_at"}) for fb in body.feeds],
        galleries=[gb.model_dump(mode="json", exclude={"created_at"}) for gb in body.galleries],
        # AEO phrase (EDITOR-2P); independent of parent_id. None when omitted.
        search_phrase=body.search_phrase,
        # Meta description (EDITOR-3P) — rendered as <meta name="description">. None when omitted.
        meta_description=body.meta_description,
        og_title=_clean_og_title(body.og_title),
        # The on-page deck under the h1. None when omitted — and a page without one renders
        # exactly as it did before the column existed.
        subtitle=body.subtitle,
    )
    # Template choice (EDITOR-2P). `layout` is optional on the wire: when the create
    # body omits it, `body.layout` is None — we must NOT pass that to the ORM, or it
    # would try to write NULL against a NOT NULL column. Instead, leave the attribute
    # unset so the DB server_default ('child', migration 0013) fills it. Only assign
    # when the client actually sent a value (which the schema has already validated to
    # be 'pillar' or 'child'; a bogus value 422s before we get here).
    if body.layout is not None:
        page.layout = body.layout
    # nav_area (FOOTERNAV) — the resolved placement ('header' default, or footer/
    # private). Assigned explicitly (not left to the server_default) because the
    # value is meaningful and already cap-gated above.
    page.nav_area = nav_area
    # Hero composition (HERO-01) — same optional-on-the-wire pattern as layout: leave the
    # attribute unset when omitted so the server_default ('simple_text') fills it.
    if body.hero_layout is not None:
        page.hero_layout = body.hero_layout
    if body.hero_media_id is not None:
        page.hero_media_id = body.hero_media_id
    # Hero focal point (D-08) — nullable fractions; only assign when provided at create.
    if body.hero_focal_x is not None:
        page.hero_focal_x = body.hero_focal_x
    if body.hero_focal_y is not None:
        page.hero_focal_y = body.hero_focal_y
    # Hero Text composition (HERO-02) — pruned before it is stored, so an all-blank
    # composition persists as NULL rather than as five empty strings that would read
    # as authored content (PQ-21). The editor prunes too; this is the server backstop.
    pruned_hero_text = prune_hero_text(body.hero_text)
    if pruned_hero_text is not None:
        page.hero_text = pruned_hero_text.model_dump(mode="json")
    # Page-level structured data (BACKLOG-0149) — validated by the schema at the edge;
    # stored as the validated document, never the raw body.
    if body.structured_data is not None:
        page.structured_data = body.structured_data.model_dump(mode="json")
    # Card thumbnail (ALBUM-01) — nullable media ref + own focal point; only assign when
    # provided at create, mirroring the hero fields above.
    if body.thumbnail_media_id is not None:
        page.thumbnail_media_id = body.thumbnail_media_id
    if body.thumbnail_focal_x is not None:
        page.thumbnail_focal_x = body.thumbnail_focal_x
    if body.thumbnail_focal_y is not None:
        page.thumbnail_focal_y = body.thumbnail_focal_y
    # Page mode (ADR-0029) — optional-on-the-wire like layout: leave unset when
    # omitted so the server_default ('navigation') fills it. The schema's coupling
    # validator already guarantees module_key is present when page_mode='module'
    # and absent when 'navigation'; here we additionally require that module_key
    # names a module ACTUALLY installed in this instance. We keep page_mode and
    # module_key coupled on the ORM object so the DB CHECK is never tripped.
    if body.page_mode is not None:
        if body.page_mode == "module":
            _require_installed_module(body.module_key)
            await _require_module_unmounted(session, body.module_key, parent_id)  # M-1
            page.page_mode = "module"
            page.module_key = body.module_key
        else:
            page.page_mode = "navigation"
            page.module_key = None
    # published_at (BLOG-06, AC-06.04). An explicit body value is EDITOR-TIER. The
    # create route is only `require_user` (require_editor is NOT applied here) — so an
    # `author` DOES reach this line (create admits any authenticated role, ADR-0027).
    # Gate the explicit set to editor-tier so an author cannot backdate/forge a post's
    # publication date (_require_editor_for_explicit_published_at). The auto-set branch
    # (create-published stamping now()) stays open to any writer — server clock, not an
    # operator-chosen value. Create currently always stamps status='draft' above, so
    # the auto-set is a forward-safe backstop (e.g. a future create-published path); an
    # explicit value from an editor still wins.
    if body.published_at is not None:
        _require_editor_for_explicit_published_at(_claims)
        _refuse_future_published_at(body.published_at)  # BACKLOG-0454 AC-4
        page.published_at = body.published_at
    elif page.status == "published":
        page.published_at = datetime.now(UTC)
    if page.status == "published":
        page.first_published_at = datetime.now(UTC)  # BACKLOG-0259 — the server's own record
    session.add(page)
    try:
        await session.flush()
    except IntegrityError:
        # Backstop: the partial unique index (prod) caught a race the pre-check
        # missed. Roll back so the per-request commit still completes on the 422.
        await session.rollback()
        _raise_422()

    await session.refresh(page)
    # Tag assignment (UPM-02). `None` = no tags requested; `[]` = explicitly none.
    if body.tag_slugs is not None:
        await _reconcile_tags(session, page.id, body.tag_slugs)
    await schedule_page_warm(session, page)  # BACKLOG-0594: renditions before the first visitor
    return await _to_read(session, page, parent_slug=body.parent_slug, include_drafts=True)


# ---- PUT /order (admin reorder, parent-scoped) ----------------------------
#
# Declared BEFORE PUT /{slug} so the literal `/order` wins path matching.


@router.put(
    "/order",
    response_model=list[PageListItem],
    responses={401: _401_DOC, 403: _403_DOC, 422: _422_DOC},
    summary="Reorder one sibling group (parent-scoped).",
)
async def reorder_pages(
    body: PageOrderUpdate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> list[PageListItem]:
    """Editor-tier+ reorder — AC-CMS01.08, parent-scoped per UPM-01. Gated
    `require_editor` (agency/admin/editor), not `require_user` (ADR-0027): this
    reorders a whole sibling group at once, including pages an `author` may not
    own — it is not a per-page CRUD operation, so it doesn't get the per-object
    ownership carve-out the other write routes below get.

    `parent_slug` names the group (null = top-level; a slug = that pillar's
    children). `order` lists that group's member slugs in desired order.

    Validation (any failure → 422): no duplicates; `parent_slug` resolves to a
    top-level page (when non-null); every slug in `order` belongs to that group;
    none is the home row.
    """
    submitted = body.order

    # 1. Duplicates — purely a property of the input.
    if len(set(submitted)) != len(submitted):
        _raise_422()

    # 2. Resolve the target group.
    parent_id = await _resolve_parent_id(session, body.parent_slug)

    # 3. Existence-within-group + non-home, via one query scoped to the group.
    found = list(
        (
            await session.execute(
                select(Page).where(group_filter(parent_id), Page.slug.in_(submitted))
            )
        )
        .scalars()
        .all()
    )
    found_by_slug = {p.slug: p for p in found}
    if set(found_by_slug) != set(submitted):
        _raise_422()  # a submitted slug isn't a member of this group
    if any(p.is_home for p in found):
        _raise_422()  # the home row is implicit-first; it can't be reordered

    # 4. Apply 0-indexed positions. Bounded by a menu's length; a CASE update is
    # an optimization for later if it ever gets hot — measure first.
    #
    # Only a row whose position CHANGES is written (v1.1.3 cold review #3). Every UPDATE stamps
    # `updated_at` (the ORM's onupdate and the Postgres trigger), and `updated_at` is the version
    # a page PUT is checked against (BACKLOG-0456), so writing the unmoved siblings refused every
    # open editor in the group with "This page changed" after any drag. A page that really moves
    # is still stamped, and an editor open on it is told to reload. That one is a false alarm
    # (sort_order is not in the PUT body, so a stale save could not undo the move), accepted
    # because it is rare, it loses nothing (the edit is kept), and closing it needs a content
    # version separate from `updated_at`, which is a schema decision (Cesar's), not this fix.
    for position, slug in enumerate(submitted):
        if found_by_slug[slug].sort_order == position:
            continue
        await session.execute(
            update(Page)
            .where(Page.slug == slug, group_filter(parent_id))
            .values(sort_order=position)
        )

    # 5. Return the full ordered list (with parent_slug) so the editor refreshes.
    #    This route is gated require_editor (not author-scoped), so it lists
    #    every status with no author_scope filter.
    rows = list((await session.execute(_ordered_select(include_drafts=True))).scalars().all())
    id_to_slug = {p.id: p.slug for p in rows}
    return [
        _list_item(p, id_to_slug.get(p.parent_id) if p.parent_id else None)
        for p in rows
    ]


# ---- update / delete: shared cores + per-address routes -------------------


@router.put(
    "/{slug}",
    response_model=PageRead,
    responses={
        401: _401_DOC,
        403: _403_DOC,
        404: _404_DOC,
        409: _409_PUT_DOC,
        422: _422_DOC,
    },
    summary="Update a top-level page (title, buffers, optional reparent).",
)
async def update_page(
    slug: str,
    body: PageUpdate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> PageRead:
    """Update a top-level page — AC-CMS01.06 + UPM-01 reparent. `author`-tier
    callers may only update a page they created (ADR-0027, `require_page_owner`)."""
    page = await _toplevel_or_404(session, slug, include_drafts=True)
    require_page_owner(page, _claims)
    page = await _apply_update(session, page, body, claims=_claims)
    await schedule_page_warm(session, page)  # BACKLOG-0594
    parent_slug = None
    if page.parent_id is not None:
        parent_slug = (
            await session.execute(select(Page.slug).where(Page.id == page.parent_id))
        ).scalar_one()
    return await _to_read(session, page, parent_slug=parent_slug, include_drafts=True)


@router.put(
    "/{parent_slug}/{child_slug}",
    response_model=PageRead,
    responses={
        401: _401_DOC,
        403: _403_DOC,
        404: _404_DOC,
        409: _409_PUT_DOC,
        422: _422_DOC,
    },
    summary="Update a child page (title, buffers, optional reparent/promote).",
)
async def update_child_page(
    parent_slug: str,
    child_slug: str,
    body: PageUpdate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> PageRead:
    """Update a child page — UPM-01. `author`-tier callers may only update a
    page they created (ADR-0027, `require_page_owner`).

    Reparenting via the body can move the child to another pillar or promote it to
    top-level (parent_slug=null). The response's parent_slug reflects the new
    placement; subsequent reads use the new path.
    """
    child = await _child_or_404(session, parent_slug, child_slug, include_drafts=True)
    require_page_owner(child, _claims)
    child = await _apply_update(session, child, body, claims=_claims)
    await schedule_page_warm(session, child)  # BACKLOG-0594
    new_parent_slug = None
    if child.parent_id is not None:
        new_parent_slug = (
            await session.execute(select(Page.slug).where(Page.id == child.parent_id))
        ).scalar_one()
    return await _to_read(session, child, parent_slug=new_parent_slug, include_drafts=True)


# ---- POST .../rename (admin/editor/owning-author, cascading redirects) ----


@router.post(
    "/{slug}/rename",
    response_model=PageRenameResult,
    responses={
        401: _401_DOC,
        403: _403_DOC,
        404: _404_DOC,
        409: _409_RENAME_TOPLEVEL_DOC,
        422: _422_DOC,
    },
    summary="Rename a top-level page's slug; cascades a 301 for it and every child.",
)
async def rename_page(
    slug: str,
    body: PageRenameRequest,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> PageRenameResult:
    """Rename a top-level page — RENAME-01. `author`-tier callers may only
    rename a page they own (ADR-0027, `require_page_owner`), same as PUT."""
    page = await _toplevel_or_404(session, slug, include_drafts=True)
    require_page_owner(page, _claims)
    return await _rename_and_cascade(
        session, page, body.new_slug, claims=_claims, parent_slug=None
    )


@router.post(
    "/{parent_slug}/{child_slug}/rename",
    response_model=PageRenameResult,
    responses={
        401: _401_DOC,
        403: _403_DOC,
        404: _404_DOC,
        409: _409_REDIRECT_CONFLICT_DOC,
        422: _422_DOC,
    },
    summary="Rename a child page's slug; cascades its own 301.",
)
async def rename_child_page(
    parent_slug: str,
    child_slug: str,
    body: PageRenameRequest,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> PageRenameResult:
    """Rename a child page — RENAME-01. A child has no children of its own, so
    this always writes exactly one redirect. `author`-tier callers may only
    rename a page they own (ADR-0027, `require_page_owner`)."""
    child = await _child_or_404(session, parent_slug, child_slug, include_drafts=True)
    require_page_owner(child, _claims)
    return await _rename_and_cascade(
        session, child, body.new_slug, claims=_claims, parent_slug=parent_slug
    )


@router.delete(
    "/{slug}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={401: _401_DOC, 403: _403_DOC, 404: _404_DOC, 409: _409_HOME_DOC},
    summary="Delete a top-level page. Rejects home and pillars-with-children.",
)
async def delete_page(
    slug: str,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> None:
    """Delete a top-level page — AC-CMS01.07 + UPM-01 (409 HAS_CHILDREN).
    `author`-tier callers may only delete a page they created (ADR-0027)."""
    page = await _toplevel_or_404(session, slug, include_drafts=True)
    require_page_owner(page, _claims)
    await _do_delete(session, page)


@router.delete(
    "/{parent_slug}/{child_slug}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={401: _401_DOC, 403: _403_DOC, 404: _404_DOC},
    summary="Delete a child page.",
)
async def delete_child_page(
    parent_slug: str,
    child_slug: str,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _USER_DEP,
) -> None:
    """Delete a child page — UPM-01. (A child has no children of its own.)
    `author`-tier callers may only delete a page they created (ADR-0027)."""
    child = await _child_or_404(session, parent_slug, child_slug, include_drafts=True)
    require_page_owner(child, _claims)
    await _do_delete(session, child)


# What other code reaches through this module: the router `main.py` mounts, and the card-image
# resolver the blog and ecom modules import from here (it lives in `_pages/card_image` now).
__all__ = ["authored_cover", "load_site_galleries", "resolve_card_image", "router"]
