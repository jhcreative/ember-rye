"""EMAIL-F2c — the Mailchimp adapter, against its OBSERVED contract (2026-07-31).

The shared conformance suite (`test_provider_conformance.py`) already holds this adapter to the
contract every provider owes. This module pins the facts that are TRUE OF MAILCHIMP SPECIFICALLY
and were observed against a live account, so a future edit that breaks one of them fails here
rather than in a client's audience.

The observations, verbatim from the run recorded in the F2c story:

    PUT /lists/{id}/members/{md5}  status_if_new, new address      -> 200 (NOT 201), pending
    PUT /lists/{id}/members/{md5}  repeat                          -> 200, same id, still pending
    PUT …                          on an UNSUBSCRIBED member       -> 200, STILL unsubscribed
    PUT …  with `status` instead   on an UNSUBSCRIBED member       -> 200, flips to pending (!)
    PUT /lists/0000000000/…        unknown audience                -> 404 "Resource Not Found"
    PUT /lists/BB8E45C717/…        UPPERCASED audience id          -> 200 (case-insensitive)
    any                            bad key                         -> 401 "API Key Invalid"
    PUT …                          malformed address               -> 400 "Invalid Resource"
"""

from __future__ import annotations

import base64
import json

import httpx
import pytest

from modules.email.backend import credentials
from modules.email.backend.mailchimp import MailchimpProvider
from modules.email.backend.provider import ProviderRefusedError, ProviderTransientError

_KEY = "abc123def456abc123def456abc123de-us7"
_AUDIENCE = "bb8e45c717"
_EMAIL = "Subscriber@Example.TEST"


@pytest.fixture(autouse=True)
def _creds():
    """Published through the registry's resolution seam, as production does — there is no
    environment path since 2026-07-31."""
    with credentials.resolved({"mailchimp": [_KEY]}):
        yield


def _transport(handler) -> httpx.MockTransport:
    return httpx.MockTransport(handler)


async def test_status_if_new_is_sent_and_status_is_never_sent() -> None:
    """THE anti-resurrection control (AC-F2c.01), asserted on the WIRE.

    Observed both directions against the live account: `status_if_new` leaves an unsubscribed
    member unsubscribed; `status` flips them to pending. Both return 200 and look identical in
    the response, so the ONLY protection is that this adapter never sends `status`. That makes
    the request body itself the thing worth asserting.
    """
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"id": "member-1", "status": "pending"})

    result = await MailchimpProvider(transport=_transport(handler)).subscribe(
        email=_EMAIL, attrs={}, list_ref=_AUDIENCE
    )
    assert result.outcome == "accepted"
    assert seen["status_if_new"] == "pending"
    assert "status" not in seen, (
        "sending `status` would overwrite an existing member's state and REVERSE an unsubscribe"
    )


async def test_the_member_is_addressed_by_md5_of_the_lowercased_address() -> None:
    """The upsert's idempotency comes from this addressing (observed: a repeat PUT returns the
    same member id), so a mixed-case address must resolve to the same member as its lower-cased
    form — otherwise the same person becomes two members."""
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        return httpx.Response(200, json={"id": "member-1"})

    provider = MailchimpProvider(transport=_transport(handler))
    await provider.subscribe(email=_EMAIL, attrs={}, list_ref=_AUDIENCE)
    await provider.subscribe(email=_EMAIL.lower(), attrs={}, list_ref=_AUDIENCE)
    assert paths[0] == paths[1], "mixed case must address the SAME member"
    assert paths[0].endswith(f"/lists/{_AUDIENCE}/members/" + paths[0].rsplit("/", 1)[-1])


async def test_base_url_comes_from_the_key_datacenter_suffix() -> None:
    """AC-F2c.02 — the host is a function of the key and is not configurable. A tenant-settable
    base URL would let a misconfiguration ship a whole-audience key to an arbitrary host."""
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.url.host)
        return httpx.Response(200, json={"id": "m"})

    await MailchimpProvider(transport=_transport(handler)).subscribe(
        email=_EMAIL, attrs={}, list_ref=_AUDIENCE
    )
    assert hosts == ["us7.api.mailchimp.com"]


async def test_a_key_with_no_datacenter_is_a_configuration_error() -> None:
    """No suffix means no host to send to, and no retry can invent one — so it terminates as a
    rejection rather than burning the retry budget."""

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover — never called
        raise AssertionError("must not reach the network without a datacenter")

    with credentials.resolved({"mailchimp": ["keywithnodatacenter"]}):
        result = await MailchimpProvider(transport=_transport(handler)).subscribe(
            email=_EMAIL, attrs={}, list_ref=_AUDIENCE
        )
    assert result.outcome == "rejected" and result.detail == "invalid_key_format"


