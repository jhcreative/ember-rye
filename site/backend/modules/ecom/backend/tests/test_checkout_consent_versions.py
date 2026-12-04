"""The checkout consent, versioned (Lisa and Angela, 2026-12-01; ecom22).

A consent row stores the words verbatim with their version, so a version must always mean the
words it was stored with: v1 keeps its text, v2 is the general text, and the sandbox list has
its own. The page renders the active one from GET /payments/config, relays its version on
checkout, and the capture at settle stores THAT version's words.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend import authnet, payments
from modules.ecom.backend.models import EcomTransaction, SellableExt
from modules.ecom.backend.routes._common import (
    CHECKOUT_CONSENT_TEXT,
    CHECKOUT_CONSENT_TEXTS,
    CHECKOUT_CONSENT_VERSION,
    SANDBOX_CONSENT_VERSION,
    consent_version_for,
)
from modules.ecom.backend.tests import test_esp_on_settle_0337 as settle_tests
from modules.email.backend.models import EmailConfig, EmailConsent, EmailMirrorJob

CHECKOUT = "/api/modules/ecom/checkout"
CONFIG = "/api/modules/ecom/payments/config"
inline_keys = settle_tests.inline_keys
pushes = settle_tests.pushes

V1 = (
    "I understand my email is used for my order, and that I can be added to this "
    "business's email list — which I confirm by email and can leave at any time."
)
V2 = (
    "I understand my email is used for my order, and that I can be added to this business's "
    "email list, which I confirm by email and can leave at any time."
)
SANDBOX_V1 = (
    "I understand my email is used for my order, and that I can be added to this demo's email "
    "list. On this demo the sign-up is only recorded on the site, and no email is sent."
)
SANDBOX = (
    "I understand my email is used for my order, and that I can be added to this demo's email "
    "list. On this demo the sign-up is only recorded on the site, no email is sent, and the "
    "address is deleted when the demo resets."
)


def test_v1_still_means_the_words_it_was_stored_with() -> None:
    assert CHECKOUT_CONSENT_TEXTS["checkout-v1"] == V1


def test_v2_is_the_general_consent() -> None:
    assert CHECKOUT_CONSENT_VERSION == "checkout-v2"
    assert CHECKOUT_CONSENT_TEXT == CHECKOUT_CONSENT_TEXTS["checkout-v2"] == V2
    assert consent_version_for("kit") == consent_version_for(None) == "checkout-v2"


def test_the_sandbox_list_has_its_own_words_and_version() -> None:
    assert SANDBOX_CONSENT_VERSION == "checkout-sandbox-v2"
    assert consent_version_for("sandbox") == "checkout-sandbox-v2"
    # BACKLOG-0576 #4: the words say how long the address is kept; v1 keeps its own words.
    assert CHECKOUT_CONSENT_TEXTS["checkout-sandbox-v2"] == SANDBOX
    assert CHECKOUT_CONSENT_TEXTS["checkout-sandbox-v1"] == SANDBOX_V1


async def _shop(db: AsyncSession, provider: str, list_ref: str) -> Page:
    db.add(EmailConfig(tenant_id="default", provider=provider, default_list_ref=list_ref))
    page = Page(slug=f"night-{uuid.uuid4().hex[:8]}", title="A night", status="published")
    db.add(page)
    await db.flush()
    db.add(
        SellableExt(
            page_id=page.id, sellable_kind="service", price_cents=3500, currency="USD",
            bookable="offered",
        )
    )
    await db.commit()
    return page


@pytest.mark.parametrize(
    ("provider", "list_ref", "version", "text"),
    [("kit", "list-1", "checkout-v2", V2), ("sandbox", "sandbox", "checkout-sandbox-v2", SANDBOX)],
)
async def test_the_payment_config_exposes_the_words_to_render(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    provider: str,
    list_ref: str,
    version: str,
    text: str,
) -> None:
    await _shop(db_session, provider, list_ref)
    res = await anon_client.get(CONFIG)
    assert res.status_code == 200, res.text
    assert res.json()["consent"] == {"version": version, "text": text}


async def test_an_unknown_version_is_refused_not_stored(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session, "kit", "list-1")
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "visitor@example.test",
            "lines": [{"page_id": str(page.id), "quantity": 1}],
            "consent_version": "checkout-v9",
        },
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "CONSENT_VERSION_UNKNOWN"
    assert (await db_session.execute(select(EcomTransaction))).scalars().first() is None


@pytest.mark.parametrize(
    ("provider", "list_ref", "foreign"),
    [
        # BACKLOG-0574: the sandbox's words ("no email is sent") on a real Kit list.
        ("kit", "list-1", "checkout-sandbox-v2"),
        ("kit", "list-1", "checkout-sandbox-v1"),
        # And the reverse: the general words promise mail the sandbox never sends.
        ("sandbox", "sandbox", "checkout-v2"),
        ("sandbox", "sandbox", "checkout-v1"),
        ("sandbox", "sandbox", "checkout-sandbox-v1"),  # never shipped; the page shows v2
    ],
)
async def test_another_lists_version_is_refused_not_stored(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    provider: str,
    list_ref: str,
    foreign: str,
) -> None:
    """A version this build knows, but not one THIS shop's page shows, is a 400 (0574)."""
    page = await _shop(db_session, provider, list_ref)
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "visitor@example.test",
            "lines": [{"page_id": str(page.id), "quantity": 1}],
            "consent_version": foreign,
        },
    )
    assert res.status_code == 400, res.text
    assert res.json()["error"]["code"] == "CONSENT_VERSION_UNKNOWN"
    assert (await db_session.execute(select(EcomTransaction))).scalars().first() is None


