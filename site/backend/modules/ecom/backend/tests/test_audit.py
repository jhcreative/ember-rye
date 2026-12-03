"""Payment events reach the audit trail (SEC-05, threat model T-R4).

Vendored-instance context, same as the rest of this package.

WHAT THESE PROVE, and why the file exists at all: SEC-03 built `audit_log` and said in its
own model docstring that it was the table the payment flow would log into. The M0a pivot
removed E7 and took the only caller with it, so between then and this story a card could be
charged, an order marked `paid` and stock consumed with nothing recorded anywhere.

The two tests that cannot rot into a false pass are `test_no_card_artefact_reaches_a_row`
and `test_an_audit_failure_never_breaks_a_charge`. The first fails if anyone ever widens a
`detail` payload to include the request body; the second fails if anyone makes the audit
write authoritative, which would turn a logging outage into lost money.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import AuditLog, Page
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
SIGNATURE_KEY = "0123456789ABCDEF"


@pytest.fixture
def inline_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """A complete in-page credential set. Fake values — never a real key in a repo."""
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "authnet")
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "test-login")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "SECRET-TRANSACTION-KEY")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", SIGNATURE_KEY)
    monkeypatch.setenv("AUTHNET_PUBLIC_CLIENT_KEY", "public-client-key")


def _signed(body: dict[str, object]) -> tuple[bytes, str]:
    raw = json.dumps(body).encode()
    mac = hmac.new(SIGNATURE_KEY.encode(), raw, hashlib.sha512).hexdigest()
    return raw, f"sha512={mac}"


async def _ordered(db_session: AsyncSession, anon_client: AsyncClient) -> EcomTransaction:
    """One unpaid order for $25.00, through the real checkout route."""
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="l"))
    page = Page(slug=f"aud-{uuid.uuid4().hex[:8]}", title="Auditable", status="published")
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


async def _rows(db_session: AsyncSession, action: str | None = None) -> list[AuditLog]:
    stmt = select(AuditLog).order_by(AuditLog.occurred_at)
    if action is not None:
        stmt = stmt.where(AuditLog.action == action)
    return list((await db_session.execute(stmt)).scalars().all())


async def _ok_charge(**kwargs: object) -> payments.ChargeOutcome:
    return payments.ChargeOutcome(ok=True, provider_ref="60000000001", amount_cents=2500)


# --- the events exist ---------------------------------------------------------


async def test_a_checkout_records_the_order(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-SEC05.01/03 — the order is the first row, and it names which order."""
    txn = await _ordered(db_session, anon_client)

    rows = await _rows(db_session, "order.created")
    assert len(rows) == 1
    assert rows[0].target_type == "transaction"
    assert rows[0].target_id == str(txn.id)
    assert (rows[0].detail or {})["amount_cents"] == 2500


async def test_the_order_row_carries_no_buyer_address(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """`audit_log` is append-only and never purged.

    An email address in it is a permanent personal record the buyer cannot be removed
    from — a data-protection liability created by a security control, which is the kind of
    own-goal AC-SEC05.02's data minimisation exists to prevent. The transaction id is the
    join; the address lives on the transaction row, where it can be deleted.
    """
    await _ordered(db_session, anon_client)

    for row in await _rows(db_session):
        assert "buyer@example.com" not in json.dumps(row.detail or {})


async def test_a_charge_records_the_payment(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-SEC05.01 — the money event, on the in-page path."""
    txn = await _ordered(db_session, anon_client)
    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_ok_charge))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 200, res.text

    rows = await _rows(db_session, "payment.charged")
    assert len(rows) == 1
    detail = rows[0].detail or {}
    assert rows[0].target_id == str(txn.id)
    assert detail["state_from"] == "pending_payment"
    assert detail["state_to"] == "paid"
    assert detail["provider_ref"] == "60000000001"


async def test_the_buyer_is_anonymous_and_honestly_so(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-SEC05.04 — a buyer has no session, so `actor` is NULL, and the IP is the REAL one.

    Not the string "anonymous", not a placeholder. A fake identity in an evidence table is
    worse than an absent one, because it reads as a real subject to whoever queries it.

    THE FORWARDED HEADER IS THE POINT OF THE SECOND HALF. Every generated instance sits
    behind Caddy, so `request.client.host` is the proxy — recording it would stamp one
    identical address on every buyer who ever paid, which looks like evidence and carries no
    information. AC-M5.07 shipped with exactly this bug and had to be fixed live on
    2026-08-02. Asserting a specific forwarded address is what stops it coming back: a
    handler that reached for the socket peer would record the test transport's own value
    here, not `203.0.113.9`.
    """
    txn = await _ordered(db_session, anon_client)
    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_ok_charge))
    await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay",
        json={"token": "desc|value"},
        headers={"X-Forwarded-For": "203.0.113.9"},
    )

    rows = await _rows(db_session)
    assert rows, "expected at least the order and the charge"
    assert all(row.actor is None for row in rows)

    charged = await _rows(db_session, "payment.charged")
    assert charged[0].actor_ip == "203.0.113.9"


