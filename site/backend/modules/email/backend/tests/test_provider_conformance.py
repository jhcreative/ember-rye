"""The adapter conformance suite — one contract every ESP adapter must satisfy (EMAIL-F2d).

WHY THIS EXISTS. ADR-0056's load-bearing invariants (the pending handoff, vocabulary
containment, key custody, honest outcome mapping, audit-safe detail codes) were each proven
once, by hand, against Kit in M1a. Proven-once is not the same as guaranteed-for-the-next-one:
the third provider is written by whoever is available, months later, against a different API,
and the invariant that silently does not hold is the one nobody re-derives.

So the checks are PARAMETRIZED OVER `specs.SPECS`. A new provider is picked up automatically —
adding a spec row and a factory is enough to be held to the whole contract, with no test edit.
That is the N≥3 claim made checkable rather than asserted.

HOW IT STAYS GENERIC ACROSS PROVIDERS WITH DIFFERENT APIS. It never encodes an endpoint, a
path, or a payload shape — those are the adapter's private business (ADR-0056 §1), and a suite
that knew them would be the vocabulary leak it is meant to prevent. Instead it drives each
adapter through a stub transport that answers EVERY request the same way, and asserts on what
comes back out of the seam. "All requests 429 → deferred" is meaningful whether the adapter
made one call or three, to whatever URLs it likes.

Two conventions make that possible, and both are already the shipped Kit pattern:
  * an adapter's constructor accepts `transport=` (an `httpx.AsyncBaseTransport`), so a test
    can answer its calls without a network. Deliberately NOT `base_url=`: a tenant-settable
    base URL would be a credential-exfiltration sink, and for a provider whose host is derived
    from its key (Mailchimp's datacenter suffix) overriding it would void that derivation.
  * an adapter declares `public_detail_codes`.

WHAT THIS SUITE CANNOT DO is verify an adapter against the real provider. Live behaviour is
observed at the truth-pass, per provider, and pinned in that adapter's own test module (see
`test_kit_adapter.py`). This proves the SHAPE of the contract; the truth-pass proves the facts.
"""

from __future__ import annotations

import base64
import binascii
import inspect

import httpx
import pytest

from modules.email.backend import credentials, registry, specs
from modules.email.backend.provider import (
    EmailProvider,
    ProviderRefusedError,
    ProviderTransientError,
    SubscribeResult,
)

# One sentinel per credential slot. Distinctive enough that finding it anywhere it should not
# be (a URL, a query string, a body, an exception message) is unambiguous.
_PRIMARY_KEY = "sk-conformance-primary-2f9c1e"
_SECONDARY_KEY = "sk-conformance-secondary-7a4b0d"
_EMAIL = "conformance-subject@example.test"

# Candidate list ids spanning the shapes real ESPs use (numeric form id, alphanumeric audience
# id). The adapter's own `validate_list_ref` picks the one that fits it — so the suite needs no
# per-provider table, and proving that at least one plausible id is ACCEPTED is itself a check
# (a validator that rejects everything would otherwise pass every other test vacuously).
_LIST_REF_CANDIDATES = ("9741938", "a1b2c3d4e5", "abc123def", "12ab34cd56")


def _spec_ids(spec: specs.ProviderSpec) -> str:
    return spec.name


@pytest.fixture(params=specs.SPECS, ids=_spec_ids)
def spec(request) -> specs.ProviderSpec:
    """Every real, selectable ESP in this build. The `noop` double is absent by construction —
    it has no spec, because it is not a provider a site can be wired to."""
    return request.param


@pytest.fixture(autouse=True)
def _credentials(spec: specs.ProviderSpec):
    """Both key slots populated, so the two-key overlap path is live for every check.

    Published through `credentials.resolved` — the SAME mechanism the registry uses in
    production. Since 2026-07-31 there is no environment path to fake, which makes this the
    only way to supply a key and therefore the honest thing for the suite to exercise."""
    with credentials.resolved({spec.name: [_PRIMARY_KEY, _SECONDARY_KEY]}):
        yield


