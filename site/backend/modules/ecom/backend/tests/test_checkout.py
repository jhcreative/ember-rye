"""DB-backed tests for the checkout surface (ECOM-FRESH-M3b, ADR-0057).

Vendored-instance context (needs core fixtures + the module tables).

Two of these tests assert an ABSENCE, which is the unusual half of this story: AC-M3b.03
says there must be no endpoint that takes an email and answers a question about it, and
AC-M3b.04 says a stranger learns nothing. An absence cannot be proven by calling the thing
that does not exist, so they are written the only two honest ways — walk every registered
route and assert none of them accepts an email, and compare the responses a known and an
unknown address produce, byte for byte.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import (
    EcomRecognition,
    EcomShippingTier,
    EcomTransaction,
    EcomTransactionLine,
    SellableExt,
)
from modules.ecom.backend.router import _hash_token
from modules.email.backend.models import EmailConfig, EmailMirrorJob

CHECKOUT = "/api/modules/ecom/checkout"
RECOGNITION = "/api/modules/ecom/recognition"


async def _configure_list(db_session: AsyncSession) -> None:
    """Every checkout needs a destination list — a shop that cannot record its customer
    is not configured to sell (the 409 this fixture exists to avoid)."""
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    await db_session.commit()


async def _set_tiers(db_session: AsyncSession, *cents: int) -> None:
    """Replace the shop's per-order shipping tiers (ecom08).

    `cents` are the amounts for consecutive bands 1–2, 3–6, 7+ when three are given; a
    single value is one open-ended tier. The conftest seeds a free open-ended tier for
    every DB test, so a test that wants a charge must say so here.
    """
    for row in (await db_session.execute(select(EcomShippingTier))).scalars().all():
        await db_session.delete(row)
    await db_session.flush()
    bands = [(1, 2), (3, 6), (7, None)] if len(cents) == 3 else [(1, None)]
    for (lo, hi), amount in zip(bands, cents, strict=True):
        db_session.add(
            EcomShippingTier(tenant_id="default", min_items=lo, max_items=hi, cents=amount)
        )
    await db_session.commit()


def _aware(value: datetime) -> datetime:
    """Read a stored timestamp back as timezone-aware.

    SQLite — the default test path — has no timestamptz, so a datetime written aware comes
    back NAIVE; Postgres returns it aware. That is a property of the test backend, not of
    the product (every instance runs Postgres), so the tests normalise on read rather than
    the route loosening a comparison it is right to keep strict.
    """
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


async def _sellable(
    db_session: AsyncSession,
    *,
    kind: str = "physical_good",
    price_cents: int = 2800,
    status: str = "published",
    editor_client: AsyncClient | None = None,
    **fields: object,
) -> Page:
    """Seed one sellable.

    An EVENT is seeded through the editor's own PUT when a client is supplied, and that is
    not fussiness: an event's availability is derived against the CLOCK, and a raw ORM
    insert read back through SQLite yields a naive `starts_at` that cannot be compared to
    an aware `now`. Writing it the way an author writes it keeps the fixture faithful to
    the real path and sidesteps a backend artifact rather than papering over it in the
    route. The existing event-facet suite seeds the same way for the same reason.
    """
    page = Page(slug=f"sell-{uuid.uuid4().hex[:8]}", title="Ember & Rye tee", status=status)
    db_session.add(page)
    await db_session.flush()
    await db_session.commit()

    if kind == "event" and editor_client is not None:
        starts_at = (datetime.now(UTC) + timedelta(days=30)).isoformat()
        res = await editor_client.put(
            f"/api/modules/ecom/sellables/{page.id}",
            json={
                "sellable_kind": "event",
                "brand": None,
                "price_cents": price_cents,
                "currency": "USD",
                "capacity": fields.get("capacity", 50),
                "starts_at": starts_at,
            },
        )
        assert res.status_code == 200, res.text
        return page

    defaults: dict[str, object] = {"inventory_units": 10} if kind == "physical_good" else {}
    if kind == "service":
        defaults = {"bookable": "offered"}
    if kind == "event":
        defaults = {"capacity": 50, "starts_at": datetime.now(UTC) + timedelta(days=30)}
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind=kind,
            price_cents=price_cents,
            currency="USD",
            **{**defaults, **fields},
        )
    )
    await db_session.commit()
    return page


def _body(page: Page, **over: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "email": "buyer@example.com",
        "lines": [{"page_id": str(page.id), "quantity": 1}],
    }
    payload.update(over)
    return payload


# --- the contract's shape ----------------------------------------------------


async def test_one_reference_on_every_surface(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """BACKLOG-0168 AC-.1/.3 — the buyer's screen, the owner's Orders tab and the receipt
    subject carry ONE string for one transaction, casing included.

    The screen used to derive its own (`transaction_id.slice(0, 8)`, lower-case) and the
    other two were upper-case: same eight hex digits, a "did this go through?" phone call.
    This reads the reference from all three places the way each consumer does and compares
    them, so a future change to `order_number` (prefix, length) cannot re-open the gap on
    one surface only.
    """
    from modules.ecom.backend import orders

    await _configure_list(db_session)
    await _set_tiers(db_session, 600)
    page = await _sellable(db_session)
    shipping = {
        "name": "John Hiemstra",
        "line1": "84 Bellows Street",
        "city": "Northampton",
        "region": "MA",
        "postal_code": "01060",
        "country": "US",
    }
    res = await anon_client.post(CHECKOUT, json=_body(page, shipping=shipping))
    assert res.status_code == 201, res.text
    checkout = res.json()
    on_screen = checkout["number"]
    assert on_screen == on_screen.upper() and len(on_screen) == 8

    # The Orders tab lists SETTLED states only, so settle it the way the suite does.
    row = await db_session.get(EcomTransaction, uuid.UUID(checkout["transaction_id"]))
    assert row is not None
    row.state = "paid"
    await db_session.commit()
    in_orders_tab = (await editor_client.get(f"/api/modules/ecom/orders/{row.id}")).json()["number"]

    lines = (
        (
            await db_session.execute(
                select(EcomTransactionLine).where(EcomTransactionLine.transaction_id == row.id)
            )
        )
        .scalars()
        .all()
    )
    # The receipt subject is built inline in `send_receipt` from the same `order_number`;
    # the body is the callable surface and carries the same "Order XXXXXXXX" line.
    receipt_text = orders.render_receipt_text(row, list(lines), site_name="Ember & Rye")

    assert on_screen == in_orders_tab == orders.order_number(row)
    assert f"Order {on_screen}" in receipt_text


async def test_email_is_the_only_universally_required_field(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.01 — a cart of services and events completes with an email and nothing else."""
    await _configure_list(db_session)
    service = await _sellable(db_session, kind="service", price_cents=50000)
    event = await _sellable(db_session, kind="event", price_cents=3500, editor_client=editor_client)

    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {"page_id": str(service.id), "quantity": 1},
                {"page_id": str(event.id), "quantity": 2},
            ],
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["state"] == "pending_payment"
    assert body["total_cents"] == 50000 + 3500 * 2
    # No address was asked for and none was stored.
    assert body["shipping_cents"] == 0