# --- what must never reach a row ----------------------------------------------


async def test_no_card_artefact_reaches_a_row(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-SEC05.02 — the highest-value test in this file.

    It inspects the WRITTEN ROWS rather than the code, so it fails the day someone widens a
    `detail` payload to carry the request body "just for debugging". The payment token is
    single-use and worthless after the charge, but `audit_log` is append-only and never
    purged: a token in it is a card artefact in a table designed never to forget.

    The transaction key is asserted too. It is not card data — it is worse, a live processor
    credential, and it sits in the environment this handler can read.
    """
    txn = await _ordered(db_session, anon_client)
    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_ok_charge))

    token = "desc|NEVER-IN-A-LOG-4111111111111111"
    await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": token})

    written = json.dumps([r.detail for r in await _rows(db_session)])
    assert token not in written
    assert "NEVER-IN-A-LOG" not in written
    assert "4111111111111111" not in written
    assert "SECRET-TRANSACTION-KEY" not in written


async def test_a_forged_webhook_is_recorded_and_its_body_is_not(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """AC-SEC05.07 — the row a public URL earns, and the one thing it must not contain.

    Anyone can POST "payment approved" here; until this row, every attempt 401'd in silence.
    But the signature FAILED, so no byte of that request is trusted — recording the
    caller-supplied invoice number would let an anonymous attacker write arbitrary strings
    into the audit table, which is log forging with extra steps. The fact and the IP are all
    that can be recorded honestly.
    """
    txn = await _ordered(db_session, anon_client)
    body = json.dumps(
        {
            "payload": {
                "id": "evil",
                "invoiceNumber": txn.id.hex[:20],
                "note": "CANARY-STRING",
            }
        }
    ).encode()

    res = await anon_client.post(WEBHOOK, content=body, headers={"X-ANET-Signature": "sha512=00"})
    assert res.status_code == 401

    rows = await _rows(db_session, "payment.webhook_rejected")
    assert len(rows) == 1, "the row must survive the 401 it is recorded alongside"
    assert (rows[0].detail or {})["reason"] == "signature_invalid"
    assert "CANARY-STRING" not in json.dumps(rows[0].detail or {})
    assert rows[0].target_id is None, "we do not know which order was targeted, so we say so"


# --- the rows that must survive their own exception ---------------------------


async def test_a_decline_survives_its_own_402(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-SEC05.07 — recorded on a path that then raises.

    A run of these against one order is what card testing looks like from the inside. If the
    row were written without a commit, the raise would discard exactly the evidence that
    matters most.
    """
    txn = await _ordered(db_session, anon_client)

    async def _declined(**kwargs: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(ok=False, failure="declined (2)")

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_declined))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 402

    rows = await _rows(db_session, "payment.declined")
    assert len(rows) == 1
    assert rows[0].target_id == str(txn.id)
    assert "declined (2)" not in json.dumps(rows[0].detail or {}), (
        "the processor's own text is not shown to a buyer and is not stored either"
    )
    await db_session.refresh(txn)
    assert txn.state == "pending_payment", "the order is still held"