class _StubTransport(httpx.AsyncBaseTransport):
    """Answers every request identically and records what was sent.

    `status` drives the outcome matrix; `raise_transport_error` simulates the request never
    getting an answer. The recorded requests are what the custody checks inspect.
    """

    def __init__(self, status: int = 200, raise_transport_error: bool = False) -> None:
        self.status = status
        self.raise_transport_error = raise_transport_error
        self.requests: list[httpx.Request] = []

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.raise_transport_error:
            raise httpx.ConnectError("stub: simulated transport failure", request=request)
        # A body generic enough for any adapter to parse or ignore. `id` covers adapters that
        # look for a provider reference; the extra keys are harmlessly unread.
        return httpx.Response(
            self.status,
            json={
                "id": "provider-ref-1",
                "subscriber": {"id": "provider-ref-1", "state": "inactive"},
                "status": "pending",
            },
            request=request,
        )


def _build(spec: specs.ProviderSpec, transport: httpx.AsyncBaseTransport) -> EmailProvider:
    """Construct the adapter with a stub transport. The `transport=` keyword IS part of the
    contract — an adapter without it cannot be conformance-tested at all, and the failure below
    says so rather than erroring obscurely."""
    factory = registry._FACTORIES[spec.name]  # the suite tests the registry
    try:
        return factory(transport=transport)
    except TypeError as exc:  # pragma: no cover — only on a non-conforming adapter
        pytest.fail(
            f"{spec.name}: adapter must accept a `transport=` keyword so its calls can be "
            f"answered without a network ({exc})"
        )


def _valid_list_ref(provider: EmailProvider, spec: specs.ProviderSpec) -> str:
    for candidate in _LIST_REF_CANDIDATES:
        if provider.validate_list_ref(candidate):
            return candidate
    pytest.fail(
        f"{spec.name}: validate_list_ref rejected every candidate id {_LIST_REF_CANDIDATES!r}. "
        f"Add a representative id for this provider's shape."
    )


async def _subscribe(spec: specs.ProviderSpec, transport: _StubTransport) -> SubscribeResult:
    provider = _build(spec, transport)
    return await provider.subscribe(
        email=_EMAIL, attrs={"first_name": "Conformance"}, list_ref=_valid_list_ref(provider, spec)
    )


# ── the seam is implemented, and named consistently ────────────────────────────


def test_adapter_implements_the_whole_seam(spec: specs.ProviderSpec) -> None:
    """A spec, a factory, and an adapter that actually satisfies the interface — the three
    things `registry`'s import-time assertion cannot check on its own."""
    provider = _build(spec, _StubTransport())
    assert isinstance(provider, EmailProvider)
    # The adapter's `name` is what lands on consent rows and mirror jobs, so a mismatch with the
    # spec would make the audit trail name a provider the config never selected.
    assert provider.name == spec.name


def test_subscribe_cannot_be_asked_for_a_confirmed_add(spec: specs.ProviderSpec) -> None:
    """AC-6 / ADR-0056 §6, checked STRUCTURALLY rather than behaviourally.

    The pending handoff is the anti-poison control: force-adding an address as already-confirmed
    bypasses the ESP's own confirmation and turns bot and typo submissions into real subscribers.
    The spine's defence is that the unsafe call is UNREPRESENTABLE — there is no argument by
    which a caller could request it. So the check is on the signature: exactly the three
    keyword-only parameters the seam declares, and nothing else. A `status=` or `confirmed=`
    kwarg added to an adapter fails here, at the moment it is written.
    """
    provider = _build(spec, _StubTransport())
    params = inspect.signature(provider.subscribe).parameters
    assert set(params) == {"email", "attrs", "list_ref"}, (
        f"{spec.name}: subscribe takes {sorted(params)} — an extra parameter is a way to ask "
        f"for a non-pending add, which AC-6 forbids"
    )
    assert all(p.kind is inspect.Parameter.KEYWORD_ONLY for p in params.values())