async def test_shipping_required_only_when_physical(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.02 — required when something must be shipped, never otherwise."""
    await _configure_list(db_session)
    await _set_tiers(db_session, 600)
    good = await _sellable(db_session)

    missing = await anon_client.post(CHECKOUT, json=_body(good))
    assert missing.status_code == 422
    assert missing.json()["error"]["code"] == "SHIPPING_REQUIRED"

    ok = await anon_client.post(
        CHECKOUT,
        json=_body(
            good,
            shipping={
                "name": "John Hiemstra",
                "line1": "84 Bellows Street",
                "city": "Northampton",
                "region": "MA",
                "postal_code": "01060",
                "country": "US",
            },
        ),
    )
    assert ok.status_code == 201, ok.text
    assert ok.json()["shipping_cents"] == 600


async def test_the_server_reprices_and_there_is_no_field_for_a_client_total(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.08 — a client-supplied amount is not ignored; it is unrepresentable."""
    await _configure_list(db_session)
    event = await _sellable(db_session, kind="event", price_cents=3500, editor_client=editor_client)

    # `extra="forbid"` on the contract: adding a money field is a 422, not a silently
    # dropped extra that a later refactor might start trusting.
    sneaky = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [{"page_id": str(event.id), "quantity": 1, "unit_price_cents": 1}],
        },
    )
    assert sneaky.status_code == 422

    top_level = await anon_client.post(CHECKOUT, json={**_body(event), "total_cents": 1})
    assert top_level.status_code == 422

    honest = await anon_client.post(
        CHECKOUT, json=_body(event, lines=[{"page_id": str(event.id), "quantity": 3}])
    )
    assert honest.status_code == 201
    assert honest.json()["total_cents"] == 3500 * 3


