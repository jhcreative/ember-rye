"""The Alterations Ledger — read the record, and prove a rebuild carried it (ALT-04).

Three endpoints, all read-only. There is no POST/PUT/DELETE that writes an alteration, and
that is the design rather than an omission (ALT-00 D5): alterations are authored by the team
and written by the mechanisms that apply them. This surface is the ticket, not the tools.

## Why this is not just a list view

"Did the rebuild carry everything?" is answered today by page counts and by looking at the
site. That works for content, which is countable and visibly absent when missing. It does not
work for a build configuration: BACKLOG-0046 was a rebuild that reset a client's typeface and
spacing rhythm while every page was present, every count matched, and `rebuild-and-cutover.md`
§3's verification passed. The thing that changed was exactly the thing no count covers.

So `verify` is an instrument, and it is allowed — required — to FAIL. Import warns and
proceeds (ADR-0075) because it is doing work under time pressure and must not strand an
operator mid-cutover; verification exists to say yes or no. A check that cannot fail is
BACKLOG-0024 and BACKLOG-0047, and this repo has had five of that shape in one week.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import manifest_entry
from core.auth import require_editor
from core.db import get_session
from models import Alteration
from schemas.alterations import (
    MANIFEST_SCHEMA_VERSION,
    AlterationManifest,
    AlterationOut,
    ManifestEntry,
    SiteLayer,
    VerifyChange,
    VerifyRequest,
    VerifyResponse,
)

router = APIRouter(prefix="/api/alterations", tags=["alterations"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)


# The ONE public endpoint on this router, and the exception is deliberate: what it serves is
# exactly what every visitor's browser already receives on a public page. Making it admin-only
# would mean the public renderer could not fetch it, which is the whole point of a site layer.
#
# It serves the site layer and NOTHING ELSE — no keys, no dates, no fingerprints, no ledger.
# An anonymous caller learns what CSS the site is painting with, which they could read off the
# page anyway.
@router.get(
    "/site-layer",
    response_model=SiteLayer,
    summary="The site-wide authored CSS and JS (public — the renderer needs it).",
)
async def site_layer(session: AsyncSession = _SESSION_DEP) -> SiteLayer:
    """The `scope='site'` alteration's payload, or empty buffers when there is none.

    EMPTY IS NOT AN ERROR and must not 404: most sites carry no site layer, and a renderer
    that has to treat "no alteration" as a failure would log noise on every brochure install.
    Empty strings are the honest answer — the same distinction `pages.html/js/scss` draws
    between an intentionally empty buffer and a nullable.

    **Serving this does not decide where it RENDERS.** ADR-0076 puts `/login`, `/workbench` and
    every admin surface outside the alteration system entirely, and that refusal lives at the
    emission boundary in the renderer — the one place a new admin route inherits it by
    construction. This endpoint is not that boundary and must not be mistaken for it.
    """
    row = (
        await session.execute(select(Alteration).where(Alteration.scope == "site").limit(1))
    ).scalar_one_or_none()
    payload = row.payload if row else {}
    return SiteLayer(
        css=str(payload.get("css") or ""),
        js=str(payload.get("js") or ""),
    )


@router.get(
    "",
    response_model=list[AlterationOut],
    summary="Every alteration this site carries",
)
async def list_alterations(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, object] = _EDITOR_DEP,
) -> list[Alteration]:
    """The ledger, newest authorship first.

    Sorted `authored_at DESC, key ASC` — the second key is not decoration. Build alterations
    are seeded in one transaction and therefore share an `authored_at` to the microsecond, so
    without a tiebreak the order of the three rows would vary between calls and the table
    would appear to reshuffle itself on every refresh.
    """
    rows = (
        await session.execute(
            select(Alteration).order_by(Alteration.authored_at.desc(), Alteration.key.asc())
        )
    ).scalars()
    return list(rows)


@router.get(
    "/manifest",
    response_model=AlterationManifest,
    summary="The comparison artifact — the three fields that travel",
)
async def alteration_manifest(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, object] = _EDITOR_DEP,
) -> AlterationManifest:
    """What one instance publishes for another to compare against.

    Sorted by `key`, and STABLE: two calls with no intervening change return the same bytes.
    An unstable manifest cannot be compared, so the ordering is part of the contract rather
    than an implementation detail — the same reasoning `sort_rows` encodes for the export.
    """
    rows = (
        await session.execute(select(Alteration).order_by(Alteration.key.asc()))
    ).scalars()
    return AlterationManifest(
        schema_version=MANIFEST_SCHEMA_VERSION,
        generated_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        alterations=[ManifestEntry(**manifest_entry(r)) for r in rows],
    )


@router.post(
    "/verify",
    response_model=VerifyResponse,
    summary="Compare another instance's manifest against this one",
)
async def verify_alterations(
    body: VerifyRequest,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, object] = _EDITOR_DEP,
) -> VerifyResponse:
    """Did this instance carry everything the other one had?

    **Writes nothing.** POST only because the body is too large for a query string.

    Four outcomes, and which of them FAIL is the whole design:

      missing    in their manifest, absent here          → FAILS, the rebuild dropped it
      changed    present both sides, fingerprints differ → FAILS, it is not the same thing
      unapplied  here but `applied_at IS NULL`           → FAILS, carried and not rendering
      extra      here and not there                      → reported, does NOT fail

    `extra` is the alteration equivalent of ADR-0070's module upgrade: an addition cannot lose
    anything, so it is reported rather than refused. Two identically-shaped cases getting
    opposite answers is how an operator learns the rules are arbitrary.

    `unapplied` is the counterpart of ADR-0075. Import WARNED and proceeded on those rows
    because nothing was lost; this is where that debt comes due. Leaving them out would make
    warn-and-proceed into silent loss at the one moment somebody is deliberately checking.
    """
    theirs = {e.key: e for e in body.manifest.alterations}
    rows = (await session.execute(select(Alteration))).scalars().all()
    mine = {r.key: r for r in rows}

    # THE VACUOUS PASS, refused explicitly. Without this, an empty manifest produces no
    # missing and no changed, and the endpoint reports `verified: true` — "nothing was
    # absent, therefore everything arrived". It is the single most likely defect in this
    # story and the most expensive, because it fails in the direction of confidence.
    if not theirs:
        return VerifyResponse(
            verified=False,
            compared_against=0,
            missing=[],
            changed=[],
            extra=sorted(mine),
            unapplied=sorted(k for k, r in mine.items() if r.applied_at is None),
            note=(
                "The supplied manifest is empty, so nothing was compared. This is not a pass: "
                "an empty manifest and a perfectly matching one are indistinguishable by "
                "absence alone."
            ),
        )

    missing = sorted(k for k in theirs if k not in mine)
    changed = [
        VerifyChange(key=k, expected=theirs[k].fingerprint, actual=mine[k].fingerprint)
        for k in sorted(theirs)
        if k in mine and mine[k].fingerprint != theirs[k].fingerprint
    ]
    extra = sorted(k for k in mine if k not in theirs)
    unapplied = sorted(k for k, r in mine.items() if r.applied_at is None)

    verified = not missing and not changed and not unapplied
    notes = []
    if missing:
        notes.append(f"{len(missing)} alteration(s) did not arrive")
    if changed:
        notes.append(f"{len(changed)} arrived but differ")
    if unapplied:
        notes.append(f"{len(unapplied)} carried but not applied here")
    if extra and verified:
        notes.append(f"{len(extra)} present here only — reported, not a failure")

    return VerifyResponse(
        verified=verified,
        compared_against=len(theirs),
        missing=missing,
        changed=changed,
        extra=extra,
        unapplied=unapplied,
        note="; ".join(notes),
    )