def test_pending_handoff_mechanism_is_declared_honestly(spec: specs.ProviderSpec) -> None:
    """A `LIST_SETTING` provider cannot pin pending state per request, so AC-6 does not hold
    structurally for it and the editor must say so. No such provider ships today; this test is
    the tripwire that makes adding one a deliberate, reviewed act rather than a quiet merge."""
    assert spec.pending_handoff in specs.PendingHandoff
    if spec.pending_handoff is specs.PendingHandoff.LIST_SETTING:  # pragma: no cover
        pytest.fail(
            f"{spec.name} declares LIST_SETTING double opt-in: AC-6 cannot hold structurally "
            f"for it. This needs an ADR-0056 amendment and Orly's BP-6 review before shipping."
        )


# ── list_ref shape: offline, and it actually discriminates ─────────────────────


def test_validate_list_ref_is_offline_and_rejects_the_obviously_wrong(
    spec: specs.ProviderSpec,
) -> None:
    """Shape checking must cost the tenant's ESP quota nothing and must stay distinguishable
    from a real "no such list" — so it makes no request, and it says no to junk."""
    transport = _StubTransport()
    provider = _build(spec, transport)
    assert provider.validate_list_ref(_valid_list_ref(provider, spec)) is True
    for junk in ("", "   ", "not a list ref", "../../etc/passwd", "list ref with spaces"):
        assert provider.validate_list_ref(junk) is False, f"{spec.name} accepted {junk!r}"
    assert transport.requests == [], f"{spec.name}: validate_list_ref made a network call"


# ── outcome mapping: honest, and never a silent success (AC-7, §4/§9) ──────────


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (200, "accepted"),
        (201, "accepted"),
        (401, "rejected"),
        (403, "rejected"),
        (404, "rejected"),
        (422, "rejected"),
        (429, "deferred"),
    ],
)
async def test_outcome_mapping_is_honest(
    spec: specs.ProviderSpec, status: int, expected: str
) -> None:
    """The matrix every adapter owes the mirror's state machine.

    `accepted` means handed over PENDING — never "subscribed". `rejected` is permanent, so the
    job terminates instead of burning its retry budget. `deferred` is a throttle: the address is
    fine, try later. Collapsing any of these into another is what turns a failed sync into a
    fake success or a wedged provider into a retry storm.
    """
    result = await _subscribe(spec, _StubTransport(status=status))
    assert result.outcome == expected, (
        f"{spec.name}: HTTP {status} mapped to {result.outcome!r}, expected {expected!r}"
    )


@pytest.mark.parametrize("status", [500, 502, 503])
async def test_server_faults_retry_rather_than_fail(
    spec: specs.ProviderSpec, status: int
) -> None:
    """An ESP outage must degrade to "the mirror lags", never "a consented signup was lost"
    (ADR-0056 §4). A 5xx is therefore the retry signal, not a terminal rejection."""
    with pytest.raises(ProviderTransientError):
        await _subscribe(spec, _StubTransport(status=status))


async def test_transport_failure_retries(spec: specs.ProviderSpec) -> None:
    """A request that never got an answer may or may not have landed, so it retries — which is
    safe precisely because the subscribe path is idempotent at every provider we ship."""
    with pytest.raises(ProviderTransientError):
        await _subscribe(spec, _StubTransport(raise_transport_error=True))


# ── audit safety: detail is a code, never a message (Orly's F2b/F2c gate) ──────


def test_public_detail_codes_are_declared_and_shaped_like_codes(
    spec: specs.ProviderSpec,
) -> None:
    """`SubscribeResult.detail` is persisted to the audit trail, so it must never carry a
    response body — which can echo the submitted address or provider-internal detail
    (ADR-0056 §7/§9). Declared as a closed set, and each entry is checked to LOOK like a code:
    short, lowercase, no whitespace, no '@', no URL. A raw body fails every one of those."""
    provider = _build(spec, _StubTransport())
    codes = provider.public_detail_codes
    assert codes, f"{spec.name}: must declare public_detail_codes"
    for code in codes:
        assert code == code.lower() and " " not in code and len(code) <= 40
        assert "@" not in code and "://" not in code and "\n" not in code