async def test_an_unavailable_sellable_cannot_be_bought(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The server's own availability judgment gates the sale, not the client's."""
    await _configure_list(db_session)
    sold_out = await _sellable(db_session, inventory_units=0)
    res = await anon_client.post(CHECKOUT, json=_body(sold_out))
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "SELLABLE_UNAVAILABLE"


async def test_a_draft_sellable_cannot_be_bought(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """There is no `?preview=1` escape on this route: previewing a draft is an editor's
    business, and BUYING one never is."""
    await _configure_list(db_session)
    draft = await _sellable(db_session, status="draft")
    res = await anon_client.post(CHECKOUT, json=_body(draft))
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "SELLABLE_NOT_FOUND"


async def test_no_email_list_configured_refuses_rather_than_mirroring_nowhere(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A shop that cannot record its customer is not finished setting up. Discovering
    that AFTER taking money would be worse than a clear refusal before."""
    good = await _sellable(db_session, kind="service")
    res = await anon_client.post(CHECKOUT, json=_body(good))
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "EMAIL_LIST_NOT_CONFIGURED"


async def test_a_chosen_list_without_a_chosen_provider_also_refuses(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """There is deliberately no default provider — picking one for a site would mean
    guessing which third party its customer list lives in. Half-configured is not
    configured, and the sale is refused rather than mirrored nowhere."""
    db_session.add(EmailConfig(tenant_id="default", provider=None, default_list_ref="list-1"))
    await db_session.commit()
    good = await _sellable(db_session, kind="service")
    res = await anon_client.post(CHECKOUT, json=_body(good))
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "EMAIL_LIST_NOT_CONFIGURED"


async def test_starting_a_checkout_captures_and_pushes_nothing(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.09, re-timed by BACKLOG-0337: an UNPAID checkout is not a customer, so no consent,
    no job and no push. The push-not-merely-enqueued guard moved with the capture: it is asserted
    on the settle paths in `test_esp_on_settle_0337.py` (`pushes == [job.id]`)."""
    await _configure_list(db_session)
    good = await _sellable(db_session, kind="service")
    res = await anon_client.post(CHECKOUT, json=_body(good))
    assert res.status_code == 201
    assert res.json()["state"] == "pending_payment"
    assert (await db_session.execute(select(EmailMirrorJob))).scalars().all() == []


# --- what gets recorded ------------------------------------------------------


async def test_line_items_are_queryable_columns_and_survive_the_sellable(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.11 — the line is a COPY, so deleting what was sold does not rewrite history."""
    await _configure_list(db_session)
    event = await _sellable(db_session, kind="event", price_cents=3500, editor_client=editor_client)
    # The section has to EXIST to be bought (ECOM-FRESH-M2g): a sellable with no option sets
    # refuses a line that names one, rather than recording a choice nobody offered.
    authored = await editor_client.put(
        f"/api/modules/ecom/sellables/{event.id}/variants",
        json={
            "variants": [
                {"option_1_key": "Section", "option_1_value": "VIP", "count_available": 20}
            ]
        },
    )
    assert authored.status_code == 200, authored.text

    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {
                    "page_id": str(event.id),
                    "quantity": 2,
                    "variant": [{"key": "Section", "value": "VIP"}],
                }
            ],
        },
    )
    assert res.status_code == 201, res.text

    # The merchant stops selling it: the extension row and its page both go. Deleted
    # EXPLICITLY rather than leaning on ON DELETE CASCADE, because that is a Postgres
    # runtime guarantee the SQLite unit path does not enforce — the existing M2b test
    # skips for exactly that reason. The claim under test here is not how the catalogue
    # deletes; it is that the transaction survives whatever the catalogue does.
    ext = await db_session.get(SellableExt, event.id)
    assert ext is not None
    await db_session.delete(ext)
    page = await db_session.get(Page, event.id)
    assert page is not None
    await db_session.delete(page)
    await db_session.commit()

    line = (await db_session.execute(select(EcomTransactionLine))).scalars().one()
    assert line.title == "Ember & Rye tee"
    assert line.quantity == 2
    assert line.unit_price_cents == 3500
    assert line.sellable_kind == "event"
    # The variant selection as sold — columns, not a blob.
    assert (line.variant_1_key, line.variant_1_value) == ("Section", "VIP")
    assert line.variant_2_key is None
    # And the sellable it described is genuinely gone.
    assert (await db_session.execute(select(SellableExt))).scalars().all() == []