@pytest.mark.parametrize(
    ("provider", "list_ref", "own"),
    [("kit", "list-1", "checkout-v2"), ("sandbox", "sandbox", "checkout-sandbox-v2")],
)
async def test_the_shops_own_version_passes(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    provider: str,
    list_ref: str,
    own: str,
) -> None:
    page = await _shop(db_session, provider, list_ref)
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "visitor@example.test",
            "lines": [{"page_id": str(page.id), "quantity": 1}],
            "consent_version": own,
        },
    )
    assert res.status_code == 201, res.text
    txn = (await db_session.execute(select(EcomTransaction))).scalars().one()
    assert txn.consent_version == own


@pytest.mark.parametrize("relayed", ["checkout-v1", "checkout-v2", None])
async def test_the_consent_row_stores_the_version_the_page_rendered(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
    relayed: str | None,
) -> None:
    """A page that rendered v1 gets v1's words on the row, v2 gets v2's. A page that sent no
    version showed no consent words, so NOTHING is recorded and the buyer joins no list: the
    order still goes through (Nathan, 2026-12-01), never under words the buyer did not see."""
    page = await _shop(db_session, "kit", "list-1")
    body: dict[str, Any] = {
        "email": "visitor@example.test",
        "lines": [{"page_id": str(page.id), "quantity": 1}],
    }
    if relayed:
        body["consent_version"] = relayed
    res = await anon_client.post(CHECKOUT, json=body)
    assert res.status_code == 201, res.text
    txn = (await db_session.execute(select(EcomTransaction))).scalars().one()
    assert txn.consent_version == relayed

    async def _charge(**kw: Any) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000009", amount_cents=int(kw["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    paid = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text
    consents = (await db_session.execute(select(EmailConsent))).scalars().all()
    jobs = (await db_session.execute(select(EmailMirrorJob))).scalars().all()
    if relayed is None:
        assert (consents, jobs) == ([], [])
        return
    (consent,) = consents
    assert consent.consent_version == relayed
    assert consent.consent_text == CHECKOUT_CONSENT_TEXTS[relayed]
    assert len(jobs) == 1


@pytest.mark.parametrize(
    ("provider", "list_ref", "version", "text"),
    [("kit", "list-1", "checkout-v2", V2), ("sandbox", "sandbox", "checkout-sandbox-v2", SANDBOX)],
)
async def test_the_terms_answer_without_a_card_processor(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    provider: str,
    list_ref: str,
    version: str,
    text: str,
) -> None:
    """GET /checkout/terms is what the email step reads (Tier 3, 2026-12-02). A hosted-form shop
    has no in-page key, so /payments/config is a 503 there; the consent must not hang on it."""
    for key in ("AUTHNET_API_LOGIN_ID", "AUTHNET_TRANSACTION_KEY", "AUTHNET_SIGNATURE_KEY"):
        monkeypatch.delenv(key, raising=False)
    await _shop(db_session, provider, list_ref)
    assert (await anon_client.get(CONFIG)).status_code == 503
    res = await anon_client.get("/api/modules/ecom/checkout/terms")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["consent"] == {"version": version, "text": text}
    assert isinstance(body["receipt_emailed"], bool)


def test_the_terms_route_lives_with_checkout_not_the_card_processor() -> None:
    """BACKLOG-0588: GET /checkout/terms answers without a card processor, so it does not live
    in the in-page payment routes; `/payments/config` reads the same consent helper."""
    from modules.ecom.backend.routes import _common, checkout_terms, inpage_payment

    def paths(module: Any) -> set[str]:
        return {getattr(r, "path", "") for r in module.router.routes}

    assert "/checkout/terms" in paths(checkout_terms)
    assert "/checkout/terms" not in paths(inpage_payment)
    assert vars(inpage_payment)["active_consent"] is _common.active_consent