@pytest.mark.parametrize("status", [401, 403, 404, 422, 429])
async def test_detail_never_leaves_the_declared_set(
    spec: specs.ProviderSpec, status: int
) -> None:
    """The behavioural half of the check above: drive every non-2xx path and confirm nothing
    outside the declared set ever comes back. This is what catches the edit that starts passing
    a provider's error text straight through."""
    provider = _build(spec, _StubTransport(status=status))
    result = await provider.subscribe(
        email=_EMAIL, attrs={}, list_ref=_valid_list_ref(provider, spec)
    )
    if result.detail is not None:
        assert result.detail in provider.public_detail_codes, (
            f"{spec.name}: HTTP {status} produced detail {result.detail!r}, which is not a "
            f"declared public code — a response body must never reach the audit trail"
        )


async def test_rejected_list_ref_costs_no_network_call(spec: specs.ProviderSpec) -> None:
    """A wrong-shaped list is a CONFIGURATION error: it terminates locally rather than spending
    the tenant's quota on a request that cannot succeed."""
    transport = _StubTransport()
    provider = _build(spec, transport)
    result = await provider.subscribe(
        email=_EMAIL, attrs={}, list_ref="definitely not a valid list ref"
    )
    assert result.outcome == "rejected"
    assert transport.requests == []


# ── key custody: the header, and nowhere else (ADR-0056 §7) ────────────────────


def _carries_key(request: httpx.Request) -> bool:
    """Did this request authenticate, in EITHER shape an adapter may legitimately use?

    Kit sends the key verbatim in a custom header; Mailchimp uses HTTP Basic, where httpx
    base64-encodes `user:key` into `Authorization`. A check that only looked for the raw string
    would silently pass for a Basic-auth adapter that never authenticated at all — the vacuous
    pass this helper exists to prevent. Encoded is not hidden: base64 is an encoding, not a
    secret, which is exactly why the leak assertions below check for it too.
    """
    for name, value in request.headers.items():
        if _PRIMARY_KEY in value or _SECONDARY_KEY in value:
            return True
        if name.lower() == "authorization" and value.lower().startswith("basic "):
            try:
                decoded = base64.b64decode(value.split(" ", 1)[1]).decode("utf-8", "replace")
            except (ValueError, binascii.Error):  # pragma: no cover — malformed header
                continue
            if _PRIMARY_KEY in decoded or _SECONDARY_KEY in decoded:
                return True
    return False


def _key_appears_in(text: str) -> bool:
    """The key in any form a URL or body could carry it — raw, or base64 as Basic auth would
    encode it. A key smuggled into a query string base64-encoded is still in the access log."""
    if _PRIMARY_KEY in text or _SECONDARY_KEY in text:
        return True
    for key in (_PRIMARY_KEY, _SECONDARY_KEY):
        for candidate in (key, f"tailor:{key}", f"anystring:{key}"):
            if base64.b64encode(candidate.encode()).decode().rstrip("=") in text:
                return True
    return False


async def test_key_travels_only_in_headers(spec: specs.ProviderSpec) -> None:
    """The tripwire, generically. A per-tenant ESP key exfiltrates the tenant's whole audience
    and lets an attacker spam it under their own sender reputation, so it must never reach a
    place that gets logged or stored: not the URL (access logs), not a query string, not a
    body. Headers only — and at least one request must actually carry it, or the assertion
    would pass vacuously against an adapter that never authenticated at all.
    """
    transport = _StubTransport()
    await _subscribe(spec, transport)
    assert transport.requests, f"{spec.name}: made no request to inspect"

    authenticated = 0
    for request in transport.requests:
        assert not _key_appears_in(str(request.url)), f"{spec.name}: key reached the URL"
        body = request.content.decode("utf-8", errors="replace")
        assert not _key_appears_in(body), f"{spec.name}: key reached the request body"
        if _carries_key(request):
            authenticated += 1
    assert authenticated, f"{spec.name}: no request carried the key in a header"


