"""Shared by every ecom route file: constants, dependencies, and the helpers more than one
section uses (moved here to break the import cycles between checkout, words and shipping).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import hashlib
import logging
import os
from datetime import datetime

from fastapi import Depends

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import require_editor
from core.db import get_session
from core.health import register_health_field

from .. import authnet
from ..models import (
    EcomConfig,
    EcomRecognition,
    EcomShippingTier,
)
from ..schemas import (
    EcomErrorResponse,
    ReturnPolicyCategory,
)

# BACKLOG-0167 — the gateway mode on `/api/health`, contributed here at import (the generated
# registration block imports this router), so a no-module instance's health stays byte-clean.

register_health_field("payment_env", authnet.payment_env)

# Pinned to the pre-split name, `<package>.router`, so every ecom log line reads exactly as it did
# before BACKLOG-0233 moved the code (the package path depends on where the scaffold vendors it).
_log = logging.getLogger(__name__.rsplit(".", 2)[0] + ".router")


def _env_site_domain() -> str:
    """The public hostname this instance is served on, when it is configured.

    Behind a TLS-terminating proxy the request's own host is still right, but a deployment
    that fronts several names needs the declared one too."""
    return os.environ.get("PUBLIC_SITE_DOMAIN", "").strip()


# The tenant every module row carries. Single-tenant per instance today (ADR-0002); the
# column exists so the shape does not have to change when that stops being true.
_TENANT = "default"

# What a refused coupon says, by reason (ecom08). The reason travels in `detail` too, so a
# client can branch on it; the sentence is what a buyer reads, so it says what to do.
_COUPON_MESSAGES: dict[str, str] = {
    "unknown": "That code is not one we recognise. Check the spelling and try again.",
    "disabled": "That code is no longer active.",
    "not_yet_active": "That code is not active yet.",
    "expired": "That code has expired.",
    "exhausted": "That code has been used as many times as it can be.",
}

# What the buyer actually agreed to, recorded WITH the consent (ADR-0056). Deliberately
# not the Signup block's text: a person buying a ticket is not a person who filled in a
# newsletter form, and the record must say which act it was. Kit creates contacts
# `inactive` and requires a double opt-in, so this consent puts them on the list to
# CONFIRM — it does not conjure a confirmed subscriber out of a purchase.
#
# VERSIONED, because a consent row stores the words verbatim with their version and a version
# must always mean the words it was stored with. Change the words, add a version; never edit
# one (v1 stays exactly as shown until 2026-12-01).
CHECKOUT_CONSENT_TEXTS: dict[str, str] = {
    "checkout-v1": (
        "I understand my email is used for my order, and that I can be added to this "
        "business's email list — which I confirm by email and can leave at any time."
    ),
    "checkout-v2": (
        "I understand my email is used for my order, and that I can be added to this "
        "business's email list, which I confirm by email and can leave at any time."
    ),
    # The SANDBOX list (email module, sandbox.py): nothing is sent, so nothing is promised by
    # email, and the sandbox has no way to leave, so none is offered (Lisa, 2026-12-01).
    "checkout-sandbox-v1": (
        "I understand my email is used for my order, and that I can be added to this "
        "demo's email list. On this demo the sign-up is only recorded on the site, and no "
        "email is sent."
    ),
    # BACKLOG-0576: the demo deletes what its visitors type each time it resets, so its words
    # say how long the address is kept. v1 stays as stored.
    "checkout-sandbox-v2": (
        "I understand my email is used for my order, and that I can be added to this "
        "demo's email list. On this demo the sign-up is only recorded on the site, no email "
        "is sent, and the address is deleted when the demo resets."
    ),
}
CHECKOUT_CONSENT_VERSION = "checkout-v2"
CHECKOUT_CONSENT_TEXT = CHECKOUT_CONSENT_TEXTS[CHECKOUT_CONSENT_VERSION]
SANDBOX_CONSENT_VERSION = "checkout-sandbox-v2"


def consent_version_for(provider: str | None) -> str:
    """The checkout consent a shop shows for its selected list provider."""
    return SANDBOX_CONSENT_VERSION if provider == "sandbox" else CHECKOUT_CONSENT_VERSION


async def active_consent(session: AsyncSession) -> dict[str, str]:
    """The checkout consent this shop shows now, word for word, and its version.

    One helper (BACKLOG-0588), read by `/checkout/terms` and `/payments/config`.
    """
    from modules.email.backend.models import EmailConfig  # ecom requires email (ADR-0054)

    config = (
        await session.execute(select(EmailConfig).where(EmailConfig.tenant_id == _TENANT))
    ).scalar_one_or_none()
    version = consent_version_for(config.provider if config else None)
    return {"version": version, "text": CHECKOUT_CONSENT_TEXTS[version]}


def consent_versions_accepted(provider: str | None) -> frozenset[str]:
    """The versions a checkout on this shop may relay (BACKLOG-0574).

    The one its page shows now, and on a real list `checkout-v1`, which a page rendered before
    v2 still shows. Defends against a buyer relaying another list's words: the sandbox version on
    a Kit shop would put them on a real list under words that say no email is sent, and the
    general words on the sandbox would promise mail the sandbox never sends. The sandbox list is
    new in v1.1.10, so no sandbox page predates its own version.
    """
    current = consent_version_for(provider)
    if current == SANDBOX_CONSENT_VERSION:
        return frozenset({current})
    return frozenset({current, "checkout-v1"})


_404_DOC = {
    "model": EcomErrorResponse,
    "description": "Not found (or a draft / a page that is not a sellable).",
}
_401_DOC = {"model": EcomErrorResponse, "description": "Not authenticated."}
# NB: there is deliberately no `_422_DOC`. This module's only 422 is FastAPI's own
# RequestValidationError, whose body is `{"detail": [...]}`, NOT the AppError envelope.
# Documenting 422 here AT ALL (even with only a description) suppresses FastAPI's
# automatic `HTTPValidationError` schema — so the honest move is to say nothing and let
# the real shape be published.
_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)

# The facet-conditional columns. On write we NULL every one the payload does NOT carry,
# so switching a sellable's facet (physical → service) can never leave a stale physical
# field behind — honest-empty (PQ-5) enforced at the WRITE boundary, not just in the
# schema. A new facet's columns MUST be added here; ADR-0058 §5 admits new nullable
# columns, and this tuple is what keeps them from outliving a facet switch.
_CONDITIONAL_COLS = (
    "bookable",
    "inventory_units",
    "sku",
    "gtin",
    # event facet (M2e)
    "capacity",
    "starts_at",
    "ends_at",
    # where the event is held, for tax (ecom06)
    "event_state",
)
_RECOGNITION_COOKIE = "tlr_known_buyer"


def _hash_token(token: str) -> str:
    """SHA-256 of the recognition token — what is STORED.

    The token is a bearer credential for a name and an address, so the table holds only
    its hash: a database read (a dump, a backup, a support query) yields nothing that can
    be replayed against the recognition endpoint. No salt and no KDF, deliberately — the
    token is 32 bytes from `secrets`, so there is no guessable input to protect and a slow
    hash would only tax the request path.
    """
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def _live_recognition(
    session: AsyncSession, token: str | None, now: datetime
) -> EcomRecognition | None:
    """The token row a cookie names, if it is this tenant's and unexpired; else None.

    One lookup for both of its readers: the recognition endpoint, and a checkout that rotates
    the token (BACKLOG-0528). An expired row is not deleted, so its absence of recognition is
    never mistaken for the absence of a customer.
    """
    if not token:
        return None
    return (
        await session.execute(
            select(EcomRecognition).where(
                EcomRecognition.token_hash == _hash_token(token),
                EcomRecognition.tenant_id == _TENANT,
                EcomRecognition.expires_at > now,
            )
        )
    ).scalar_one_or_none()


# ── The merchant's commerce words (BACKLOG-0180) ───────────────────────────────────────────


async def _config_row(session: AsyncSession) -> EcomConfig | None:
    return (
        await session.execute(select(EcomConfig).where(EcomConfig.tenant_id == _TENANT))
    ).scalar_one_or_none()


# ── Shipping tiers (ecom08) ──────────────────────────────────────────────────────────────


async def _tier_rows(session: AsyncSession) -> list[EcomShippingTier]:
    return list(
        (
            await session.execute(
                select(EcomShippingTier)
                .where(EcomShippingTier.tenant_id == _TENANT)
                .order_by(EcomShippingTier.min_items)
            )
        )
        .scalars()
        .all()
    )


def _return_category(config: EcomConfig | None) -> ReturnPolicyCategory | None:
    """The stored category, narrowed to the three the schema knows. The column is a plain
    string, so an unknown value (a hand edit) reads as unset rather than reaching the page."""
    value = config.return_policy_category if config else None
    return _RETURN_CATEGORIES.get(value) if value else None


_RETURN_CATEGORIES: dict[str, ReturnPolicyCategory] = {
    "finite": "finite",
    "unlimited": "unlimited",
    "not_permitted": "not_permitted",
}


def _lock_not_available(exc: DBAPIError) -> bool:
    """Postgres SQLSTATE 55P03 (`lock_not_available`) — what `FOR UPDATE NOWAIT` raises."""
    orig = exc.orig
    for err in (orig, getattr(orig, "__cause__", None)):
        if (getattr(err, "sqlstate", None) or getattr(err, "pgcode", None)) == "55P03":
            return True
    return False
