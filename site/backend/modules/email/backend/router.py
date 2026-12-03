"""Email-sync module router (ADR-0056, ECOM-FRESH-M1b).

READ THIS BEFORE ADDING A ROUTE. The F2a spine shipped this file deliberately EMPTY, noting that any
route here is a review red flag. That note protected two different things, and only one of them has
changed:

  * ADMIN CONFIG (`/config`) — editor-gated. New in M1b; the "no HTTP surface" claim narrows.
  * THE PUBLIC SIGNUP (`/signup`) — genuinely unauthenticated, and therefore the thing the original
    note was really about. It ships WITH ADR-0056 §8's controls, not before them: a hard rate limit,
    an enumeration-safe response, and a refusal when the site has no destination list. This is the
    first unauthenticated route this module has ever had; it is Orly's BP-6 gate.

Invariants that still hold and are still checkable:
  * NO ROUTE RETURNS CREDENTIAL MATERIAL (§7). `/config` and `/providers` return booleans and the
    non-secret key id.
    `/lists` exists PRECISELY so the browser never needs the key.
  * NO ROUTE MIRRORS WITHOUT A CONSENT ROW. `/signup` goes through `mirror.enqueue_mirror`, which
    writes the consent proof first and refuses without consent — the DB-level invariant, not app
    politeness.
  * NO ROUTE TALKS TO AN ESP ITSELF (EMAIL-F2d). `/lists` used to call `api.kit.com` inline with
    the raw key — a caller outside the seam holding a live credential. It now names a provider and
    gets data back from `registry.fetch_list_targets`; no provider handle reaches this file.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.auth import require_editor
from core.db import async_session_factory, get_session
from core.rate_limit import (
    credential_limiter,
    make_rate_limit_dependency,
    signup_limiter,
)
from schemas.cta_frame import MAX_SIGNUP_HEADING_LEN as _MAX_FORM_TITLE_LEN

from . import credentials, keystore, mirror, notify, registry, specs
from .models import EmailConfig, EmailMirrorJob
from .provider import ProviderRefusedError, ProviderTransientError
from .signup_block import stored_block

router = APIRouter(prefix="/api/modules/email", tags=["email"])

_log = logging.getLogger(__name__)


async def deliver_mirror_job(job_id: uuid.UUID) -> None:
    """Push ONE enqueued mirror job to the ESP — the event-driven trigger (ADR-0056 §4).

    THIS FUNCTION IS THE FIX FOR A SHIPPED, SILENT DATA-LOSS BUG. The signup route wrote the
    consent row and the mirror job, committed, and returned 202 — and nothing ever pushed. The
    seam, the adapters, the registry and the retry state machine were all built and tested, and
    `registry.run_job` had ZERO callers, so every signup was recorded locally and never reached
    the provider. It looked completely healthy from the outside: the visitor was told "check your
    inbox", the consent proof existed, and the job sat `pending` with `attempts = 0` forever.
    (`mirror.py`'s own docstring says the processor is "invoked right after enqueue" — prose
    describing a call that was never written. Verify claims against callers, not comments.)

    SESSION CONTRACT (Cesar's DOD-3 gate, honoured here): this runs on its OWN session, AFTER the
    request's transaction has committed — it is deliberately not handed the request session,
    whose commit would publish a half-finished write. It runs as a FastAPI background task, i.e.
    after the response is sent, so an anonymous visitor never waits on the ESP and a slow
    provider cannot hold the connection open (which on an unauthenticated endpoint would be an
    amplification vector, ADR-0056 §8).

    NOTHING ESCAPES. A failure here must not crash the worker or resurface to the visitor, who
    has already been answered. `process_job` owns the honest outcome — it advances the state
    machine and audits every attempt — so anything that gets past it is logged and dropped. The
    job stays live and a later trigger retries it; the promise recorded at enqueue is unaffected.
    """
    try:
        async with async_session_factory() as session:
            job = await session.get(EmailMirrorJob, job_id)
            if job is None:  # pragma: no cover — the enqueue txn committed before we got here
                return
            await registry.run_job(session, job)
    except Exception:  # a background task must never take the process down
        _log.exception("email: mirror delivery failed for job %s", job_id)


_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)

_TENANT = "default"

# The verbatim string a signup consents to. It NAMES THE DESTINATION ACT (ADR-0056 §5): "specific
# and informed" consent requires the user to know their address goes to a third party, so silent
# egress would be invalid consent. Versioned so a later wording change stays distinguishable in the
# proof trail.
CONSENT_TEXT = (
    "Yes, email me updates and share my email address with our email provider to send them."
)
CONSENT_VERSION = "signup-v1"

# BACKLOG-0548 — THE SANDBOX LIST'S OWN WORDS. On a sandbox list (sandbox.py) nothing is shared
# with a provider and no email is ever sent, so neither the consent above ("share my email address
# with our email provider") nor the success line ("check your inbox to confirm") is true there. A
# demo signup recorded the first and showed the second. The sandbox signup consents to what
# actually happens, in the words the checkout's sandbox consent already uses (ecom
# `checkout-sandbox-v2`), and says so on success. Versioned like every consent: never edit one.
SANDBOX_CONSENT_TEXT = (
    "Yes, add me to this demo's email list. On this demo the sign-up is only recorded on the "
    "site, no email is sent, and the address is deleted when the demo resets."
)
# v2 (BACKLOG-0576): the demo deletes its sign-ups at each reset, and the words say so. v1, which
# never shipped in a release, read: "Yes, add me to this demo's email list. On this demo the
# sign-up is only recorded on the site, and no email is sent."
SANDBOX_CONSENT_VERSION = "signup-sandbox-v2"
SANDBOX_SIGNUP_MESSAGE = (
    "You're on the list. On this demo the sign-up is only recorded on the site, and no email is "
    "sent."
)

# The largest block index a signup may name. A page with more blocks than this is not a page; the
# bound keeps an anonymous caller from handing the route an arbitrary integer to index with.
_MAX_BLOCK_INDEX = 999


class CredentialSlot(BaseModel):
    """One installed key slot, described WITHOUT the key (ADR-0056 §7). `fingerprint` is a
    truncated SHA-256 — enough to tell two keys apart across a rotation, useless to an attacker."""

    slot: str = Field(..., description="'primary' or 'secondary'.")
    fingerprint: str = Field(..., description="Non-secret short hash of the installed key.")
    rotated_at: str = Field(..., description="ISO-8601 moment this slot was last written.")


class EmailConfigRead(BaseModel):
    """What the workbench needs — and nothing more. No credential material (§7)."""

    provider: str | None = Field(
        None, description="Active ESP provider key, e.g. 'kit'. Null until the owner chooses."
    )
    configured: bool = Field(
        ..., description="True when the ACTIVE provider has a usable credential."
    )
    key_id: str | None = Field(None, description="Non-secret key identifier, for rotation/audit.")
    default_list_ref: str | None = Field(
        None, description="The list every signup goes to, or null when unset."
    )
    checkout_list_ref: str | None = Field(
        None,
        description=(
            "The list a checkout consent goes to, or null — which means the signup list "
            "(EMAIL-F3). Buyers get THIS list's confirmation email."
        ),
    )
    key_slots: list[CredentialSlot] = Field(
        default_factory=list,
        description=(
            "Editor-entered keys by slot, newest state first. Empty when the provider's key "
            "comes from the environment (or when there is none)."
        ),
    )
    # BACKLOG-0431. The Signup block editor shows where "Email me when someone signs up" will go.
    # HERE, on the editor-gated config read, and on no public route: the owner's address is not a
    # visitor's business, and a page that rendered it would hand every scraper the inbox that
    # answers wholesale enquiries.
    notify_email: str | None = Field(
        None,
        description=(
            "Where a Signup block's owner notice goes (SIGNUP_NOTIFY_EMAIL, else "
            "ORDER_NOTIFY_EMAIL), or null when neither is set."
        ),
    )


class EmailConfigWrite(BaseModel):
    """A PATCH-shaped body: ABSENT means "leave it alone", empty string means "clear it".

    The distinction is load-bearing, not stylistic. If absent collapsed to "clear", the M1b
    client — which PUTs only `default_list_ref` — would silently un-select the site's provider
    every time someone changed the list. Defaulting a field to a destructive value is how a
    partial write becomes a data-loss bug, so absent is explicitly inert here.

    The list fields still only mean anything TOGETHER with the provider: setting a new `provider`
    clears every stored list regardless of what is sent alongside it (see `write_config`), because
    a list id is meaningful only relative to the provider it was chosen from.

    `checkout_list_ref` (EMAIL-F3) follows the same absent/empty rule as `default_list_ref` — the
    Site tab PUTs one field at a time, and a PUT of one must never touch the other.
    """

    provider: str | None = None
    default_list_ref: str | None = None
    checkout_list_ref: str | None = None


class ProviderList(BaseModel):
    id: str
    name: str


class ProviderOption(BaseModel):
    """One selectable ESP, as the Site tab's picker needs it (EMAIL-F2d).

    Carries the display strings so no UI hardcodes a brand, and the honest connection state so
    the picker can disable what this deploy has no key for instead of offering a choice that
    would fail on save (PQ-18 — the affordance must not lie).
    """

    name: str = Field(..., description="Stable provider key stored on config and audit rows.")
    display_name: str = Field(..., description="Human label, e.g. 'Mailchimp'.")
    target_noun: str = Field(
        ..., description="What this provider calls a list: 'form', 'audience'."
    )
    configured: bool = Field(
        ..., description="True when this deploy carries a usable credential for it."
    )
    key_id: str | None = Field(None, description="Non-secret key identifier, or null.")
    pins_pending_handoff: bool = Field(
        ...,
        description=(
            "True when the adapter pins unconfirmed/pending state on every write. False means "
            "the provider decides double opt-in at the list and we cannot guarantee it."
        ),
    )


class SignupIn(BaseModel):
    """A public signup submission.

    `str` + a conservative pattern, NOT pydantic's `EmailStr` — that would pull in
    `email-validator`, and this codebase already declined that dependency for login
    (`schemas/auth.py`, ADR-0001 spirit: smallest surface that delivers the guarantee).

    But note the difference from login, because it justifies checking shape at all: login does not
    care about shape (a wrong address just fails to match a users row), whereas a signup SHIPS the
    address to a third party. A malformed value there spends the tenant's ESP quota and poisons
    their list, so it is refused at the edge rather than discovered downstream. The pattern is
    deliberately conservative — one @, no whitespace, a dot in the domain — which is not RFC 5322
    and does not pretend to be; the provider's own confirmation is the real validator (ADR-0056 §6),
    and this only rejects the obviously-not-an-address.
    """

    # FORBID, not ignore (BACKLOG-0429). A body carrying `list_ref`, `provider` or anything else
    # this model does not name is a 422, so a caller who tries to choose a destination is told no
    # rather than silently routed somewhere it did not ask for — and a test can prove the refusal.
    model_config = ConfigDict(extra="forbid")

    email: str = Field(..., min_length=3, max_length=254)  # RFC 5321 SMTP envelope max
    # WHICH SIGNUP BLOCK this came from — an identifier, never a destination (BACKLOG-0429). Both
    # or neither: neither is the site's list (a page rendered before 0429, or a caller that names
    # no block); both is "read the list off this stored block".
    page_id: uuid.UUID | None = Field(
        None, description="The page carrying the Signup block. Sent with `block`."
    )
    block: int | None = Field(
        None,
        ge=0,
        le=_MAX_BLOCK_INDEX,
        description="The Signup block's index in that page's blocks. Sent with `page_id`.",
    )
    # The block's TITLE as the visitor saw it (PR review, Cesar · Orly, Medium-1). An index alone
    # goes stale: reorder two Signups and republish, and a tab still open on the old page posts the
    # wholesale form's index onto the newsletter block. The title is public copy the form already
    # shows, so stamping it names nothing new; the server refuses a mismatch instead of routing.
    form_title: str | None = Field(
        None,
        max_length=_MAX_FORM_TITLE_LEN,
        description="The Signup block's title as rendered. Sent with `page_id` and `block`.",
    )

    @model_validator(mode="after")
    def _block_ref_is_whole(self) -> SignupIn:
        sent = (self.page_id is not None, self.block is not None, self.form_title is not None)
        if any(sent) and not all(sent):
            raise ValueError("page_id, block and form_title are sent together or not at all")
        return self

    @field_validator("email")
    @classmethod
    def _shaped_like_an_address(cls, v: str) -> str:
        candidate = v.strip()
        local, _, domain = candidate.partition("@")
        if (
            not local
            or not domain
            or "@" in domain
            or "." not in domain
            or domain.startswith(".")
            or domain.endswith(".")
            or any(ch.isspace() for ch in candidate)
        ):
            raise ValueError("not a valid email address")
        return candidate


class SignupOut(BaseModel):
    """ENUMERATION-SAFE (ADR-0056 §8): identical whether or not we already knew this address, and
    identical whether the mirror deduped or enqueued fresh. A caller cannot use this endpoint to
    discover who is on the list.

    The message is also the HONEST one (§9): the subscriber is unconfirmed until they click the
    provider's confirmation, so it says so. "You're subscribed" would be false at this moment.
    """

    ok: bool = True
    message: str = "Thanks — check your inbox to confirm."


async def _config_row(session: AsyncSession) -> EmailConfig | None:
    return (
        await session.execute(select(EmailConfig).where(EmailConfig.tenant_id == _TENANT))
    ).scalar_one_or_none()


async def _describe_credential(
    session: AsyncSession, provider: str | None
) -> tuple[bool, str | None, list[CredentialSlot]]:
    """Is this provider usable, by which key, and in which slots?

    ONE PRECEDENCE RULE (Orly F-2). "Configured" is answered by `credentials.configured()` from
    INSIDE the registry's resolution — the same function, the same context, that the mirror path
    uses. An earlier version asked a separate question here and got a different answer: a stored,
    verified key reported "not connected" because this path consulted only the environment. The
    config surface and the outbound path must never be able to disagree.

    Slots are reported individually (Orly F-3). Collapsing them to a single `key_id` was
    misleading exactly when it mattered — mid-rotation, when an operator is comparing fingerprints
    to decide whether promotion worked."""
    if not provider:
        return False, None, []
    stored = await keystore.describe(session, tenant_id=_TENANT, provider=provider)
    slots = [
        CredentialSlot(
            slot=slot,
            fingerprint=str(info["fingerprint"]),
            rotated_at=str(info["rotated_at"]),
        )
        for slot in ("primary", "secondary")
        if (info := stored.get(slot))
    ]
    async with registry.resolved_for(session, _TENANT, [provider]):
        usable = credentials.configured(provider)
    # The at-a-glance label is the primary slot's fingerprint. There is no environment label to
    # fall back to any more — one store, one answer (John, 2026-07-31).
    key_id = slots[0].fingerprint if slots else None
    return usable, key_id, slots


async def _read(session: AsyncSession, row: EmailConfig | None) -> EmailConfigRead:
    """Project the config row for the editor. With no provider chosen there is nothing to be
    'configured' about — `configured` is false rather than a credential check against a
    provider nobody selected."""
    provider = row.provider if row else None
    configured, key_id, slots = await _describe_credential(session, provider)
    return EmailConfigRead(
        provider=provider,
        configured=configured,
        key_id=key_id,
        default_list_ref=row.default_list_ref if row else None,
        checkout_list_ref=row.checkout_list_ref if row else None,
        key_slots=slots,
        notify_email=notify.notify_address(notify.current_settings()) or None,
    )


@router.get("/config", response_model=EmailConfigRead)
async def read_config(
    session: Annotated[AsyncSession, _SESSION_DEP],
    _claims: Annotated[dict, _EDITOR_DEP],
) -> EmailConfigRead:
    """The site's email configuration, for the Site tab."""
    return await _read(session, await _config_row(session))


@router.put("/config", response_model=EmailConfigRead)
async def write_config(
    payload: EmailConfigWrite,
    session: Annotated[AsyncSession, _SESSION_DEP],
    _claims: Annotated[dict, _EDITOR_DEP],
) -> EmailConfigRead:
    """Set (or clear) the active provider and its destination list. Upsert on the per-tenant row.

    ORDER MATTERS HERE, so the steps are laid out in the order the rules actually depend on each
    other: RESOLVE what the caller is asking to end up with, then DERIVE the consequences of a
    provider change, and only then VALIDATE the final pair. Validating before deriving was a real
    bug — clearing the provider tripped the "half a destination" guard on the list that the clear
    was about to remove anyway, so un-selecting a provider was impossible.

    Four refusals, each preventing a stored state that would fail later and less visibly:

      * An unknown provider name — 422. The closed spec set is the allowlist; a name not in it
        could otherwise be stored and then fail at every signup.
      * A provider with no credential — 409. Activating an ESP this deploy cannot authenticate to
        would break the site's signup form at the moment of saving, and the editor would have no
        way to know. Refusing here is what lets the picker disable it honestly.
      * A list with no provider — 422. Half a destination: an id with nothing to resolve it
        against (PQ-21 — an incomplete record never persists).
      * A list that is not shaped like the chosen provider's ids — 422. The cross-provider paste.
    """
    row = await _config_row(session)
    previous_provider = row.provider if row else None
    previous_list_ref = row.default_list_ref if row else None
    previous_checkout_ref = row.checkout_list_ref if row else None

    # ── resolve ── absent → keep what is stored; present-but-empty → clear. See
    # `EmailConfigWrite`: defaulting an absent field to a destructive value is how a partial
    # write becomes a data-loss bug.
    provider = (
        previous_provider if payload.provider is None else (payload.provider.strip() or None)
    )
    list_ref = (
        previous_list_ref
        if payload.default_list_ref is None
        else (payload.default_list_ref.strip() or None)
    )
    checkout_ref = (
        previous_checkout_ref
        if payload.checkout_list_ref is None
        else (payload.checkout_list_ref.strip() or None)
    )

    # ── derive ── a list is only ever kept alongside the provider it was chosen from, so
    # changing (or clearing) the provider drops the STORED list and the owner re-picks. But only
    # the stored one: a list sent in the SAME request as a new provider was chosen FOR that
    # provider, and discarding it would make "switch to Mailchimp and pick this audience"
    # impossible in one write. Enforced here rather than trusted to the client, because the
    # client is not the authority on this pairing.
    if provider != previous_provider and payload.default_list_ref is None:
        list_ref = None
    if provider != previous_provider and payload.checkout_list_ref is None:
        checkout_ref = None

    # ── validate the resulting pair ──
    if provider is not None:
        if not specs.has_spec(provider):
            raise HTTPException(
                status_code=422, detail="that email provider is not available in this build"
            )
        usable, _key_id, _slots = await _describe_credential(session, provider)
        if not usable:
            raise HTTPException(
                status_code=409,
                detail="this site has no credential for that email provider yet",
            )
        # A supplied list must at least be SHAPED like one of this provider's ids. Catches the
        # cross-provider paste (a numeric Kit form id sent as a Mailchimp audience) while it is
        # still a correctable mistake, rather than at the first signup — where it would present
        # as a permanent rejection of a real subscriber's consented address. Offline: the
        # adapter's shape rule needs no credential and makes no request.
        for candidate in (list_ref, checkout_ref):
            if candidate is not None and not registry.validate_list_ref(provider, candidate):
                raise HTTPException(
                    status_code=422,
                    detail="that list id is not the right shape for this provider",
                )
    elif list_ref is not None or checkout_ref is not None:
        # Half a destination. Reachable only when the caller EXPLICITLY sent a list with no
        # provider — a provider clear has already dropped the stored one above.
        raise HTTPException(
            status_code=422, detail="choose an email provider before choosing a list"
        )

    if row is None:
        row = EmailConfig(
            id=uuid.uuid4(),
            tenant_id=_TENANT,
            provider=provider,
            default_list_ref=list_ref,
            checkout_list_ref=checkout_ref,
        )
        session.add(row)
    else:
        row.provider = provider
        row.default_list_ref = list_ref
        row.checkout_list_ref = checkout_ref
    await session.commit()
    return await _read(session, row)


@router.get("/providers", response_model=list[ProviderOption])
async def read_providers(
    session: Annotated[AsyncSession, _SESSION_DEP],
    _claims: Annotated[dict, _EDITOR_DEP],
) -> list[ProviderOption]:
    """The ESPs this build carries, with their honest connection state (EMAIL-F2d).

    Names, labels and booleans only — never key material (§7). The `noop` test double is absent
    because it has no spec, so it can never be offered as a choice.
    """
    options: list[ProviderOption] = []
    for spec in specs.selectable_providers():
        configured, key_id, _slots = await _describe_credential(session, spec.name)
        options.append(
            ProviderOption(
                name=spec.name,
                display_name=spec.display_name,
                target_noun=spec.target_noun,
                configured=configured,
                key_id=key_id,
                pins_pending_handoff=spec.pending_handoff is specs.PendingHandoff.PER_REQUEST,
            )
        )
    return options


@router.get("/lists", response_model=list[ProviderList])
async def read_provider_lists(
    session: Annotated[AsyncSession, _SESSION_DEP],
    _claims: Annotated[dict, _EDITOR_DEP],
) -> list[ProviderList]:
    """The ACTIVE provider's lists, by name — so a human never types an opaque id.

    THIS ROUTE IS WHY THE KEY STAYS SERVER-SIDE (§7). The browser needs names to render a picker;
    handing it the credential would put a whole-audience key in a browser. The fetch itself lives
    in the adapter and is reached through `registry.fetch_list_targets`, so this route never holds
    a provider handle or a key (EMAIL-F2d).
    """
    row = await _config_row(session)
    provider = row.provider if row else None
    if provider is None:
        raise HTTPException(status_code=409, detail="no email provider is selected yet")
    usable, _key_id, _slots = await _describe_credential(session, provider)
    if not usable:
        raise HTTPException(status_code=409, detail="the email provider is not configured")
    try:
        targets = await registry.fetch_list_targets(
            provider, session=session, tenant_id=_TENANT
        )
    except ProviderTransientError as exc:
        # Our own words only: an upstream message can embed the request URL, and this response
        # reaches a browser.
        raise HTTPException(
            status_code=502, detail="could not reach the email provider"
        ) from exc
    except ProviderRefusedError as exc:
        raise HTTPException(
            status_code=502, detail="the email provider rejected this request"
        ) from exc
    return [ProviderList(id=target.id, name=target.name) for target in targets]


class CredentialWrite(BaseModel):
    """A key on its way IN. There is no matching read model, and that asymmetry is the point:
    this value is accepted and never returned by any route (ADR-0056 §7)."""

    provider: str
    #: Which rotation slot to write. `secondary` is how a rotation is performed without an
    #: outage: install the new key there, confirm, then promote it to primary and clear it.
    slot: str = "primary"
    #: The key itself. Empty string CLEARS the slot — an explicit un-set, so an operator can
    #: fall back to the environment value without editing the database.
    key: str = ""


async def flush_pending_for(provider: str) -> None:
    """Re-drive every live mirror job for `provider` — the trigger for "the key just arrived".

    Signups taken while a provider had no credential are recorded, audited as `not_configured`,
    and left LIVE rather than dead-lettered, because an operator can still fix the cause. This is
    what fixes them: installing a key is the EVENT, so the queue flushes on the write instead of
    waiting for a sweeper that deliberately does not exist (compute-restraint, ADR-0056 §4).

    Runs as a background task on its own session, after the credential write has committed —
    same contract as `deliver_mirror_job`, and for the same reason. Failures are logged and
    dropped: the operator has already been told their key was accepted, and each job keeps its
    own honest state regardless.
    """
    try:
        async with async_session_factory() as session:
            rows = (
                await session.execute(
                    select(EmailMirrorJob).where(
                        EmailMirrorJob.tenant_id == _TENANT,
                        EmailMirrorJob.provider == provider,
                        EmailMirrorJob.state.in_(("pending", "retrying")),
                    )
                )
            ).scalars().all()
            job_ids = [row.id for row in rows]
        for job_id in job_ids:
            await deliver_mirror_job(job_id)
        if job_ids:
            _log.info(
                "email: flushed %d waiting mirror job(s) for %s after a credential write",
                len(job_ids),
                provider,
            )
    except Exception:  # a background task must never take the process down
        _log.exception("email: could not flush waiting mirror jobs for %s", provider)


@router.put(
    "/credential",
    response_model=EmailConfigRead,
    # Orly F-1: the write triggers an outbound provider call, so an editor loop is an
    # amplification vector against the tenant's own ESP quota. Editor-gated, hence lower severity
    # than the anonymous signup route — but the same shape, so it gets the same treatment.
    dependencies=[Depends(make_rate_limit_dependency(credential_limiter))],
)
async def write_credential(
    payload: CredentialWrite,
    background: BackgroundTasks,
    session: Annotated[AsyncSession, _SESSION_DEP],
    claims: Annotated[dict, _EDITOR_DEP],
) -> EmailConfigRead:
    """Store (or clear) an ESP key entered in the editor — encrypted at rest (EMAIL-F2f).

    WRITE-ONLY BY CONSTRUCTION. The response is the ordinary config projection, which carries a
    boolean and a non-secret fingerprint; nothing here, and no other route, can return a stored
    key. There is deliberately no GET.

    VERIFIED BEFORE IT STANDS. A key is stored, then immediately exercised against the live
    provider through the normal read path; if the provider rejects it, the write is ROLLED BACK
    and the route says so. Without this, a typo'd key would be accepted happily and only surface
    as a permanent rejection of a real subscriber's consented address at the next signup — the
    same class of silent failure that made signups vanish before F2f. Verification uses the
    sanctioned `fetch_list_targets` path rather than a special "try this key" hook, so there is
    no second way to reach a provider with an arbitrary credential.
    """
    provider = payload.provider.strip()
    if not specs.has_spec(provider):
        raise HTTPException(
            status_code=422, detail="that email provider is not available in this build"
        )
    if payload.slot not in ("primary", "secondary"):
        raise HTTPException(status_code=422, detail="unknown credential slot")

    key = payload.key.strip()
    if not key:
        await keystore.clear_key(
            session, tenant_id=_TENANT, provider=provider, slot=payload.slot
        )
        # The value is never audited; only the fact, the actor, and which slot.
        await record_event(
            session,
            action="email.credential.cleared",
            target_id=f"{provider}:{payload.slot}",
            actor=claims.get("sub"),
        )
        await session.commit()
        return await _read(session, await _config_row(session))

    await keystore.store_key(
        session, tenant_id=_TENANT, provider=provider, slot=payload.slot, secret=key
    )
    try:
        await registry.fetch_list_targets(provider, session=session, tenant_id=_TENANT)
    except (ProviderTransientError, ProviderRefusedError) as exc:
        # Roll back the stored key rather than leave a credential the provider will not accept.
        await session.rollback()
        raise HTTPException(
            status_code=422,
            detail="that key was not accepted by the email provider — check it and try again",
        ) from exc

    await record_event(
        session,
        action="email.credential.set",
        target_id=f"{provider}:{payload.slot}",
        actor=claims.get("sub"),
    )
    await session.commit()
    # The key just arrived — flush anything that was waiting on it. Queued AFTER the commit so
    # the background task reads a durable credential on its own session.
    background.add_task(flush_pending_for, provider)
    return await _read(session, await _config_row(session))


@router.post(
    "/signup",
    response_model=SignupOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(make_rate_limit_dependency(signup_limiter))],
)
async def public_signup(
    payload: SignupIn,
    request: Request,
    background: BackgroundTasks,
    session: Annotated[AsyncSession, _SESSION_DEP],
) -> SignupOut:
    """The Signup block's submit target — the module's ONLY unauthenticated route.

    202, not 201: we have accepted the address and recorded consent, but the subscriber is not
    subscribed until they confirm with the provider. 201 would claim we created a subscriber.

    Refuses when the site has no provider OR no destination list, rather than mirroring nowhere —
    a signup that silently goes nowhere is the dishonest failure this whole primitive exists to
    avoid (§9). Both halves are required because a destination is the PAIR; neither alone names
    a place an address can go.

    THE LIST IS THE BLOCK'S, OR THE SITE'S — NEVER THE REQUEST'S (BACKLOG-0429). A request that
    names its block (`page_id` + `block`) goes to the list stored on that block when an editor
    set one, else the site's signup list; a request that names no block goes to the site's list,
    as every signup did before 0429. `SignupIn` forbids any other field, so a body carrying a
    list id is a 422. See `signup_block.stored_block` for what that defends against.

    THE OWNER'S NOTICE (BACKLOG-0431). When the stored block has `notify_owner`, one email goes to
    the owner per ACCEPTED signup — queued after the commit, as a background task, so it can never
    change this response. "Accepted" excludes the dedupe: an address with a live job already on
    this list is the same signup arriving twice (a double click, a resubmit) and sends nothing
    more. Once that earlier job has finished, signing up again is a new signup and does notify. A
    request naming no block has no block to ask for a notice, so it never sends one.
    """
    row = await _config_row(session)
    if row is None or not row.provider:
        raise HTTPException(
            status_code=409, detail="this site has no email list configured yet"
        )
    stored = (
        await stored_block(session, payload.page_id, payload.block, payload.form_title)
        if payload.page_id is not None
        and payload.block is not None
        and payload.form_title is not None
        else None
    )
    block_list_ref = stored.list_ref if stored is not None else None
    list_ref = block_list_ref or row.default_list_ref
    if not list_ref:
        raise HTTPException(
            status_code=409, detail="this site has no email list configured yet"
        )
    # A block's list was chosen against the provider active THEN. If the site has since switched
    # provider (a Kit form id under Mailchimp), refuse now rather than enqueue a job the adapter
    # can only reject — the visitor gets an honest no instead of a "check your inbox" that never
    # arrives. The site list needs no check here: `write_config` shape-checks it on save.
    if block_list_ref is not None and not registry.validate_list_ref(row.provider, block_list_ref):
        raise HTTPException(
            status_code=409, detail="this signup form's list does not match the email provider"
        )
    sandbox = row.provider == "sandbox"  # BACKLOG-0548: the sandbox's own words, both ends
    enqueued = await mirror.enqueue_mirror(
        session,
        mirror.ConsentInput(
            tenant_id=_TENANT,
            # The consumer owns this reference; for a public signup the address IS the reference
            # (there is no account to point at).
            contact_ref=payload.email,
            email=payload.email,
            consent=True,
            consent_text=SANDBOX_CONSENT_TEXT if sandbox else CONSENT_TEXT,
            consent_version=SANDBOX_CONSENT_VERSION if sandbox else CONSENT_VERSION,
            # Denormalized onto the consent row and the job at enqueue: this signup's destination
            # is fixed HERE, so a later provider switch in the editor can never redirect it. The
            # list is the one actually used — the block's when it named one (BACKLOG-0429).
            provider=row.provider,
            list_ref=list_ref,
            source_surface="signup-block",
        ),
    )
    await session.commit()
    # THE TRIGGER (ADR-0056 §4): event-driven, on the write — no cron, no polling. Queued only
    # AFTER the commit above, so the background task reads a durable job on its own session.
    # A DEDUPED enqueue is skipped: it returned an already-live job that another request is
    # delivering, and pushing it again would be a second outbound call for one subscriber.
    if not enqueued.deduped:
        background.add_task(deliver_mirror_job, enqueued.job_id)
        # After the delivery, and only for a fresh signup: a dedupe already told the owner once.
        if stored is not None and stored.notify_owner:
            background.add_task(
                notify.send_signup_notice,
                notify.SignupNotice(
                    consent_id=enqueued.consent_id,
                    page_title=stored.page_title,
                    email=payload.email,
                    list_ref=list_ref,
                    own_list=block_list_ref is not None,
                    at=datetime.now(UTC),
                ),
            )
    # Deliberately the SAME response on a fresh enqueue and on a dedupe — see SignupOut.
    return SignupOut(message=SANDBOX_SIGNUP_MESSAGE) if sandbox else SignupOut()