async def test_the_unpaid_transaction_carries_the_contact_ref_and_its_hold(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.09's record half: the transaction carries `contact_ref` and its hold. The ESP
    capture itself waits for payment (BACKLOG-0337); no provider is contacted here."""
    await _configure_list(db_session)
    service = await _sellable(db_session, kind="service")

    res = await anon_client.post(CHECKOUT, json=_body(service))
    assert res.status_code == 201

    # BACKLOG-0337: the capture is at settle; the destination (EMAIL-F3 AC-F3.1, signup-list
    # fallback) is asserted there, in `test_esp_on_settle_0337.py`.
    assert (await db_session.execute(select(EmailMirrorJob))).scalars().all() == []

    txn = (await db_session.execute(select(EcomTransaction))).scalars().one()
    assert txn.contact_ref == "buyer@example.com"
    assert txn.state == "pending_payment"
    # The hold M3c will read (ADR-0055) — the pending row IS the reservation.
    assert _aware(txn.expires_at) > datetime.now(UTC)


async def test_a_checkout_list_alone_is_not_a_configured_shop(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """EMAIL-F3 R1 — the 409 precheck is on the SIGNUP half: a checkout ref with no signup ref
    is half a shop. Where a paid buyer lands (list-2) is asserted at settle (BACKLOG-0337)."""
    db_session.add(
        EmailConfig(
            tenant_id="default",
            provider="kit",
            default_list_ref="list-1",
            checkout_list_ref="list-2",
        )
    )
    await db_session.commit()
    service = await _sellable(db_session, kind="service")

    res = await anon_client.post(CHECKOUT, json=_body(service))
    assert res.status_code == 201
    # The capture to list-2 happens at settle (BACKLOG-0337; test_esp_on_settle_0337).
    assert (await db_session.execute(select(EmailMirrorJob))).scalars().all() == []

    # R1: the precheck is on the SIGNUP half. A checkout ref with no signup ref is half a shop.
    cfg = (await db_session.execute(select(EmailConfig))).scalars().one()
    cfg.default_list_ref = None
    await db_session.commit()
    res = await anon_client.post(CHECKOUT, json=_body(service))
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "EMAIL_LIST_NOT_CONFIGURED"


async def test_pii_is_the_stated_floor_and_no_more(
    anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.12 — a services/events cart stores no address, because none was asked for."""
    await _configure_list(db_session)
    event = await _sellable(db_session, kind="event", editor_client=editor_client)
    assert (await anon_client.post(CHECKOUT, json=_body(event))).status_code == 201

    txn = (await db_session.execute(select(EcomTransaction))).scalars().one()
    assert txn.ship_line1 is None and txn.ship_name is None and txn.ship_postal_code is None
    # No card column exists to check — which is the point. If one is ever added, this
    # assertion is where the review conversation starts.
    assert not any("card" in c.name or "pan" in c.name for c in txn.__table__.columns)


# --- recognition: the security half ------------------------------------------


async def test_there_is_no_email_keyed_lookup_endpoint(anon_client: AsyncClient) -> None:
    """AC-M3b.03, asserted STRUCTURALLY.

    Orly's gate: if an endpoint that takes an email and returns a name or an address
    exists at all, it will eventually be called with one. So the assertion is not "we do
    not call it" but "it is not there" — walked over every route this module registers.
    """
    from modules.ecom.backend.router import router
    from tests._routes import api_routes

    # BACKLOG-0233: walk THROUGH included routers — a flat scan of `router.routes` sees only the
    # wrappers and this assertion would pass having checked nothing. So also assert the walk
    # reached the routes it is meant to police.
    routes = list(api_routes(router.routes))
    assert any(r.path.endswith("/checkout") for r in routes), "the walk found no checkout route"
    for route in routes:
        fields: set[str] = set()
        body_model = getattr(getattr(route, "body_field", None), "type_", None)
        if body_model is not None and hasattr(body_model, "model_fields"):
            fields |= set(body_model.model_fields)
        for param in (
            getattr(route, "dependant", None).query_params
            if getattr(route, "dependant", None)
            else []
        ):
            fields.add(param.name)
        path = getattr(route, "path", "")
        # The ONE route that takes an email is checkout, which CREATES a transaction with
        # it. It answers no question about the address: the response is identical whether
        # or not that buyer has ever bought before (proven in the next test).
        if path.endswith("/checkout"):
            continue
        assert "email" not in fields, f"{path} accepts an email"

    # And the recognition route in particular accepts nothing at all.
    recognition = next(r for r in routes if r.path.endswith("/recognition"))
    assert getattr(recognition, "body_field", None) is None
    assert [p.name for p in recognition.dependant.query_params] == []


async def test_a_stranger_learns_nothing(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.04 — a known and an unknown address produce byte-identical responses.

    Timing is deliberately NOT asserted by wall clock: a timing test would be flaky, and
    the stronger claim is that there is no branch to time. Nothing in the handler looks
    the address up, so there is nothing that could diverge.
    """
    await _configure_list(db_session)
    good = await _sellable(db_session, kind="service")

    first = await anon_client.post(CHECKOUT, json=_body(good, email="regular@example.com"))
    assert first.status_code == 201

    known = await anon_client.post(CHECKOUT, json=_body(good, email="regular@example.com"))
    stranger = await anon_client.post(CHECKOUT, json=_body(good, email="nobody@example.com"))

    assert known.status_code == stranger.status_code
    k, s = known.json(), stranger.json()
    # The ids differ (two different transactions), and `number` is derived from the id
    # (BACKLOG-0168) so it differs with them — everything a stranger could LEARN from is
    # identical: no greeting, no name, no address, no "you have bought before" flag.
    for key in ("transaction_id", "number"):
        k.pop(key), s.pop(key)
    assert k == s
    # ADDING A KEY HERE NEEDS A REASON, and the reason must be that the value cannot vary
    # with WHO is asking. `tax_cents`/`tax_display` (ecom06) qualify: tax is derived from the
    # address in THIS request and the shop's own rate table, never from anything stored about
    # the buyer — so a returning customer and a stranger posting the same body get the same
    # two values. A field derived from the buyer's history would belong nowhere near this
    # response, and this assertion is what makes that a decision rather than an oversight.
    # `discount_cents`/`discount_display`/`coupon_code`/`shipping_waived` (ecom08) qualify on
    # the same grounds: they derive from the code in THIS request and the shop's own coupon
    # and tier tables, never from anything stored about the buyer. `paid_line` (BACKLOG-0180)
    # qualifies: it is the MERCHANT's setting — one sentence for every buyer — and carries
    # nothing about who is asking. `shipping_waived_reason` (BACKLOG-0197) qualifies: it is
    # derived from THIS cart's discounted goods against the shop's own threshold, or from the
    # code in this request — the same two sources, nothing about the buyer. `receipt_emailed`
    # (BACKLOG-0314) qualifies: it is whether THIS SITE has a sending key, the same for everyone.
    # `is_gift` (0325, S4 review #2) qualifies: it echoes whether THIS request carried a card.
    assert set(k) == {
        "state",
        "currency",
        "subtotal_cents",
        "subtotal_display",
        "shipping_cents",
        "shipping_display",
        "tax_cents",
        "tax_display",
        "discount_cents",
        "discount_display",
        "coupon_code",
        "shipping_waived",
        "shipping_waived_reason",
        "total_cents",
        "total_display",
        "lines",
        "paid_line",
        "receipt_emailed",
        "is_gift",
    }


async def test_no_token_is_written_before_consent(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.06 — the default is NO token, and checkout completes fully without one.

    A client that never implements the consent surface cannot accidentally opt a visitor
    in, because `remember_me` defaults to False and the server never issues one unasked.
    """
    await _configure_list(db_session)
    good = await _sellable(db_session, kind="service")

    res = await anon_client.post(CHECKOUT, json=_body(good))
    assert res.status_code == 201
    assert "tlr_known_buyer" not in res.cookies
    assert (await db_session.execute(select(EcomRecognition))).scalars().all() == []


async def test_a_returning_buyer_on_their_own_device_is_greeted_and_prefilled(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M3b.05 — from the TOKEN alone. Nothing here is keyed to a typed address."""
    await _configure_list(db_session)
    good = await _sellable(db_session)

    bought = await anon_client.post(
        CHECKOUT,
        json=_body(
            good,
            remember_me=True,
            shipping={
                "name": "John Hiemstra",
                "line1": "84 Bellows Street",
                "city": "Northampton",
                "region": "MA",
                "postal_code": "01060",
                "country": "US",
            },
        ),
    )
    assert bought.status_code == 201
    token = bought.cookies.get("tlr_known_buyer")
    assert token, "consent was given, so a token should have been issued"

    stored = (await db_session.execute(select(EcomRecognition))).scalars().one()
    # BACKLOG-0589: the row keeps no address. The token binds to its orders (0528), not to an email.
    assert "normalized_email" not in EcomRecognition.__table__.columns
    row = (await db_session.execute(select(EcomRecognition.__table__))).mappings().one()
    assert not [k for k, v in row.items() if isinstance(v, str) and "@" in v], dict(row)
    # Stored HASHED — a database read yields nothing replayable.
    assert stored.token_hash != token
    assert stored.token_hash == _hash_token(token)

    seen = await anon_client.get(RECOGNITION, cookies={"tlr_known_buyer": token})
    assert seen.status_code == 200
    body = seen.json()
    assert body["greeting_name"] == "John Hiemstra"
    assert body["shipping"]["line1"] == "84 Bellows Street"
    assert body["shipping"]["postal_code"] == "01060"


async def test_an_unknown_device_is_204_and_says_nothing(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """No body, no hint, and the same answer whether or not that person has ever bought."""
    await _configure_list(db_session)
    good = await _sellable(db_session, kind="service")
    first = await anon_client.post(CHECKOUT, json=_body(good, email="regular@example.com"))
    assert first.status_code == 201

    no_cookie = await anon_client.get(RECOGNITION)
    assert no_cookie.status_code == 204
    assert no_cookie.content == b""

    junk = await anon_client.get(RECOGNITION, cookies={"tlr_known_buyer": "not-a-real-token"})
    assert junk.status_code == 204
    assert junk.content == b""


async def test_an_expired_token_is_not_recognised(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A token past its window is as good as no token — the row is not deleted, so the
    absence of recognition is never mistaken for the absence of a customer."""
    db_session.add(
        EcomRecognition(
            token_hash=_hash_token("expired-token"),
            tenant_id="default",
            greeting_name="John",
            expires_at=datetime.now(UTC) - timedelta(days=1),
        )
    )
    await db_session.commit()

    res = await anon_client.get(RECOGNITION, cookies={"tlr_known_buyer": "expired-token"})
    assert res.status_code == 204