async def test_transport_error_message_leaks_neither_key_nor_address(
    spec: specs.ProviderSpec,
) -> None:
    """The path M1a's review flagged: an httpx exception can embed the request URL, and the
    raised message reaches an audit row. It must carry only our own words — no key, and no
    subscriber address either, since the whole point of the audit trail is that it is safe to
    keep."""
    with pytest.raises(ProviderTransientError) as caught:
        await _subscribe(spec, _StubTransport(raise_transport_error=True))
    message = str(caught.value)
    assert _PRIMARY_KEY not in message and _SECONDARY_KEY not in message
    assert _EMAIL not in message


async def test_two_key_overlap_makes_rotation_a_swap_not_an_outage(
    spec: specs.ProviderSpec, monkeypatch
) -> None:
    """AC-5. During a rotation both keys are live and we cannot know which one the tenant has
    already retired, so a 401 on the primary must fall through to the secondary. Without it, a
    rotation is an outage — and the operator's fix would be to put the old key back."""

    class _RetiredPrimary(_StubTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            blob = " ".join(request.headers.values())
            status = 401 if _PRIMARY_KEY in blob else 200
            return httpx.Response(
                status,
                json={"id": "ref", "subscriber": {"id": "ref", "state": "inactive"}},
                request=request,
            )

    transport = _RetiredPrimary()
    with credentials.resolved({spec.name: [_PRIMARY_KEY, _SECONDARY_KEY]}):
        result = await _subscribe(spec, transport)
    assert result.outcome == "accepted", (
        f"{spec.name}: a retired primary key ended the attempt instead of advancing to the "
        f"secondary — that makes a rotation an outage"
    )


# ── the read path cannot write (EMAIL-F2d) ─────────────────────────────────────


async def test_list_targets_is_read_only_and_names_lists(spec: specs.ProviderSpec) -> None:
    """`list_targets` is the one provider capability reachable from an editor route rather than
    from a mirror job. It reads the tenant's own list names and must never create a subscriber —
    which is what keeps the consent invariant (no consent row → no mirror) untouched by its
    existence. Asserted on the METHOD, not on trust: every request it makes is a GET."""
    transport = _StubTransport(status=200)
    provider = _build(spec, transport)
    await provider.list_targets()
    assert transport.requests, f"{spec.name}: list_targets made no request"
    for request in transport.requests:
        assert request.method == "GET", (
            f"{spec.name}: list_targets issued a {request.method} — the read path must not write"
        )
        assert _PRIMARY_KEY not in str(request.url)


@pytest.mark.parametrize("status", [400, 401, 404, 500])
async def test_list_targets_fails_loudly_rather_than_returning_nothing(
    spec: specs.ProviderSpec, status: int
) -> None:
    """An editor picker that silently shows zero lists when the provider refused would read as
    "you have no lists", which is a lie (PQ-5). So a refusal raises and the route turns it into
    an honest message."""
    provider = _build(spec, _StubTransport(status=status))
    with pytest.raises((ProviderRefusedError, ProviderTransientError)):
        await provider.list_targets()


# ── the registry's guarantees (EMAIL-F2d) ─────────────────────────────────────


def test_every_spec_resolves_and_the_double_is_not_selectable() -> None:
    """The N≥3 claim, checkable: a provider is reachable through the registry by NAME, and the
    in-memory test double — which needs no credentials and would accept anything — can never be
    named as a site's ESP."""
    for spec_ in specs.SPECS:
        assert registry.validate_list_ref(spec_.name, "9741938") in (True, False)
    assert not specs.has_spec("noop")
    with pytest.raises(registry.UnknownProvider):
        registry.validate_list_ref("noop", "9741938")
