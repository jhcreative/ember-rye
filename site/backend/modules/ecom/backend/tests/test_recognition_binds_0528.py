"""BACKLOG-0528: the recognition prefill binds to the token, never to a typed email.

ADR-0057 §5 promised that a typed email reveals nothing. The read keyed the prefill on the email
stored with the token, and that email is whatever the device typed, so a device could type another
buyer's address at checkout, consent to be remembered, and read that buyer's name and ship-to back.
Fingerprint: `ecom:recognition:prefill-by-unverified-email` (security audit run 1, L-01).

The invariant these tests hold: a token reaches only transactions created under it, paid or unpaid,
and the gift rule (0325) still applies on top.

Vendored-instance context (needs core fixtures + the module tables).
"""

from __future__ import annotations

import ast
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend.models import EcomRecognition, EcomTransaction
from modules.ecom.backend.portability import import_module
from modules.ecom.backend.routes import commerce_words
from modules.ecom.backend.routes._common import (
    _RECOGNITION_COOKIE,
    _hash_token,
    _live_recognition,
)
from modules.ecom.backend.tests.test_buyer_note_0324 import SHIP
from modules.ecom.backend.tests.test_checkout import _body, _configure_list, _sellable
from modules.ecom.backend.tests.test_gift_0325 import _gift, _gift_shop
from modules.ecom.backend.tests.test_order_history_0323 import ANN, _at, _order

CHECKOUT = "/api/modules/ecom/checkout"
RECOGNITION = "/api/modules/ecom/recognition"
VICTIM = "buyer@example.com"
NOTHING = {"greeting_name": None, "shipping": None}
OTHER = {
    "name": "Bo Park",
    "line1": "9 Harbor Rd",
    "city": "Erie",
    "region": "PA",
    "postal_code": "16501",
    "country": "US",
}


async def _checkout(
    client: AsyncClient, body: dict[str, Any], token: str | None = None
) -> str | None:
    """One checkout from a device that holds `token` (or nothing); the token it is handed back."""
    client.cookies.clear()
    if token:
        client.cookies.set(_RECOGNITION_COOKIE, token)
    res = await client.post(CHECKOUT, json=body)
    assert res.status_code == 201, res.text
    return res.cookies.get(_RECOGNITION_COOKIE)


async def _recognition(client: AsyncClient, token: str) -> tuple[int, Any]:
    client.cookies.clear()
    client.cookies.set(_RECOGNITION_COOKIE, token)
    res = await client.get(RECOGNITION)
    return res.status_code, (res.json() if res.status_code == 200 else None)


async def _stranger_answer(client: AsyncClient, service_body: dict[str, Any]) -> Any:
    """The control: the same cart typed with a never-seen email."""
    token = await _checkout(client, {**service_body, "email": "nobody-0528@example.com"})
    assert token
    status, body = await _recognition(client, token)
    assert status == 200
    return body


# --- a typed email reveals nothing ---------------------------------------------------------------