async def test_an_amount_mismatch_survives_its_own_409(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-SEC05.07 — the processor took an amount we did not record. A human must find this."""
    txn = await _ordered(db_session, anon_client)

    async def _wrong_amount(**kwargs: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(ok=True, provider_ref="x", amount_cents=100)

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_wrong_amount))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 409

    rows = await _rows(db_session, "payment.amount_mismatch")
    assert len(rows) == 1
    detail = rows[0].detail or {}
    assert detail["expected_cents"] == 2500
    assert detail["charged_cents"] == 100
    assert detail["path"] == "charge"


async def test_a_silent_settle_mismatch_is_no_longer_silent(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The hosted path's mismatch was a bare `return` — the one place processor and record
    disagree about money, and there was nothing for a human to find. Now there is a row.
    """
    txn = await _ordered(db_session, anon_client)

    async def _details(transaction_id: str) -> dict[str, object]:
        return {
            "transactionStatus": "settledSuccessfully",
            "settleAmount": "1.00",
            "order": {"invoiceNumber": txn.id.hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)

    raw, sig = _signed({"payload": {"id": "600", "invoiceNumber": txn.id.hex[:20]}})
    assert (
        await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
    ).status_code == 204

    rows = await _rows(db_session, "payment.amount_mismatch")
    assert len(rows) == 1
    assert (rows[0].detail or {})["path"] == "settle"
    await db_session.refresh(txn)
    assert txn.state == "pending_payment"


# --- once, and only for something that happened -------------------------------


async def test_a_webhook_then_a_confirm_records_one_settlement(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-SEC05.06 — the same re-entry the `state == "paid"` guard exists for.

    Authorize.net retries, and the buyer's browser confirms independently. Two arrivals for
    one payment must not read as two payments: an audit trail that double-counts money is
    not evidence, it is a discrepancy someone has to disprove.
    """
    txn = await _ordered(db_session, anon_client)

    async def _details(transaction_id: str) -> dict[str, object]:
        return {
            "transactionStatus": "capturedPendingSettlement",
            "settleAmount": "25.00",
            "order": {"invoiceNumber": txn.id.hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)

    raw, sig = _signed({"payload": {"id": "60000000001", "invoiceNumber": txn.id.hex[:20]}})
    assert (
        await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
    ).status_code == 204
    assert (
        await anon_client.post(
            f"/api/modules/ecom/transactions/{txn.id}/confirm",
            params={"provider_transaction_id": "60000000001"},
        )
    ).status_code == 200

    assert len(await _rows(db_session, "payment.settled")) == 1


async def test_a_webhook_for_an_unknown_order_records_nothing(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """AC-SEC05.08 — rows for non-events are how a trail becomes unreadable.

    A correctly signed webhook for an invoice we have never issued did nothing, so it says
    nothing. The signature verified, so it is not a rejection either.
    """
    await _ordered(db_session, anon_client)
    before = len(await _rows(db_session))

    raw, sig = _signed({"payload": {"id": "600", "invoiceNumber": "ffffffffffffffffffff"}})
    assert (
        await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
    ).status_code == 204

    assert len(await _rows(db_session)) == before


# --- the direction that matters -----------------------------------------------


async def test_an_audit_failure_never_breaks_a_charge(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-SEC05.05 — the asymmetry this whole story rests on.

    A missing audit row is a gap in evidence. A 500 raised by the audit path AFTER the
    processor has taken the money is a debited card against an unpaid order, and a support
    call that ends in a manual refund.

    THE FAILURE IS INJECTED AT THE REAL SEAM. Replacing `record_event` itself would only
    prove that a function we stubbed does what we stubbed it to do. Breaking the row
    construction inside it exercises the genuine article — including the part that matters
    most here, which is that its fail-soft path ROLLS THE SESSION BACK. That rollback is
    exactly why `_mark_paid` commits the payment before it audits: an earlier draft of this
    code audited inside the payment's transaction, and this test is what would have caught
    it charging a card and then discarding the `paid` state.
    """
    txn = await _ordered(db_session, anon_client)
    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_ok_charge))

    import core.audit as core_audit

    def _explode(**kwargs: object) -> object:
        raise RuntimeError("the audit table is gone")

    monkeypatch.setattr(core_audit, "AuditLog", _explode)

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert res.status_code == 200, "the buyer's charge must complete regardless"

    await db_session.refresh(txn)
    assert txn.state == "paid", "the payment survives an audit outage — the whole point"
    assert await _rows(db_session, "payment.charged") == [], "and the gap is honest, not faked"
