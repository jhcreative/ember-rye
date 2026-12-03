"""ECOM-FRESH-M1a — the Kit adapter proof (ADR-0056 §1/§6/§7/§9, EMAIL-00 F2b).

Every stubbed status code here was OBSERVED against a live Kit account on 2026-07-29
(see the table in `kit.py`); these tests pin that observed contract so a future edit that
drifts from it fails here rather than in production. No network: an `httpx.MockTransport`
stands in for Kit, so the suite runs in CI with no credentials and no live subscriber.

The live-account truth-pass is a separate, manual gate (PP-14 analogue for an external
dependency) — it cannot run in CI because it needs a real ESP key.
"""

from __future__ import annotations

import json
from collections.abc import Callable

import httpx
import pytest

from .. import credentials
from ..credentials import EmailCredsNotConfigured
from ..kit import KitProvider
from ..provider import ProviderTransientError

FORM_ID = "9741938"
EMAIL = "buyer@example.com"


def _kit(handler: Callable[[httpx.Request], httpx.Response]) -> KitProvider:
    return KitProvider(base_url="https://kit.test/v4", transport=httpx.MockTransport(handler))


def _subscriber(status: int, subscriber_id: int = 4230043005, state: str = "inactive"):
    return httpx.Response(
        status,
        json={"subscriber": {"id": subscriber_id, "email_address": EMAIL, "state": state}},
    )


@pytest.fixture(autouse=True)
def _kit_key():
    """Publish the key the way production does — through the registry's resolution seam. There
    is no environment path to set since 2026-07-31; the database is the only store."""
    with credentials.resolved({"kit": ["kit_primary_test_key"]}):
        yield



async def test_happy_path_creates_pending_then_adds_to_form() -> None:
    """The observed two-step sequence, in order, with the address landing on the form."""
    seen: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, json.loads(request.content)))
        if request.url.path.endswith("/subscribers") and "/forms/" not in request.url.path:
            return _subscriber(201)
        return _subscriber(201)

    result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert result.outcome == "accepted"
    assert result.provider_ref == "4230043005"
    assert [path for path, _ in seen] == [
        "/v4/subscribers",
        f"/v4/forms/{FORM_ID}/subscribers",
    ], "create MUST precede the form add — the form endpoint 404s for an unknown address"


async def test_pending_handoff_is_not_optional() -> None:
    """AC-6 / ADR-0056 §6 — the anti-poison control.

    Kit's create endpoint DEFAULTS to `state: active`. If this assertion ever fails, the
    adapter is force-adding confirmed subscribers: bot and typo injections become real
    subscribers and the double-opt-in posture is void. There is deliberately no parameter
    to change this, so the only way to break it is to edit `_PENDING_STATE`.
    """
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _subscriber(201)

    await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert bodies[0]["state"] == "inactive"
    assert all(
        body.get("state", "inactive") == "inactive" for body in bodies
    ), "no request may request a confirmed add"


async def test_the_api_key_travels_only_in_the_auth_header() -> None:
    """ADR-0056 §7 — the key never enters a URL (access logs) or a request body."""
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return _subscriber(201)

    await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    for request in captured:
        assert request.headers["X-Kit-Api-Key"] == "kit_primary_test_key"
        assert "kit_primary_test_key" not in str(request.url)
        assert "kit_primary_test_key" not in request.content.decode()


async def test_repeat_subscribe_is_idempotent_on_kits_side() -> None:
    """Observed: a repeat create/add returns 200 (not 201) with the same id. A re-delivered
    mirror job must therefore still read as `accepted`, not as a failure."""

    def handler(request: httpx.Request) -> httpx.Response:
        return _subscriber(200)

    result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert result.outcome == "accepted"
    assert result.provider_ref == "4230043005"


async def test_unknown_form_is_permanent_not_a_retry() -> None:
    """Observed: an unknown form id 404s. Retrying a mistyped form cannot succeed and
    would drain the tenant's quota (ADR-0056 §8), so it terminates."""

    def handler(request: httpx.Request) -> httpx.Response:
        if "/forms/" in request.url.path:
            return httpx.Response(404, json={"errors": ["Not Found"]})
        return _subscriber(201)

    result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref="1")

    assert result.outcome == "rejected"
    assert result.detail == "unknown_list_ref"


async def test_non_numeric_list_ref_never_reaches_the_network() -> None:
    """A misconfigured list_ref is caught locally so it is distinguishable from a real
    404 — and so a configuration error costs the ESP nothing."""

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover
        raise AssertionError("no request should be made for an invalid list_ref")

    result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref="newsletter")

    assert result.outcome == "rejected"
    assert result.detail == "invalid_list_ref"