async def test_a_typed_email_of_a_paid_buyer_returns_no_shipping_and_no_greeting(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _configure_list(db_session)
    await _order(db_session, at=_at("2026-11-01"), state="paid", email=VICTIM, ship=ANN)
    service = await _sellable(db_session, kind="service")

    token = await _checkout(anon_client, _body(service, email=VICTIM, remember_me=True))
    assert token, "consent was given, so the device holds a token"
    status, body = await _recognition(anon_client, token)

    assert status == 200
    assert body == NOTHING
    assert "Ann" not in str(body) and "Elm" not in str(body)
    assert body == await _stranger_answer(anon_client, _body(service, remember_me=True))


async def test_another_buyers_unpaid_checkout_is_not_returned(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Run 1's verifier: the read had no state filter, so an abandoned checkout leaked too."""
    await _configure_list(db_session)
    physical = await _sellable(db_session)
    service = await _sellable(db_session, kind="service")
    # The victim starts a checkout and walks away: pending_payment, a ship-to, no consent.
    assert await _checkout(anon_client, _body(physical, email=VICTIM, shipping=SHIP)) is None

    token = await _checkout(anon_client, _body(service, email=VICTIM, remember_me=True))
    assert token
    status, body = await _recognition(anon_client, token)

    assert status == 200
    assert body == NOTHING


async def test_a_gift_checkout_with_a_typed_email_reaches_no_one(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The second precondition in run 1: the device's own gift is skipped by the read, so the
    email lookup fell through to the victim's newest ship-to."""
    page = await _gift_shop(db_session)
    await _order(db_session, at=_at("2026-11-01"), state="paid", email=VICTIM, ship=ANN)

    token = await _checkout(anon_client, _gift(page, email=VICTIM, remember_me=True))
    assert token
    status, body = await _recognition(anon_client, token)

    assert status == 200
    assert body == NOTHING


# --- the buyer's own device still knows them -----------------------------------------------------


async def test_the_buyers_own_token_prefills_their_own_order(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _configure_list(db_session)
    physical = await _sellable(db_session)

    token = await _checkout(anon_client, _body(physical, shipping=SHIP, remember_me=True))
    assert token
    status, body = await _recognition(anon_client, token)

    assert status == 200
    assert body["greeting_name"] == "Ann Lee"
    assert body["shipping"]["line1"] == "12 Elm St"
    assert body["shipping"]["postal_code"] == "45402"


async def test_a_recognised_devices_next_checkout_rotates_the_token_and_keeps_its_prefill(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A service cart has no ship-to. The device's earlier physical order still prefills, through
    the NEW token, and the old token stops answering."""
    await _configure_list(db_session)
    physical = await _sellable(db_session)
    service = await _sellable(db_session, kind="service")

    first = await _checkout(anon_client, _body(physical, shipping=SHIP, remember_me=True))
    assert first
    second = await _checkout(anon_client, _body(service, remember_me=True), token=first)
    assert second and second != first

    status, body = await _recognition(anon_client, second)
    assert status == 200
    assert body["shipping"]["line1"] == "12 Elm St"
    assert body["greeting_name"] == "Ann Lee"
    assert (await _recognition(anon_client, first))[0] == 204


async def test_a_checkout_without_consent_is_not_remembered(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A device holds a token, then checks out with `remember_me` off: that order is not linked."""
    await _configure_list(db_session)
    physical = await _sellable(db_session)

    token = await _checkout(anon_client, _body(physical, shipping=SHIP, remember_me=True))
    assert token
    assert await _checkout(anon_client, _body(physical, shipping=OTHER), token=token) is None

    status, body = await _recognition(anon_client, token)
    assert status == 200
    assert body["shipping"]["line1"] == "12 Elm St"
    # Asserted on the rows too: SQLite's `now()` has one-second resolution, so the two checkouts
    # can tie on `created_at` and the prefill alone could pass by the tie-break.
    rows = (await db_session.execute(select(EcomTransaction))).scalars().all()
    linked = {row.ship_line1: row.recognition_id for row in rows}
    assert linked["12 Elm St"] is not None
    assert linked["9 Harbor Rd"] is None


async def test_the_gift_rule_holds_on_the_token_path(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """0325, unchanged: the device's own gift is newer, and the prefill is still the buyer's."""
    page = await _gift_shop(db_session)

    first = await _checkout(anon_client, _body(page, shipping=SHIP, remember_me=True))
    assert first
    second = await _checkout(anon_client, _gift(page, remember_me=True), token=first)
    assert second

    status, body = await _recognition(anon_client, second)
    assert status == 200
    assert body["shipping"]["name"] == "Ann Lee"
    assert body["greeting_name"] == "Ann Lee"
    assert "Margaret" not in str(body) and "Naples" not in str(body)


# --- the migration --------------------------------------------------------------------------------


def test_ecom21_adds_the_link_and_nothing_else() -> None:
    source = (
        Path(__file__).resolve().parent.parent
        / "migrations"
        / "20261201_ecom21_recognition_link.py"
    ).read_text()
    assert 'revision = "20261201_ecom21"' in source
    assert 'down_revision = "20261005_ecom20"' in source
    assert 'sa.ForeignKey("mod_ecom_recognition.id", ondelete="SET NULL")' in source
    assert "nullable=True" in source
    assert "ix_mod_ecom_transaction_recognition_id" in source
    assert "op.execute" not in source  # no data step (ADR-0109): an email backfill IS the leak


# --- the cold review's nits (2026-12-01) ---------------------------------------------------------


def _aware(value: datetime) -> datetime:
    """SQLite returns a stored timestamp naive; Postgres returns it aware (see test_checkout)."""
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


async def _held_token(
    db: AsyncSession, *, expires_in: timedelta, tenant_id: str = "default"
) -> tuple[str, EcomRecognition, EcomTransaction]:
    """A token row with one physical order stamped with its id: a device that bought before."""
    token = f"tok-{uuid.uuid4().hex}"
    rec = EcomRecognition(
        id=uuid.uuid4(), token_hash=_hash_token(token), tenant_id=tenant_id,
        normalized_email=VICTIM, greeting_name=None,
        expires_at=datetime.now(UTC) + expires_in,
    )  # fmt: skip
    db.add(rec)
    await db.flush()
    order = await _order(db, at=_at("2026-11-01"), state="paid", email=VICTIM, ship=ANN)
    order.recognition_id = rec.id
    await db.commit()
    return token, rec, order


async def test_a_read_racing_a_rotation_is_never_a_500(
    anon_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The token row is deleted (a rotation on another request) between the read's load and its
    `last_seen_at` write. A flushed attribute on a deleted row was a StaleDataError and a 500."""
    token, rec, _ = await _held_token(db_session, expires_in=timedelta(days=30))
    real = _live_recognition

    async def _then_rotated_away(session: AsyncSession, raw: str | None, now: datetime) -> Any:
        row = await real(session, raw, now)
        # Behind the ORM's back, as a concurrent request's commit would be: the row stays in
        # this session's identity map while the database no longer holds it.
        await session.execute(
            delete(EcomRecognition).where(EcomRecognition.id == rec.id),
            execution_options={"synchronize_session": False},
        )
        return row

    monkeypatch.setattr(commerce_words, "_live_recognition", _then_rotated_away)
    anon_client.cookies.clear()
    anon_client.cookies.set(_RECOGNITION_COOKIE, token)
    res = await anon_client.get(RECOGNITION)
    assert res.status_code in (200, 204), res.text


async def test_a_rotation_never_outlives_the_held_tokens_expiry(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A recognised device's next checkout must not stretch a token due in 10 days to 180."""
    await _configure_list(db_session)
    service = await _sellable(db_session, kind="service")
    token, rec, _ = await _held_token(db_session, expires_in=timedelta(days=10))
    held_until = _aware(rec.expires_at)

    anon_client.cookies.clear()
    anon_client.cookies.set(_RECOGNITION_COOKIE, token)
    res = await anon_client.post(CHECKOUT, json=_body(service, remember_me=True))
    assert res.status_code == 201, res.text
    fresh = res.cookies.get(_RECOGNITION_COOKIE)
    assert fresh and fresh != token

    (row,) = (await db_session.execute(select(EcomRecognition))).scalars().all()
    assert row.token_hash == _hash_token(fresh)
    assert _aware(row.expires_at) <= held_until
    # The cookie says the same: no browser keeps it past the row's own expiry.
    max_age = next(
        int(part.split("=", 1)[1])
        for part in res.headers["set-cookie"].split(";")
        if part.strip().lower().startswith("max-age=")
    )
    assert max_age <= 10 * 24 * 60 * 60


@pytest.mark.parametrize(
    ("expires_in", "tenant_id"),
    [(timedelta(days=-1), "default"), (timedelta(days=30), "another-site")],
    ids=["expired", "another-tenant"],
)
async def test_a_dead_or_foreign_token_at_checkout_carries_nothing(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    expires_in: timedelta,
    tenant_id: str,
) -> None:
    await _configure_list(db_session)
    service = await _sellable(db_session, kind="service")
    token, rec, order = await _held_token(db_session, expires_in=expires_in, tenant_id=tenant_id)

    fresh = await _checkout(anon_client, _body(service, remember_me=True), token=token)
    assert fresh and fresh != token

    await db_session.refresh(order)
    assert order.recognition_id == rec.id  # not carried
    assert (await db_session.get(EcomRecognition, rec.id)) is not None  # not deleted
    status, body = await _recognition(anon_client, fresh)
    assert status == 200
    assert body == NOTHING


def test_no_route_reads_the_email_on_a_token_row() -> None:
    """0528's guard: the token row's email is what a device TYPED, so no route may read it.

    Every `.normalized_email` READ under routes/ fails here unless it is the transaction's own
    column, named on the class. Keyword writes (`normalized_email=...`) are not reads."""
    routes = Path(__file__).resolve().parent.parent / "routes"
    offenders = []
    for source in sorted(routes.glob("*.py")):
        for node in ast.walk(ast.parse(source.read_text(), filename=str(source))):
            if not (isinstance(node, ast.Attribute) and node.attr == "normalized_email"):
                continue
            if isinstance(node.value, ast.Name) and node.value.id == "EcomTransaction":
                continue
            offenders.append(f"{source.name}:{node.lineno}")
    assert not offenders, f"a route reads normalized_email off a non-transaction: {offenders}"


async def test_a_bundle_carrying_recognition_id_imports_without_it(
    db_session: AsyncSession,
) -> None:
    """The token store is not ported, so a link in a bundle names a row the rebuild lacks."""
    txn_id = uuid.uuid4()
    await import_module(
        db_session,
        {
            "transactions": [
                {
                    "id": str(txn_id),
                    "tenant_id": "default",
                    "buyer_email": "rebuild@example.com",
                    "normalized_email": "rebuild@example.com",
                    "currency": "USD",
                    "subtotal_cents": 500,
                    "shipping_cents": 0,
                    "tax_cents": 0,
                    "amount_cents": 500,
                    "state": "paid",
                    "contact_ref": str(uuid.uuid4()),
                    "expires_at": "2026-12-31T00:00:00Z",
                    "recognition_id": str(uuid.uuid4()),
                }
            ],
        },
    )
    await db_session.commit()
    landed = await db_session.get(EcomTransaction, txn_id)
    assert landed is not None
    assert landed.recognition_id is None