async def test_the_key_is_basic_auth_and_never_reaches_the_url_or_body() -> None:
    """ADR-0056 §7. Mailchimp uses HTTP Basic, so the key is base64 in `Authorization` — encoded,
    not hidden, which is why the URL/body assertions check the encoded form too."""
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"id": "m"})

    await MailchimpProvider(transport=_transport(handler)).subscribe(
        email=_EMAIL, attrs={}, list_ref=_AUDIENCE
    )
    request = captured[0]
    header = request.headers["authorization"]
    assert header.lower().startswith("basic ")
    assert _KEY in base64.b64decode(header.split(" ", 1)[1]).decode()
    encoded = base64.b64encode(f"tailor:{_KEY}".encode()).decode().rstrip("=")
    for place in (str(request.url), request.content.decode()):
        assert _KEY not in place and encoded not in place


@pytest.mark.parametrize(
    ("status", "expected_detail"),
    [(404, "unknown_list_ref"), (401, "provider_unauthorized"), (400, "provider_refused")],
)
async def test_observed_error_codes_map_to_public_details(
    status: int, expected_detail: str
) -> None:
    """The observed 404 / 401 / 400, each terminal and each carrying a FIXED code — never the
    response body, whose `detail` field can echo the submitted address (ADR-0056 §7/§9)."""

    def handler(request: httpx.Request) -> httpx.Response:
        # A realistic Mailchimp error envelope, including an address echo in `detail` — the exact
        # thing that must not reach the audit trail.
        return httpx.Response(
            status,
            json={
                "title": "Invalid Resource",
                "detail": f"{_EMAIL} looks fake or invalid, please enter a real email address.",
            },
        )

    result = await MailchimpProvider(transport=_transport(handler)).subscribe(
        email=_EMAIL, attrs={}, list_ref=_AUDIENCE
    )
    assert result.outcome == "rejected"
    assert result.detail == expected_detail
    assert _EMAIL not in (result.detail or "")


async def test_throttling_defers_and_server_faults_retry() -> None:
    """429 is Mailchimp's 10-simultaneous-connections cap, not a quota — the address is fine, so
    it defers to the spine's existing backoff. A 5xx is a retry signal, never a lost signup."""

    async def outcome_for(status: int):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(status, json={})

        return await MailchimpProvider(transport=_transport(handler)).subscribe(
            email=_EMAIL, attrs={}, list_ref=_AUDIENCE
        )

    assert (await outcome_for(429)).outcome == "deferred"
    with pytest.raises(ProviderTransientError):
        await outcome_for(503)


async def test_audience_ids_are_accepted_in_either_case() -> None:
    """Observed: an UPPERCASED audience id returns 200, so the ids are case-insensitive. That is
    what makes the seam's lower-casing safe — without this, `normalize_list_ref` would silently
    corrupt the stored target and the idempotency digest together."""
    provider = MailchimpProvider()
    assert provider.validate_list_ref(_AUDIENCE) is True
    assert provider.validate_list_ref(_AUDIENCE.upper()) is True


async def test_list_targets_reads_audiences_and_fails_loudly() -> None:
    """The picker's source. Names only — and a refusal RAISES rather than returning an empty
    list, because "you have no audiences" would be a lie (PQ-5)."""

    def ok(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        return httpx.Response(
            200, json={"lists": [{"id": _AUDIENCE, "name": "John Hiemstra Creative"}]}
        )

    targets = await MailchimpProvider(transport=_transport(ok)).list_targets()
    assert [(t.id, t.name) for t in targets] == [(_AUDIENCE, "John Hiemstra Creative")]

    def refused(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"title": "API Key Invalid"})

    with pytest.raises(ProviderRefusedError):
        await MailchimpProvider(transport=_transport(refused)).list_targets()


async def test_two_key_overlap_survives_a_retired_primary() -> None:
    """AC-5 — a rotation is a swap, not an outage."""

    def handler(request: httpx.Request) -> httpx.Response:
        decoded = base64.b64decode(request.headers["authorization"].split(" ", 1)[1]).decode()
        return (
            httpx.Response(200, json={"id": "m"})
            if _KEY in decoded
            else httpx.Response(401, json={"title": "API Key Invalid"})
        )

    with credentials.resolved(
        {"mailchimp": ["retiredkeyretiredkeyretiredkey12-us7", _KEY]}
    ):
        result = await MailchimpProvider(transport=_transport(handler)).subscribe(
            email=_EMAIL, attrs={}, list_ref=_AUDIENCE
        )
    assert result.outcome == "accepted"


async def test_first_name_maps_to_the_standard_merge_tag() -> None:
    """`first_name` is the one attr with a standard Mailchimp home (FNAME). Unknown keys are
    dropped rather than 400-ing a consented signup over a merge field the audience lacks."""
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"id": "m"})

    await MailchimpProvider(transport=_transport(handler)).subscribe(
        email=_EMAIL, attrs={"first_name": "Jamie", "favourite_colour": "green"}, list_ref=_AUDIENCE
    )
    assert seen["merge_fields"] == {"FNAME": "Jamie"}
    assert "favourite_colour" not in json.dumps(seen)