async def test_bad_key_is_rejected_not_retried() -> None:
    """Observed: a bad key 401s. Credentials do not fix themselves, so this is terminal."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"errors": ["Unauthorized"]})

    result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert result.outcome == "rejected"
    assert result.detail == "provider_unauthorized"


async def test_rotation_falls_through_to_the_secondary_key() -> None:
    """AC-5 two-key overlap: a retired primary must not be an outage."""
    keys_tried: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        key = request.headers["X-Kit-Api-Key"]
        keys_tried.append(key)
        if key == "kit_retired_key":
            return httpx.Response(401, json={"errors": ["Unauthorized"]})
        return _subscriber(201)

    # Both slots live, primary first — the shape a rotation actually has.
    with credentials.resolved({"kit": ["kit_retired_key", "kit_live_key"]}):
        result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert result.outcome == "accepted"
    assert keys_tried[0] == "kit_retired_key"
    assert "kit_live_key" in keys_tried


async def test_throttling_defers_rather_than_failing() -> None:
    """429 means the address is fine and we are too fast — the spine backs off."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"errors": ["Too Many Requests"]})

    result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert result.outcome == "deferred"
    assert result.detail == "provider_rate_limited"


async def test_provider_outage_raises_transient_so_the_mirror_lags_not_vanishes() -> None:
    """ADR-0056 §4 — a Kit 5xx degrades to 'mirror lags', never 'consented signup lost'."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="upstream unavailable")

    with pytest.raises(ProviderTransientError):
        await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)


async def test_transport_failure_is_transient_and_leaks_nothing() -> None:
    """A timeout/reset never got an answer, so it retries — and the raised message carries
    only our own words (a transport exception can embed the URL; an audit row must not
    inherit provider or credential material)."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("kit_primary_test_key leaked into the transport error")

    with pytest.raises(ProviderTransientError) as excinfo:
        await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert "kit_primary_test_key" not in str(excinfo.value)


async def test_refusal_carries_a_public_code_never_a_provider_body() -> None:
    """Orly's F2b gate: `detail` is written to the audit trail, so an adapter must never
    stuff a raw ESP response into it."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            422, json={"errors": [f"{EMAIL} is blocked; internal ref 12345"]}
        )

    result = await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)

    assert result.outcome == "rejected"
    assert result.detail == "provider_refused"
    assert EMAIL not in (result.detail or "")
    assert "12345" not in (result.detail or "")


async def test_unconfigured_tenant_fails_honestly() -> None:
    """No key → the mirror fails honestly rather than pretending to sync (ADR-0056 §9).

    `credentials.resolved({})` is the honest "this site has entered nothing" state now that the
    database is the only store — there is no environment variable left to unset."""

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover
        raise AssertionError("no request should be made without credentials")

    with credentials.resolved({}), pytest.raises(EmailCredsNotConfigured):
        await _kit(handler).subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)


async def test_first_name_is_threaded_and_unknown_attrs_are_dropped() -> None:
    """Merge fields must not 422 a consented signup: only `first_name` maps to a Kit column,
    and an unknown key is dropped rather than sent to a custom field that may not exist."""
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _subscriber(201)

    await _kit(handler).subscribe(
        email=EMAIL, attrs={"first_name": "Ada", "favourite_colour": "green"}, list_ref=FORM_ID
    )

    assert bodies[0]["first_name"] == "Ada"
    assert "favourite_colour" not in bodies[0]


async def test_a_full_name_becomes_kits_first_name_and_an_explicit_one_wins() -> None:
    """BACKLOG-0130 — checkout hands over `name`; the SPLIT belongs to Kit's adapter.

    Checkout has one free-text field and does not guess at it. Kit is the provider that wants a
    first name, so the guess is made here, where Kit's vocabulary already lives (§1). The rule
    that matters is the last assertion: an explicit `first_name` beats the heuristic, because a
    caller that knows must always outrank a layer that infers.
    """
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _subscriber(201)

    kit = _kit(handler)
    await kit.subscribe(email=EMAIL, attrs={"name": "Heather Reilly Hiemstra"}, list_ref=FORM_ID)
    assert bodies[0]["first_name"] == "Heather"
    assert "name" not in bodies[0]  # Kit vocabulary only — the raw field never leaves here

    bodies.clear()
    await kit.subscribe(
        email=EMAIL, attrs={"name": "Anne-Marie van der Berg", "first_name": "Anne-Marie"},
        list_ref=FORM_ID,
    )
    assert bodies[0]["first_name"] == "Anne-Marie"

    # No name at all is not an error and not a blank column — the key is simply absent.
    bodies.clear()
    await kit.subscribe(email=EMAIL, attrs={}, list_ref=FORM_ID)
    assert "first_name" not in bodies[0]
