"""Card payment — Accept Hosted, SAQ-A (ECOM-FRESH-M4, ADR-0045 / ADR-0049).

Vendored-instance context. What is proven here is the part that must hold with NO processor
reachable: the gates, the fail-closed webhook, and the fact that the browser is never the
authority for anything. The live sandbox round trip is a separate, credentialed truth-pass —
`docs/testing/2026-07-31-m3-commerce-test-strategy.md` §3's discipline applied to a third
party — and its result is reported, not assumed.

NO TEST HERE SENDS A CARD NUMBER, because no code path in this module can accept one. That
absence IS the SAQ-A claim, and `test_no_route_accepts_card_data` asserts it structurally
rather than by inspection.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend import authnet, payments
from modules.ecom.backend.models import EcomTransaction, SellableExt
from modules.email.backend.models import EmailConfig

CHECKOUT = "/api/modules/ecom/checkout"
WEBHOOK = "/api/modules/ecom/payments/webhook"
SHIPPING = {
    "name": "John Hiemstra",
    "line1": "84 Bellows Street",
    "city": "Northampton",
    "postal_code": "01060",
    "country": "US",
}


@pytest.fixture
def configured_keys(monkeypatch: pytest.MonkeyPatch) -> str:
    """A full credential set — fake values, never a real key in a repo."""
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "test-login")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "test-transaction-key")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", "0123456789ABCDEF")
    return "0123456789ABCDEF"


async def _paid_up_cart(db_session: AsyncSession, anon_client: AsyncClient) -> EcomTransaction:
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="l"))
    page = Page(slug=f"pay-{uuid.uuid4().hex[:8]}", title="Payable", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=2500,
            currency="USD",
            inventory_units=5,
        )
    )
    await db_session.commit()

    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [{"page_id": str(page.id), "quantity": 1}],
            "shipping": SHIPPING,
        },
    )
    assert res.status_code == 201, res.text
    return (await db_session.execute(select(EcomTransaction))).scalars().one()


# --- the gates ----------------------------------------------------------------


async def test_a_shop_with_no_keys_says_so_rather_than_failing_late(
    anon_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """503, honestly. A payment form that fails at the last step is worse than a shop that
    says up front it cannot take cards yet."""
    for key in ("AUTHNET_API_LOGIN_ID", "AUTHNET_TRANSACTION_KEY", "AUTHNET_SIGNATURE_KEY"):
        monkeypatch.delenv(key, raising=False)
    txn = await _paid_up_cart(db_session, anon_client)

    res = await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/payment-token")
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "PAYMENTS_NOT_CONFIGURED"


async def test_an_expired_hold_cannot_be_paid(
    anon_client: AsyncClient, db_session: AsyncSession, configured_keys: str
) -> None:
    """The pending row is also M3c's hold. Taking money against an expired one would charge
    for stock already released to somebody else."""
    txn = await _paid_up_cart(db_session, anon_client)
    txn.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    await db_session.commit()

    res = await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/payment-token")
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "TRANSACTION_EXPIRED"


async def test_an_already_paid_order_cannot_be_paid_again(
    anon_client: AsyncClient, db_session: AsyncSession, configured_keys: str
) -> None:
    txn = await _paid_up_cart(db_session, anon_client)
    txn.state = "paid"
    await db_session.commit()

    res = await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/payment-token")
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "TRANSACTION_NOT_PAYABLE"


# --- the webhook, which is the fulfilment authority ---------------------------


def _signed(body: dict[str, object], key: str) -> tuple[bytes, str]:
    raw = json.dumps(body).encode()
    mac = hmac.new(key.encode(), raw, hashlib.sha512).hexdigest()
    return raw, f"sha512={mac}"


async def test_an_unsigned_webhook_is_refused_and_changes_nothing(
    anon_client: AsyncClient, db_session: AsyncSession, configured_keys: str
) -> None:
    """Anyone can reach this URL. Without the signature check they POST "payment approved"
    and take free goods — so it is verified BEFORE the body is parsed, and it fails closed."""
    txn = await _paid_up_cart(db_session, anon_client)
    body = {"payload": {"id": "60000000001", "invoiceNumber": txn.id.hex[:20]}}

    res = await anon_client.post(WEBHOOK, content=json.dumps(body).encode())
    assert res.status_code == 401

    await db_session.refresh(txn)
    assert txn.state == "pending_payment"


async def test_a_wrongly_signed_webhook_is_refused(
    anon_client: AsyncClient, db_session: AsyncSession, configured_keys: str
) -> None:
    txn = await _paid_up_cart(db_session, anon_client)
    raw, _ = _signed({"payload": {"id": "1", "invoiceNumber": txn.id.hex[:20]}}, "WRONG-KEY")
    res = await anon_client.post(
        WEBHOOK,
        content=raw,
        headers={"X-ANET-Signature": "sha512=" + "0" * 128},
    )
    assert res.status_code == 401
    await db_session.refresh(txn)
    assert txn.state == "pending_payment"


async def test_with_no_signature_key_configured_every_webhook_is_refused(
    anon_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """FAIL CLOSED. An unconfigured shop must not be a shop where any webhook is valid."""
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "x")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "y")
    monkeypatch.delenv("AUTHNET_SIGNATURE_KEY", raising=False)
    txn = await _paid_up_cart(db_session, anon_client)

    raw, sig = _signed({"payload": {"id": "1", "invoiceNumber": txn.id.hex[:20]}}, "anything")
    res = await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
    assert res.status_code == 401


async def test_a_correctly_signed_webhook_still_confirms_server_side(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A valid signature proves the message came from Authorize.net — NOT that it says what
    we think. The status and the amount are read back server-to-server before anything moves.
    """
    txn = await _paid_up_cart(db_session, anon_client)
    seen: list[str] = []

    async def _details(transaction_id: str) -> dict[str, object]:
        seen.append(transaction_id)
        return {
            "transactionStatus": "capturedPendingSettlement",
            "settleAmount": "25.00",
            "order": {"invoiceNumber": txn.id.hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)

    raw, sig = _signed(
        {"payload": {"id": "60000000001", "invoiceNumber": txn.id.hex[:20]}}, configured_keys
    )
    res = await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
    assert res.status_code == 204

    assert seen == ["60000000001"], "the webhook must confirm with the processor, not trust it"
    await db_session.refresh(txn)
    assert txn.state == "paid"


async def test_a_settled_amount_that_disagrees_leaves_the_order_pending(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Quietly accepting a different number is how an underpayment becomes a shipped parcel."""
    txn = await _paid_up_cart(db_session, anon_client)

    async def _details(transaction_id: str) -> dict[str, object]:
        return {
            "transactionStatus": "settledSuccessfully",
            "settleAmount": "1.00",
            "order": {"invoiceNumber": txn.id.hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)

    raw, sig = _signed(
        {"payload": {"id": "600", "invoiceNumber": txn.id.hex[:20]}}, configured_keys
    )
    assert (
        await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
    ).status_code == 204

    await db_session.refresh(txn)
    assert txn.state == "pending_payment"


async def test_one_real_payment_cannot_settle_a_second_order_by_confirm(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Orly, 2026-09-24 (BACKLOG-0231): the confirm route is public, and `/pay` hands the
    buyer the processor's transaction id. Without binding that id to the row it was charged
    for, a buyer pays once, opens a second checkout for the same total, and confirms it with
    the first payment's id: approved, amount matches, second parcel ships unpaid.
    """
    page = Page(slug=f"replay-{uuid.uuid4().hex[:8]}", title="Replay", status="published")
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="l"))
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=2500,
            currency="USD",
            inventory_units=5,
        )
    )
    await db_session.commit()
    order = {
        "email": "buyer@example.com",
        "lines": [{"page_id": str(page.id), "quantity": 1}],
        "shipping": SHIPPING,
    }
    first = (await anon_client.post(CHECKOUT, json=order)).json()["transaction_id"]
    second = (await anon_client.post(CHECKOUT, json=order)).json()["transaction_id"]

    async def _details(transaction_id: str) -> dict[str, object]:
        # The processor's real answer for the FIRST order's payment: approved, same amount,
        # and — the part that names whose payment it is — the first order's invoice number.
        return {
            "transactionStatus": "capturedPendingSettlement",
            "settleAmount": "25.00",
            "order": {"invoiceNumber": uuid.UUID(first).hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{second}/confirm",
        params={"provider_transaction_id": "60000000001"},
    )
    assert res.status_code == 200
    assert res.json()["state"] == "pending_payment"

    row = await db_session.get(EcomTransaction, uuid.UUID(second))
    assert row is not None
    await db_session.refresh(row)
    assert row.state == "pending_payment", "another order's payment settled this one"


# --- SAQ-A, asserted as an absence --------------------------------------------


async def test_no_route_accepts_card_data(anon_client: AsyncClient) -> None:
    """The SAQ-A claim, made structural.

    A PAN cannot leak from a field that does not exist. This walks every route the module
    registers and asserts none of them accepts anything card-shaped — the same
    prove-an-absence shape AC-M3b.03 uses for the enumeration oracle, and for the same
    reason: if the code to accept it exists, something will eventually send it.
    """
    from modules.ecom.backend.router import router
    from tests._routes import api_routes

    # BACKLOG-0233: walk THROUGH included routers — a flat scan of `router.routes` sees only the
    # wrappers and this assertion would pass having checked nothing. So also assert the walk
    # reached the routes it is meant to police.
    routes = list(api_routes(router.routes))
    assert any(r.path.endswith("/checkout") for r in routes), "the walk found no checkout route"
    forbidden = {"card", "card_number", "pan", "cvv", "cvc", "card_code", "expiry", "exp_date"}
    for route in routes:
        fields: set[str] = set()
        body_model = getattr(getattr(route, "body_field", None), "type_", None)
        if body_model is not None and hasattr(body_model, "model_fields"):
            fields |= {name.lower() for name in body_model.model_fields}
        dependant = getattr(route, "dependant", None)
        if dependant is not None:
            fields |= {p.name.lower() for p in dependant.query_params}
        leaks = fields & forbidden
        assert not leaks, f"{getattr(route, 'path', '?')} accepts card data: {leaks}"


async def test_a_credential_never_reaches_a_response(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T-I11 — the processor failing must not spill the tenant's keys into a buyer's browser."""
    # Past the public-origin guard, so the failure under test is the PROCESSOR's and not
    # the localhost refusal (which is its own test above).
    monkeypatch.setenv("PUBLIC_SITE_DOMAIN", "emberandrye.example.com")
    txn = await _paid_up_cart(db_session, anon_client)

    async def _boom(**kwargs: object) -> str:
        raise authnet.AuthnetError("Authorize.net said no")

    monkeypatch.setattr(authnet, "get_hosted_payment_token", _boom)

    res = await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/payment-token")
    assert res.status_code == 502
    text = res.text
    for secret in ("test-login", "test-transaction-key", "0123456789ABCDEF"):
        assert secret not in text
    # And the buyer is told the one thing that matters to them.
    assert "Nothing has been charged" in text


# --- the origin constraint, learned from the sandbox --------------------------


async def test_a_localhost_instance_says_why_it_cannot_take_a_card(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Authorize.net refuses a non-public callback URL, and the buyer is told the truth.

    Verified against the sandbox on 2026-08-01: `hostedPaymentReturnOptions` rejects
    localhost with or without a scheme, and `hostedPaymentIFrameCommunicatorUrl` demands
    https. Passing those through would surface as "we could not reach the payment provider",
    which is untrue — we reach them perfectly and they decline our address. This asserts the
    honest refusal instead, because the misleading version costs an evening to diagnose.
    """
    monkeypatch.delenv("PUBLIC_SITE_DOMAIN", raising=False)
    txn = await _paid_up_cart(db_session, anon_client)

    res = await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/payment-token")
    assert res.status_code == 503
    body = res.json()["error"]
    assert body["code"] == "PAYMENTS_REQUIRE_PUBLIC_HTTPS"
    assert "public https" in body["message"]
    assert "PUBLIC_SITE_DOMAIN" in body["message"]


async def test_a_public_domain_is_used_when_configured(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A tunnelled or deployed instance states the name buyers reach it by, and the callback
    URLs are built from THAT rather than from whatever host header arrived."""
    monkeypatch.setenv("PUBLIC_SITE_DOMAIN", "emberandrye.example.com")
    txn = await _paid_up_cart(db_session, anon_client)

    captured: dict[str, str] = {}

    async def _token(**kwargs: object) -> str:
        captured.update({k: str(v) for k, v in kwargs.items()})
        return "opaque-form-token"

    monkeypatch.setattr(authnet, "get_hosted_payment_token", _token)

    res = await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/payment-token")
    assert res.status_code == 200, res.text
    assert res.json()["token"] == "opaque-form-token"
    assert captured["return_url"] == "https://emberandrye.example.com/shop"
    # The presentation settings the processor DOES accept (probed 2026-08-01): one accent
    # colour, and the amount on the button the buyer presses.
    assert captured["button_text"] == "Pay $25.00"
    assert captured["communicator_url"] == (
        "https://emberandrye.example.com/authnet-communicator.html"
    )
    # The amount is the STORED one — the browser never sent a number.
    assert captured["amount_cents"] == "2500"


# ── M5: one form, in-page fields (ADR-0060) ──────────────────────────────────────────


@pytest.fixture
def inline_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """A complete in-page credential set. Fake values — never a real key in a repo."""
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "authnet")
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "test-login")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "SECRET-TRANSACTION-KEY")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", "0123456789ABCDEF")
    monkeypatch.setenv("AUTHNET_PUBLIC_CLIENT_KEY", "public-client-key")


async def test_the_client_config_carries_no_secret(
    anon_client: AsyncClient, inline_keys: None
) -> None:
    """AC-M5.05 — the highest-value test in this file, because it cannot rot into a false pass.

    If a secret is ever added to `client_config()` for convenience, this fails. The API login
    id IS public by design (every Accept UI integration publishes it); the transaction key,
    which can move money, must never appear.
    """
    res = await anon_client.get("/api/modules/ecom/payments/config")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["provider"] == "authnet"
    assert body["values"]["clientKey"] == "public-client-key"
    assert "authorize.net" in body["script_url"]

    text = res.text
    for secret in ("SECRET-TRANSACTION-KEY", "0123456789ABCDEF"):
        assert secret not in text


async def test_an_unconfigured_shop_offers_no_payment_config(
    anon_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-M5.08 — 503 before the buyer types a card, not a form that fails at the end."""
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "authnet")
    monkeypatch.delenv("AUTHNET_PUBLIC_CLIENT_KEY", raising=False)
    res = await anon_client.get("/api/modules/ecom/payments/config")
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "PAYMENTS_NOT_CONFIGURED"


async def test_an_unknown_provider_refuses_rather_than_defaulting(
    anon_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Silently charging through a processor the operator did not choose is the worst
    available failure, so an unknown name raises instead of falling back."""
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "notaprocessor")
    res = await anon_client.get("/api/modules/ecom/payments/config")
    assert res.status_code == 503


async def test_the_pay_route_accepts_a_token_and_nothing_else(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """AC-M5.02 — an amount is not ignored here; it is unrepresentable."""
    txn = await _paid_up_cart(db_session, anon_client)
    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay",
        json={"token": "desc|value", "amount_cents": 1},
    )
    assert res.status_code == 422


async def test_a_charge_uses_the_stored_amount(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The row's amount is what reaches the processor — the browser sent only a token."""
    txn = await _paid_up_cart(db_session, anon_client)
    seen: dict[str, object] = {}

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        seen.update(kwargs)
        return payments.ChargeOutcome(
            ok=True,
            provider_ref="60000000009",
            amount_cents=int(kwargs["amount_cents"]),
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 200, res.text
    assert res.json()["state"] == "paid"
    assert seen["amount_cents"] == 2500
    assert seen["token"] == "desc|value"

    await db_session.refresh(txn)
    assert txn.state == "paid"


async def test_a_paid_order_refuses_a_second_charge(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-M5.03 — one token, one charge."""
    txn = await _paid_up_cart(db_session, anon_client)
    txn.state = "paid"
    await db_session.commit()

    charged: list[str] = []

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        charged.append("called")
        return payments.ChargeOutcome(ok=True, provider_ref="x", amount_cents=2500)

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "TRANSACTION_NOT_PAYABLE"
    assert charged == [], "a paid order must not reach the processor at all"


async def test_a_decline_is_blameless_and_leaves_the_order_recorded(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-M5.10 — the processor's own text never reaches the buyer."""
    txn = await _paid_up_cart(db_session, anon_client)

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=False, failure="This transaction has been declined. (2) CARDHOLDER FRAUD"
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 402
    message = res.json()["error"]["message"]
    assert "FRAUD" not in message.upper()
    assert "still held" in message

    await db_session.refresh(txn)
    assert txn.state == "pending_payment"


async def test_an_amount_that_disagrees_is_refused(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Quietly accepting a different number is how an underpayment becomes a shipped parcel."""
    txn = await _paid_up_cart(db_session, anon_client)

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(ok=True, provider_ref="y", amount_cents=100)

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "PAYMENT_AMOUNT_MISMATCH"
    await db_session.refresh(txn)
    assert txn.state == "pending_payment"


def test_every_contracted_provider_satisfies_the_protocol() -> None:
    """AC-M5.04 — one test over `all_provider_names()`, so a fourth adapter cannot land
    half-shaped. A name that is contracted but not yet built says so explicitly rather than
    failing as if it were broken."""
    built: list[str] = []
    for name in payments.all_provider_names():
        try:
            provider = payments.get_provider(name)
        except payments.ProviderNotConfigured:
            continue  # contracted, not yet built — Square and Stripe today
        assert isinstance(provider, payments.PaymentProvider), name
        assert provider.name == name
        built.append(name)
    assert "authnet" in built, "the verified processor must always be built"


def test_the_provider_declares_only_concrete_https_origins(inline_keys: None) -> None:
    """AC-M5.06's adapter half — a wildcard or bare scheme here would be refused by the
    scaffold, but it should never be written in the first place."""
    origins = authnet.AuthnetProvider().csp_origins()
    assert set(origins) <= {"script-src", "connect-src", "frame-src"}
    for directive, entries in origins.items():
        assert entries, directive
        for origin in entries:
            assert origin.startswith("https://"), origin
            assert "*" not in origin and origin.count("/") == 2, origin


# ── The merchant name cannot break the processor's page (found live, 2026-08-02) ──────
#
# A shop named "Ember & Rye" rendered a hosted payment page with NO CARD FIELDS: their
# own console showed `SyntaxError: Invalid or unexpected token` then
# `ReferenceError: g_errorPanelMessage is not defined`. They interpolate `merchantName`
# into an inline script unescaped, so an ampersand takes down the script that draws the
# form — and their error panel is broken too, so the buyer sees an empty box.
#
# Invisible from our side: the token request returns 200 and our iframe loads. Only a real
# browser against the live sandbox showed it, which is why these assertions exist at all.


def test_an_ampersand_in_the_shop_name_cannot_break_the_card_form() -> None:
    from ..authnet import _safe_merchant_name

    # The measured case. "&" is spelled out rather than dropped — it is what a reader
    # would say aloud, and the name stays recognisably the shop's.
    assert _safe_merchant_name("Ember & Rye") == "Ember and Rye"
    assert "&" not in _safe_merchant_name("Smith & Sons")


def test_the_merchant_name_keeps_letters_from_every_alphabet() -> None:
    from ..authnet import _safe_merchant_name

    # An ASCII allowlist would turn this into "Caf oo", which is a worse outcome than the
    # bug for every shop with an accented name. Only interpolation-breaking characters go.
    assert _safe_merchant_name("Café Ñoño") == "Café Ñoño"


def test_the_merchant_name_drops_script_and_control_characters() -> None:
    from ..authnet import _safe_merchant_name

    out = _safe_merchant_name("<script>alert(1)</script>")
    assert "<" not in out and ">" not in out
    assert "\x01" not in _safe_merchant_name("Bad\x01Name")
    # Quotes would close a string literal on their page the same way `&` closed the tag.
    assert '"' not in _safe_merchant_name('The "Best" Shop')
    assert "'" not in _safe_merchant_name("O'Malley")


def test_the_merchant_name_is_bounded_and_tidy() -> None:
    from ..authnet import _safe_merchant_name

    assert len(_safe_merchant_name("x" * 200)) == 64
    # Spelling out "&" must not leave doubled spaces behind.
    assert _safe_merchant_name("A  &  B") == "A and B"
    assert _safe_merchant_name("   ") == ""


# ── Stock is consumed when an order is PAID (found live, 2026-08-02) ──────────────────
#
# The hold mechanism was only ever half the story. `reserve` deliberately decrements
# nothing — a `pending_payment` row IS the hold, so an abandoned checkout releases itself.
# But when a transaction became `paid` it left `pending_payment`, stopped counting as a
# hold, and no column had ever moved: THE STOCK CAME BACK. A shop could sell the same three
# glasses forever and the page went on advertising them.
#
# Measured on a live instance before the fix: two paid orders, `inventory_units` still 24.


async def test_a_paid_order_permanently_removes_the_stock(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The regression test for the bug itself: 5 in stock, one sold, 4 remain."""
    txn = await _paid_up_cart(db_session, anon_client)
    # Hold the ORM row and REFRESH it after the charge: the request commits on its own
    # session, and this one needs telling to look again (the idiom the tests above use).
    # `no_autoflush` for the same reason `consume_stock` needs it — this session carries the
    # email module's pending mirror job, and a bare query would try to flush it.
    with db_session.no_autoflush:
        ext = (await db_session.execute(select(SellableExt))).scalars().one()

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True,
            provider_ref="60000000009",
            amount_cents=int(kwargs["amount_cents"]),
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))

    assert ext.inventory_units == 5

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 200, res.text

    await db_session.refresh(ext)
    # Before the fix this was still 5 — the sale released its own hold and took nothing.
    assert ext.inventory_units == 4


async def test_a_declined_order_takes_no_stock(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The other half, and the one a careless fix breaks: only PAID consumes.

    A decline must leave the count alone. The buyer's hold is still live and still theirs to
    retry against — decrementing here would charge them stock for a payment that never
    happened."""
    txn = await _paid_up_cart(db_session, anon_client)
    # Hold the ORM row and REFRESH it after the charge: the request commits on its own
    # session, and this one needs telling to look again (the idiom the tests above use).
    # `no_autoflush` for the same reason `consume_stock` needs it — this session carries the
    # email module's pending mirror job, and a bare query would try to flush it.
    with db_session.no_autoflush:
        ext = (await db_session.execute(select(SellableExt))).scalars().one()

    async def _decline(**_: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(ok=False, failure="declined")

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_decline))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 402, res.text

    await db_session.refresh(ext)
    assert ext.inventory_units == 5


async def test_a_service_has_no_stock_to_consume(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The null facet must not blow up the charge path — a service counts nothing."""
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="l"))
    page = Page(slug=f"svc-{uuid.uuid4().hex[:8]}", title="Planning", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="service",
            price_cents=50000,
            currency="USD",
            bookable="offered",
        )
    )
    await db_session.commit()

    res = await anon_client.post(
        CHECKOUT,
        json={"email": "buyer@example.com", "lines": [{"page_id": str(page.id), "quantity": 1}]},
    )
    assert res.status_code == 201, res.text
    txn = (await db_session.execute(select(EcomTransaction))).scalars().one()

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True,
            provider_ref="6000000001",
            amount_cents=int(kwargs["amount_cents"]),
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 200, res.text
    assert res.json()["state"] == "paid"


# ── AC-M5.07 — the payment surface reports an unauthorised script ─────────────────────
#
# Since ADR-0060's revision the card fields are OURS, so an injected script on the checkout
# page can read a PAN. `script-src` refuses an origin we never allowed; this catches what
# that cannot — something running from an origin we DID allow, or a change in what the page
# loads. Detection, not prevention: a script that already owns the page can suppress it.


async def test_an_unauthorised_script_origin_is_reported(
    anon_client: AsyncClient, inline_keys: None, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING):
        res = await anon_client.post(
            "/api/modules/ecom/payments/script-report",
            json={"origins": ["https://evil.example.com"]},
        )
    assert res.status_code == 204, res.text
    assert "evil.example.com" in caplog.text
    assert "AC-M5.07" in caplog.text


async def test_the_installed_provider_s_own_origin_is_not_a_finding(
    anon_client: AsyncClient, inline_keys: None, caplog: pytest.LogCaptureFixture
) -> None:
    """The allowlist is rebuilt from the provider's OWN declaration, server-side.

    A warning for the SDK the shop deliberately installed would be noise, and noise is how a
    detection control dies — whoever reads these stops reading them."""
    declared = authnet.AuthnetProvider().csp_origins()["script-src"]
    with caplog.at_level(logging.WARNING):
        res = await anon_client.post(
            "/api/modules/ecom/payments/script-report", json={"origins": declared}
        )
    assert res.status_code == 204, res.text
    assert "AC-M5.07" not in caplog.text


async def test_the_browser_does_not_get_to_say_what_is_expected(
    anon_client: AsyncClient, inline_keys: None, caplog: pytest.LogCaptureFixture
) -> None:
    """THE POINT OF THE CONTROL. A page tampered with badly enough to lie about its own
    allowlist would otherwise be trusted to grade itself, so the request carries observations
    ONLY — there is no field through which a client can widen what counts as expected."""
    with caplog.at_level(logging.WARNING):
        res = await anon_client.post(
            "/api/modules/ecom/payments/script-report",
            json={
                "origins": ["https://evil.example.com"],
                "expected": ["https://evil.example.com"],
            },
        )
    # 422 rather than a silently-ignored extra: `extra="forbid"` is what stops a later
    # refactor from starting to trust a field an attacker supplied.
    assert res.status_code == 422, res.text


async def test_the_report_body_is_bounded(anon_client: AsyncClient, inline_keys: None) -> None:
    """An anonymous endpoint accepting an unbounded list is a cheap way to make us work."""
    res = await anon_client.post(
        "/api/modules/ecom/payments/script-report",
        json={"origins": [f"https://x{i}.example.com" for i in range(200)]},
    )
    assert res.status_code == 422, res.text


async def test_a_report_cannot_forge_a_log_line(
    anon_client: AsyncClient, inline_keys: None, caplog: pytest.LogCaptureFixture
) -> None:
    """Orly, 2026-08-02 — found reviewing this endpoint before it shipped.

    The body is anonymous and lands in a log line, so a newline in it forges a log entry. A
    fake "payment confirmed" is one POST away, and it would mislead exactly the operator
    reading these warnings during an incident. Only origin-SHAPED values are echoed."""
    forged = "https://evil.example.com\nWARNING ecom: payment confirmed for order 12345"
    with caplog.at_level(logging.WARNING):
        res = await anon_client.post(
            "/api/modules/ecom/payments/script-report", json={"origins": [forged]}
        )
    assert res.status_code == 204, res.text
    # The attempt is still COUNTED — silence would hide the probe itself.
    assert "AC-M5.07" in caplog.text
    assert "malformed" in caplog.text
    # But nothing it supplied is quoted back.
    assert "payment confirmed" not in caplog.text
    assert "\nWARNING ecom: payment confirmed" not in caplog.text
