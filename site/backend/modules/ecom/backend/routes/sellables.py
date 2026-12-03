"""The sellable read/write surface (M2b read, M2d write).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Request, Response, status
from fastapi.exceptions import RequestValidationError

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import authenticated_claims_or_none
from core.errors import AppError
from models import Media, Page, SiteSettings
from routers.pages import load_site_galleries, resolve_card_image

from ..commerce import derive_availability, format_price
from ..feeds import reviews_rating_by_page
from ..models import (
    EcomOptionValue,
    EcomSellableVariant,
    SellableExt,
)
from ..schemas import (
    AddonRead,
    AvailabilityRead,
    EventRead,
    FoldIn,
    PhysicalGoodRead,
    SellableExtIn,
    ServiceRead,
    VariantsIn,
    sellable_read_from_row,
)
from ._common import _401_DOC, _404_DOC, _CONDITIONAL_COLS, _EDITOR_DEP, _SESSION_DEP, _TENANT

router = APIRouter()

# NB `gallery_name` is deliberately NOT in that tuple. Every facet can have pictures, so
# the chosen gallery survives a facet switch — turning a product from a physical good into
# a service keeps its images, which is what an author would expect (ECOM-GAL-01).


async def _reject_unknown_gallery(session: AsyncSession, gallery_name: str | None) -> None:
    """422 a `gallery_name` that does not name one of THIS SITE's gallery bindings.

    PQ-21 at the write boundary: a pointer to a binding that does not exist is incomplete
    structured data, and storing it would produce exactly the class of silence this story
    exists to remove — a choice the editor accepted, reported as saved, and that renders
    nothing. The shape check in the schema cannot do this: whether a name resolves is a
    fact about the PAGE, which the payload does not carry.

    Raised as a `RequestValidationError` rather than an `AppError` on purpose. That is the
    422 body FastAPI's own validation produces (`{"detail": [{"loc", "msg", "type"}]}`),
    which is the shape the Commerce tab already parses to anchor a message under the
    offending control (`fieldErrorsFrom`) — so this refusal lands on the gallery field like
    every other field error instead of arriving as a bare toast (PQ-12, DOD-5).

    An empty registry is the common case for this refusal in practice: an author choosing a
    gallery on a site that has none is the state the Commerce control's own empty copy is
    there to prevent, and this is the backstop behind it.
    """
    if gallery_name is None:
        return
    # BACKLOG-0124 — check the SITE registry, because that is what the RENDERER resolves.
    # This used to read `page.galleries`, a page-owned copy that BIND-01 (2026-08-17)
    # superseded: `galleryResolverFor` in `render-page.server.ts` takes the site-wide list
    # directly. The two disagreeing produced the worst pair of outcomes — a legitimate site
    # gallery REFUSED at the API (the rockstarblends import hit this and had to write both
    # copies to get product photos), and a page-only gallery ACCEPTED and then rendered as
    # nothing. A validator must answer the same question the renderer asks.
    bindings = (await session.execute(select(SiteSettings.galleries))).scalar_one_or_none() or []
    names = {
        binding.get("name")
        for binding in bindings
        if isinstance(binding, dict)  # jsonb is opaque at the DB layer; validated at core's edge
    }
    if gallery_name in names:
        return
    raise RequestValidationError(
        [
            {
                "type": "value_error",
                "loc": ("body", "gallery_name"),
                "msg": (
                    "No gallery named this exists on this site. Choose one of the site's "
                    "galleries, or None."
                ),
                "input": gallery_name,
            }
        ]
    )


async def _reject_bad_addon(
    session: AsyncSession, page_id: uuid.UUID, addon_page_id: uuid.UUID | None
) -> None:
    """422 an `addon_page_id` that cannot be offered: this page itself, a page that is not a
    sellable, or a sellable that is not a physical good (a service or an event is not a
    thing that rides along in a box). Same 422 body shape as the gallery check — FastAPI's
    request-validation shape, so a client reads one error grammar for the whole body."""
    if addon_page_id is None:
        return
    reason: str | None = None
    if addon_page_id == page_id:
        reason = "a sellable cannot be its own add-on"
    else:
        other = await session.get(SellableExt, addon_page_id)
        if other is None:
            reason = "addon_page_id does not name a sellable on this site"
        elif other.sellable_kind != "physical_good":
            reason = f"an add-on must be a physical good, not a {other.sellable_kind}"
    if reason is not None:
        raise RequestValidationError(
            [
                {
                    "type": "value_error",
                    "loc": ("body", "addon_page_id"),
                    "msg": f"Value error, {reason}",
                    "input": str(addon_page_id),
                }
            ]
        )


async def _addon_read_for(session: AsyncSession, row: SellableExt) -> AddonRead | None:
    """Resolve the named add-on for the product page's read, or None.

    None when nothing is named, when the add-on's page is not published (an unpublished
    add-on is not on offer — the storefront never sees a draft through a neighbour), or
    when its row has gone (the FK sets the pointer null on delete; this is the same
    answer a beat earlier). The add-on's availability is derived from ITS row, the same
    way its own page derives it (ADR-0058 §5 rule 8) — sold-out chains say so."""
    if row.addon_page_id is None:
        return None
    page = await session.get(Page, row.addon_page_id)
    other = await session.get(SellableExt, row.addon_page_id)
    if (
        page is None
        or other is None
        or page.status != "published"
        or other.sellable_kind != "physical_good"
    ):
        return None
    av = derive_availability("physical_good", inventory_units=other.inventory_units)
    image_media_id, _fx, _fy = resolve_card_image(page, await load_site_galleries(session))
    return AddonRead(
        page_id=other.page_id,
        slug=page.slug,
        title=page.title,
        sellable_kind="physical_good",
        price_cents=other.price_cents,
        price_display=format_price(other.price_cents, other.currency),
        availability=AvailabilityRead(display=av.display, schema_org=av.schema),
        image_media_id=image_media_id,
    )


async def _variants_for(session: AsyncSession, page_id: uuid.UUID) -> list[EcomSellableVariant]:
    """Every variant row for one sellable, in the author's order (ECOM-FRESH-M2g).

    A sellable with no variants gets an empty list and reads exactly as it did before this
    story — which is AC-M2g.03, and the reason the read model carries the collections on
    its BASE rather than behind a flag.
    """
    result = await session.execute(
        select(EcomSellableVariant)
        .where(EcomSellableVariant.page_id == page_id)
        .order_by(EcomSellableVariant.position, EcomSellableVariant.option_1_value)
    )
    return list(result.scalars().all())


async def _option_values_for(session: AsyncSession, page_id: uuid.UUID) -> list[EcomOptionValue]:
    """Every value decoration for one sellable (ECOM-VAR-01) — pictures, and the price-only
    set's values — in the author's order. Empty for most sellables, and an empty list reads
    exactly as before this story."""
    result = await session.execute(
        select(EcomOptionValue)
        .where(EcomOptionValue.page_id == page_id)
        .order_by(EcomOptionValue.position, EcomOptionValue.option_value)
    )
    return list(result.scalars().all())


async def _option_values_by_page(
    session: AsyncSession, page_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[EcomOptionValue]]:
    """The same, batched for a list of pages — one query, not one per card."""
    out: dict[uuid.UUID, list[EcomOptionValue]] = {}
    if not page_ids:
        return out
    for ov in (
        (
            await session.execute(
                select(EcomOptionValue)
                .where(EcomOptionValue.page_id.in_(page_ids))
                .order_by(EcomOptionValue.position, EcomOptionValue.option_value)
            )
        )
        .scalars()
        .all()
    ):
        out.setdefault(ov.page_id, []).append(ov)
    return out


@router.get(
    "/sellables/{page_id}",
    response_model=ServiceRead | PhysicalGoodRead | EventRead,
    responses={404: _404_DOC},
)
async def read_sellable(
    page_id: uuid.UUID,
    request: Request,
    preview: bool = False,
    session: AsyncSession = _SESSION_DEP,
) -> ServiceRead | PhysicalGoodRead | EventRead:
    """Public read of one sellable = its core page + its `sellable_ext` extension.

    Payment-adjacent and disclosure-sensitive; per the pedagogical-comments standard
    the why is spelled out.

    DRAFT VISIBILITY (AC-M2b.08 — Orly's gate). This route mirrors core
    `routers/pages.py::get_page` EXACTLY: a draft sellable 404s for the public, and is
    revealed ONLY when the caller BOTH asks to preview (`?preview=1`) AND presents a
    valid, current session cookie (`authenticated_claims_or_none` — the same
    non-raising read-side auth helper core uses; deliberately NOT a new mechanism).

    What each half of the gate defends against:
      - The COOKIE is the credential. `preview` is a plain query flag any visitor can
        type, so an anonymous `?preview=1` MUST still 404 — otherwise the whole draft
        catalogue (unreleased sellables, unannounced prices) is one query string away
        from public. That is the ADR-0028 draft-visibility boundary.
      - The PREVIEW FLAG is what stops the content leak core hit in D-03: gating on
        cookie-presence ALONE leaked drafts at their real URL, because the public SSR
        render path forwards the visitor's cookie — a merely-authenticated user
        browsing the site would have been served draft commerce data as if published.
      - Like core (ADR-0027), preview is NOT author-scoped: any internal role may
        preview any sellable, mirroring the anonymous published view.

    This shape is E7's, salvaged deliberately. E7 shipped the narrower gate
    (`status != "published"` with no preview escape) and needed a whole retrofit story
    (ECOM-E1a) to fix it, because sellables are authored as drafts and the editor
    could not read back what it had just written. Landing the corrected gate in the
    FIRST story is the lesson, not a coincidence.

    A core page with no `sellable_ext` row is not a sellable, so it is also a 404 —
    the read never returns 200 with an empty body (PQ-5, honest status). That holds
    for editors under preview too: preview widens the LIFECYCLE gate, never the
    is-this-a-sellable gate.
    """
    include_drafts = preview and (await authenticated_claims_or_none(request, session)) is not None
    page = await session.get(Page, page_id)
    if page is None or (page.status != "published" and not include_drafts):
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    row = await session.get(SellableExt, page_id)
    if row is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    read = sellable_read_from_row(
        row,
        variants=await _variants_for(session, page_id),
        option_values=await _option_values_for(session, page_id),
        addon=await _addon_read_for(session, row),
        # ECOM-PDP-01 — the page's rating, by the card's derivation (one truth, PQ-5).
        rating=(await reviews_rating_by_page(session, [page_id])).get(page_id),
    )
    # The stored pointer is the EDITOR's to see (it round-trips a draft target on the Commerce
    # tab). Anonymous readers get it only when it resolved — otherwise it names a draft page's
    # id to the public, which is a small leak of a thing that is not on offer (Cesar's review,
    # 2026-09-17; Orly's axis).
    if not include_drafts and read.addon is None:
        read = read.model_copy(update={"addon_page_id": None})
    return read


@router.put(
    "/sellables/{page_id}",
    response_model=ServiceRead | PhysicalGoodRead | EventRead,
    responses={401: _401_DOC, 404: _404_DOC},
)
async def upsert_sellable(
    page_id: uuid.UUID,
    body: SellableExtIn,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ServiceRead | PhysicalGoodRead | EventRead:
    """Editor upsert of a sellable's commerce extension (M2d write path).

    The page must exist (404 otherwise — a `sellable_ext` row cannot precede its page).
    The row is created if absent (a plain core page BECOMING a sellable) or updated if
    present. FastAPI validates `body` against the discriminated union first, so a
    facet-mismatched or incomplete payload never reaches here — it is a 422.

    AUTHORIZATION IS CORE'S RULE, NOT A MODULE RULE (AC-M2d.05). `require_editor` is the
    same dependency core's own page writes use; this module invents no role, no bypass
    and no second notion of who may edit. A module that grew its own authorization would
    be a second place to get authorization wrong.

    NOT DRAFT-FILTERED, deliberately: an editor edits drafts. That is the whole point,
    and the read agrees — a draft is readable back under `?preview=1` + cookie, which is
    the pairing E7 got wrong and had to retrofit (ECOM-E1a).

    THE FACET SWITCH IS THE SUBTLE PART. Every conditional column is NULLed before the
    payload is overlaid, so turning a physical good into a service does not leave
    `inventory_units` behind on a row that no longer has a concept of inventory. Without
    this, the DB (which is deliberately permissive — ADR-0058 Consequences) would carry
    an incoherent row that the API itself created.

    422 BODY SHAPE: raised by FastAPI's own request validation, so its body is
    `{"detail": [{"loc", "msg", "type"}]}`, NOT the AppError envelope. No
    `RequestValidationError` handler is registered in core, so nothing rewrites it. The
    AppError envelope remains authoritative for 401 and 404, which ARE raised as one.
    """
    page = await session.get(Page, page_id)
    if page is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)

    await _reject_unknown_gallery(session, body.gallery_name)
    await _reject_bad_addon(session, page_id, body.addon_page_id)

    fields: dict[str, Any] = {col: None for col in _CONDITIONAL_COLS}
    fields.update(body.model_dump())

    row = await session.get(SellableExt, page_id)
    if row is None:
        row = SellableExt(page_id=page_id, **fields)
        session.add(row)
    else:
        for key, value in fields.items():
            setattr(row, key, value)
    await session.flush()
    return sellable_read_from_row(
        row,
        variants=await _variants_for(session, page_id),
        option_values=await _option_values_for(session, page_id),
        addon=await _addon_read_for(session, row),
    )


@router.put(
    "/sellables/{page_id}/variants",
    response_model=ServiceRead | PhysicalGoodRead | EventRead,
    responses={401: _401_DOC, 404: _404_DOC},
)
async def replace_variants(
    page_id: uuid.UUID,
    body: VariantsIn,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ServiceRead | PhysicalGoodRead | EventRead:
    """Replace a sellable's whole option matrix (ECOM-FRESH-M2g).

    REPLACE, not append. A set is what an author edits — adding a size changes the matrix —
    and a partial update would leave the storefront rendering a combination nobody chose.
    Wholesale replacement is also what makes the two-option-set cap enforceable in one
    place; `VariantsIn` refuses a third set, mismatched sets, and a duplicated combination
    before anything is written.

    THE COUNT IS FACET-CONDITIONAL, and that check lives HERE rather than in Pydantic
    because only the route knows the facet: a physical good's variant must state its units
    and an event section its seats (they are what AC-M2g.11 makes authoritative), while a
    service has no countable resource at all and a number there would be a fabrication.
    Same split the checkout's shipping rule uses, for the same reason.

    Sending an empty list is how an author removes variants: the sellable reverts to its
    extension-level price and count, exactly what it had before the matrix existed.
    """
    row = await session.get(SellableExt, page_id)
    if row is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)

    counted = row.sellable_kind in ("physical_good", "event")
    for variant in body.variants:
        if counted and variant.count_available is None:
            raise AppError(
                "VARIANT_COUNT_REQUIRED",
                status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                message=(
                    "Each combination needs its own stock number — that is what makes "
                    "one size selling out leave the others alone."
                ),
            )
        if not counted and variant.count_available is not None:
            raise AppError(
                "VARIANT_COUNT_NOT_APPLICABLE",
                status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                message="A service has nothing to count, so its options carry no stock number.",
            )

    # A PICTURE MUST EXIST TO BE POINTED AT (ECOM-VAR-01). The column is a real FK, so the
    # database would refuse a stranger anyway — but as a 500, not as a sentence the editor
    # can show. Checked once per distinct id, before anything is deleted.
    image_ids = {ov.image_media_id for ov in body.option_values if ov.image_media_id is not None}
    for media_id in image_ids:
        if await session.get(Media, media_id) is None:
            raise AppError(
                "OPTION_IMAGE_UNKNOWN",
                status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                message="One of the option pictures is not in the media library.",
            )
    existing = await _variants_for(session, page_id)
    for old in existing:
        await session.delete(old)
    for old_value in await _option_values_for(session, page_id):
        await session.delete(old_value)
    await session.flush()

    row.price_only_key = body.price_only_key
    for position, ov in enumerate(body.option_values):
        session.add(
            EcomOptionValue(
                page_id=page_id,
                tenant_id=_TENANT,
                option_key=ov.key,
                option_value=ov.value,
                position=position,
                image_media_id=ov.image_media_id,
                price_delta_cents=ov.price_delta_cents,
            )
        )

    for position, variant in enumerate(body.variants):
        session.add(
            EcomSellableVariant(
                page_id=page_id,
                tenant_id=_TENANT,
                option_1_key=variant.option_1_key,
                option_1_value=variant.option_1_value,
                option_2_key=variant.option_2_key,
                option_2_value=variant.option_2_value,
                price_cents=variant.price_cents,
                count_available=variant.count_available,
                # The author's order, kept: sorting by value would put Large before Small.
                position=position,
            )
        )
    await session.flush()
    return sellable_read_from_row(
        row,
        variants=await _variants_for(session, page_id),
        option_values=await _option_values_for(session, page_id),
        addon=await _addon_read_for(session, row),
    )


@router.put(
    "/sellables/{page_id}/fold",
    response_model=ServiceRead | PhysicalGoodRead | EventRead,
    responses={401: _401_DOC, 404: _404_DOC},
)
async def replace_fold(
    page_id: uuid.UUID,
    body: FoldIn,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ServiceRead | PhysicalGoodRead | EventRead:
    """Replace the sellable's FOLD — the pitch beside the cover and the product gallery
    (v0.9.83 item 2; the gallery joined on John's "how do I set a product gallery?").

    ITS OWN ENDPOINT, not fields on the whole-record PUT: the fold is authored on the
    Sellable tab and the record on the Commerce tab, each with its own autosave. One body
    for both would let whichever tab saved last restate the other's stale copy of a field
    — the clobber FORMS-02's tab-switch save exists to prevent. Here the band writes its two
    fields and touches nothing else.

    The pitch nodes are validated at the edge by core's own `SectionContentNode` union — the
    same shapes, limits and escaping contract as a Section's body. An empty list clears the
    pitch (stored NULL, read null). The gallery name must resolve in the SITE registry, the
    same check the whole-record PUT makes (`_reject_unknown_gallery`), because that registry
    is what the renderer resolves against (BACKLOG-0124).
    """
    row = await session.get(SellableExt, page_id)
    if row is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    await _reject_unknown_gallery(session, body.gallery_name)
    row.pitch = [n.model_dump(mode="json", exclude_none=True) for n in body.pitch] or None
    row.gallery_name = body.gallery_name
    await session.flush()
    return sellable_read_from_row(
        row,
        variants=await _variants_for(session, page_id),
        option_values=await _option_values_for(session, page_id),
        addon=await _addon_read_for(session, row),
    )


@router.delete(
    "/sellables/{page_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={401: _401_DOC, 404: _404_DOC},
)
async def delete_sellable(
    page_id: uuid.UUID,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> Response:
    """Remove a page's commerce extension. THE PAGE SURVIVES (AC-M2d.06).

    This is the "stop selling this, keep the page" act, and the distinction matters
    enough to be its own endpoint rather than a flag: deleting the extension reverts a
    sellable to a plain child page of /shop — its title, blocks, images, SEO and URL all
    intact — which is exactly what `alembic downgrade ecom@base` does for every sellable
    at once (ADR-0040 §A3). Deleting the PAGE is core's operation and is not reachable
    from here; a module must not be able to destroy a core page as a side effect of
    dropping its own row.

    Idempotent: removing an extension that is already gone is a 404, not a 500 — the
    caller learns the truth (there is nothing here) rather than a stack trace.
    """
    row = await session.get(SellableExt, page_id)
    if row is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    await session.delete(row)
    await session.flush()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
