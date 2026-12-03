"""The Mailchimp `EmailProvider` adapter — EMAIL-F2c, the SECOND ESP.

Security-critical (per-tenant key material + PII to a subprocessor), so per the
pedagogical-comments standard every control below names what it defends against.

EVERY BEHAVIOUR ENCODED HERE WAS OBSERVED against a live Mailchimp account on 2026-07-31,
not read off the docs:

    GET  /ping                          HTTP Basic (anystring:key) -> 200
    PUT  /lists/{id}/members/{md5}      new address, status_if_new -> 200 (NOT 201), pending
    PUT  /lists/{id}/members/{md5}      repeat                     -> 200, same id, still pending
    PUT  /lists/{id}/members/{md5}      on an UNSUBSCRIBED member, status_if_new
                                                                   -> 200, STILL unsubscribed
    PUT  /lists/{id}/members/{md5}      on an UNSUBSCRIBED member, `status`
                                                                   -> 200, flips to pending (!)
    PUT  /lists/0000000000/members/…    unknown audience           -> 404 "Resource Not Found"
    PUT  /lists/BB8E45C717/members/…    UPPERCASED audience id     -> 200 (ids case-insensitive)
    any                                 bad key                    -> 401 "API Key Invalid"
    PUT  …                              malformed address          -> 400 "Invalid Resource"

Three consequences shape this file:

1. `status_if_new` IS THE WHOLE ANTI-RESURRECTION CONTROL (ADR-0056 §6, AC-6). `status` sets an
   EXISTING member's state; `status_if_new` applies ONLY when the member does not yet exist. The
   two calls differ by one field name, BOTH RETURN 200, and only one respects an unsubscribe —
   there is no error and nothing in the response to tell them apart (observed, both directions).
   This is worse than Kit's `active` default: that skips a confirmation, this REVERSES AN OPT-OUT.
   So `_STATUS_IF_NEW` is a constant written into every body, `status` is never sent, and there is
   deliberately no parameter, kwarg or config by which a caller could change either. The unsafe
   call is unrepresentable, because nothing else would catch it.

2. THE HOST COMES FROM THE KEY. A Mailchimp key ends `-us7`, naming its datacenter, and that
   determines the API host. It is derived here and is NOT configurable: a tenant-settable base URL
   would be a credential-exfiltration sink — it would let a misconfiguration ship the tenant's
   whole-audience key to an arbitrary host.

3. THE MEMBER IS ADDRESSED BY A HASH OF THE EMAIL, not by an id we store. `subscriber_hash` is the
   MD5 of the lower-cased address, which is what makes the upsert idempotent (observed: a repeat
   PUT returns the same member id). MD5 here is an addressing scheme chosen by the provider, not a
   security primitive — it protects nothing and is not relied on to.

`list_ref` reaches us already normalized (trimmed + lower-cased). For Mailchimp it is an AUDIENCE
ID, which is alphanumeric — NOT numeric like Kit's form id — and case-insensitive (observed), which
is what makes the seam's lower-casing safe to rely on. Mailchimp's vocabulary — audience, member,
merge field — never leaves this module (ADR-0056 §1).
"""

from __future__ import annotations

import hashlib

import httpx

from . import credentials
from .provider import (
    EmailProvider,
    ListTarget,
    ProviderRefusedError,
    ProviderTransientError,
    SubscribeResult,
)

# The load-bearing invariant. See §1 — a constant, never a parameter.
_STATUS_IF_NEW = "pending"

# A whole-request budget. Mailchimp's own timeout is 120s; we are not willing to pin a mirror
# worker for that long, so we give up first and let the spine's bounded backoff retry.
_TIMEOUT_SECONDS = 10.0

# Public, non-sensitive audit codes. `SubscribeResult.detail` is written to the audit trail, so it
# carries ONLY these fixed strings — never a Mailchimp response body, whose `detail` field can echo
# the submitted address (ADR-0056 §7/§9, Orly's F2c gate).
_DETAIL_INVALID_LIST_REF = "invalid_list_ref"
_DETAIL_UNKNOWN_LIST_REF = "unknown_list_ref"
_DETAIL_UNAUTHORIZED = "provider_unauthorized"
_DETAIL_REFUSED = "provider_refused"
_DETAIL_RATE_LIMITED = "provider_rate_limited"
_DETAIL_INVALID_KEY_FORMAT = "invalid_key_format"

_PUBLIC_DETAIL_CODES = frozenset(
    {
        _DETAIL_INVALID_LIST_REF,
        _DETAIL_UNKNOWN_LIST_REF,
        _DETAIL_UNAUTHORIZED,
        _DETAIL_REFUSED,
        _DETAIL_RATE_LIMITED,
        _DETAIL_INVALID_KEY_FORMAT,
    }
)

# An audience id as Mailchimp issues them: a short alphanumeric token (e.g. `bb8e45c717`). Bounded
# at both ends so a pasted URL, a path traversal, or an empty value is refused offline rather than
# spent as a request against the tenant's quota.
_LIST_REF_MIN = 6
_LIST_REF_MAX = 32


def _datacenter(key: str) -> str | None:
    """The datacenter suffix of an API key (`…-us7` → `us7`), or None if absent.

    A key with no suffix is a CONFIGURATION error, not a transient one — there is no host to
    send to, and no retry can invent one."""
    _, separator, suffix = key.rpartition("-")
    if not separator or not suffix.isalnum():
        return None
    return suffix


def _subscriber_hash(email: str) -> str:
    """Mailchimp addresses a member by the MD5 of the LOWER-CASED address (§3). Not a security
    primitive — a provider-chosen addressing scheme, and the reason the upsert is idempotent."""
    return hashlib.md5(email.strip().lower().encode()).hexdigest()  # noqa: S324 — see docstring


class MailchimpProvider(EmailProvider):
    """Outbound-only Mailchimp adapter. Holds no state between calls; the per-tenant key is read
    from the environment at call time by `credentials.active_keys` and never cached on the
    instance (an instance could otherwise be logged or pickled with a live secret on it)."""

    name = "mailchimp"
    public_detail_codes = _PUBLIC_DETAIL_CODES

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        # Tests inject an `httpx.MockTransport`; production passes None and gets the real network.
        # NOTE there is deliberately no `base_url` parameter — see §2. The host is a function of
        # the key and nothing else.
        self._transport = transport

    def validate_list_ref(self, list_ref: str) -> bool:
        """A Mailchimp audience id is a short alphanumeric token. Both cases are accepted because
        the ids are case-insensitive (observed) — the seam lower-cases, and Mailchimp does not
        care either way."""
        return _LIST_REF_MIN <= len(list_ref) <= _LIST_REF_MAX and list_ref.isalnum()

    async def subscribe(
        self, *, email: str, attrs: dict[str, str], list_ref: str
    ) -> SubscribeResult:
        """Upsert ONE address into `list_ref`'s audience as an unconfirmed subscriber (AC-6).

        Never raises for a provider "no" — that is a `rejected` result. Raises
        `ProviderTransientError` only when the request got no usable answer, which is the signal
        the spine uses to retry under bounded backoff.
        """
        # A wrong-shaped audience id terminates locally: retrying cannot fix a configuration
        # error, and it stays distinguishable from a genuine "no such audience" 404.
        if not self.validate_list_ref(list_ref):
            return SubscribeResult(outcome="rejected", detail=_DETAIL_INVALID_LIST_REF)

        # Raises EmailCredsNotConfigured when the tenant has no key — the spine records that
        # honestly rather than pretending to sync (ADR-0056 §9).
        keys = credentials.active_keys(self.name)
        path = f"/lists/{list_ref}/members/{_subscriber_hash(email)}"
        body = self._upsert_body(email, attrs)

        # Two-key overlap (AC-5): during a rotation both keys are live and we cannot know which
        # the tenant has already retired, so a 401 is not fatal until every key has been tried —
        # that is what makes a rotation a swap rather than an outage. Only an AUTH failure
        # advances the key; every other outcome returns immediately.
        for index, key in enumerate(keys):
            is_last_key = index == len(keys) - 1
            client = self._client_for(key)
            if client is None:
                # No datacenter in this key. Try the next one before giving up — a malformed
                # primary during a rotation should not take the tenant's signups down.
                if is_last_key:
                    return SubscribeResult(
                        outcome="rejected", detail=_DETAIL_INVALID_KEY_FORMAT
                    )
                continue

            async with client:
                response = await self._request(client, "PUT", path, body)

            if response.status_code in (401, 403):
                if is_last_key:
                    return SubscribeResult(outcome="rejected", detail=_DETAIL_UNAUTHORIZED)
                continue
            if response.status_code == 404:
                # The audience does not exist on this account. Permanent: retrying an unknown
                # audience cannot succeed, and a silent retry loop against a mistyped id is the
                # quota-drain shape ADR-0056 §8 warns about.
                return SubscribeResult(outcome="rejected", detail=_DETAIL_UNKNOWN_LIST_REF)

            terminal = self._classify(response)
            if terminal is not None:
                return terminal

            # Observed: 200 on both the first add and a repeat, same member id either way, and
            # the member stays `pending` — so a re-delivered mirror job is naturally idempotent
            # on Mailchimp's side as well as ours.
            return SubscribeResult(outcome="accepted", provider_ref=self._member_id(response))

        # Unreachable while `active_keys` guarantees a non-empty list, but an empty loop must not
        # fall through to an implicit None.
        return SubscribeResult(outcome="rejected", detail=_DETAIL_UNAUTHORIZED)

    async def list_targets(self) -> list[ListTarget]:
        """The account's audiences, by id and name — so a human never types an opaque id.

        READ-ONLY (a GET), and it is why the key stays server-side (ADR-0056 §7): the browser
        needs names to render a picker, and handing it a whole-audience key would be the leak
        this route exists to prevent.
        """
        keys = credentials.active_keys(self.name)
        for index, key in enumerate(keys):
            is_last_key = index == len(keys) - 1
            client = self._client_for(key)
            if client is None:
                if is_last_key:
                    raise ProviderRefusedError("mailchimp: the configured key names no datacenter")
                continue

            async with client:
                try:
                    response = await client.get("/lists", params={"count": 100})
                except httpx.HTTPError as exc:
                    # Our own words only: a transport exception can embed the request URL, and
                    # this message reaches an editor's browser.
                    raise ProviderTransientError(
                        "mailchimp: no answer from the provider for GET /lists"
                    ) from exc

            if response.status_code in (401, 403) and not is_last_key:
                continue
            if response.status_code >= 300:
                raise ProviderRefusedError("mailchimp: the provider rejected the audiences request")
            return self._parse_audiences(response)

        return []

    def _client_for(self, key: str) -> httpx.AsyncClient | None:
        """A client bound to the datacenter THIS key names (§2), or None when the key names none.

        HTTP Basic with an arbitrary username is Mailchimp's documented scheme and was confirmed
        against the live account. httpx encodes it into the `Authorization` header — the key
        travels in a request header on a backend-to-backend call and nowhere else: never a query
        string (which lands in access logs), never a body, never a response (ADR-0056 §7).
        """
        datacenter = _datacenter(key)
        if datacenter is None:
            return None
        return httpx.AsyncClient(
            base_url=f"https://{datacenter}.api.mailchimp.com/3.0",
            auth=("tailor", key),
            timeout=_TIMEOUT_SECONDS,
            transport=self._transport,
        )

    def _upsert_body(self, email: str, attrs: dict[str, str]) -> dict[str, object]:
        """The upsert payload. `status_if_new` is pinned and `status` is NEVER present — see §1."""
        body: dict[str, object] = {"email_address": email, "status_if_new": _STATUS_IF_NEW}
        # `attrs` is a small flat map of non-sensitive merge fields. Only `first_name` maps to a
        # standard Mailchimp merge tag; anything else would have to already exist on the audience,
        # so unknown keys are dropped rather than 400-ing a consented signup over a merge field.
        first_name = attrs.get("first_name")
        if first_name:
            body["merge_fields"] = {"FNAME": first_name}
        return body

    async def _request(
        self, client: httpx.AsyncClient, method: str, path: str, body: dict[str, object]
    ) -> httpx.Response:
        """One HTTP call, with transport failures converted to the retry signal.

        `httpx.HTTPError` covers timeouts, connection resets and DNS failures — the cases where the
        request never got an answer, so the address may or may not have landed. Retrying is safe
        precisely because the upsert is idempotent (observed). The raised message carries only our
        own words: a transport exception can embed the request URL, and we never want key material
        or a subscriber's address in an audit row.
        """
        try:
            return await client.request(method, path, json=body)
        except httpx.HTTPError as exc:
            raise ProviderTransientError(
                f"mailchimp: no answer from the provider for {method} {path}"
            ) from exc

    def _classify(self, response: httpx.Response) -> SubscribeResult | None:
        """Map a non-auth, non-404 response to a terminal result, or None to continue.

        Returns None for 2xx (the caller proceeds). Everything else terminates the attempt.
        """
        status = response.status_code
        if 200 <= status < 300:
            return None
        if status == 429:
            # Mailchimp is throttling us — its cap is 10 SIMULTANEOUS connections, not a quota, so
            # the address is fine and the spine's existing backoff is the whole answer. No new
            # throttling machinery.
            return SubscribeResult(outcome="deferred", detail=_DETAIL_RATE_LIMITED)
        if status >= 500:
            # A server-side fault gets the retry path, not a permanent failure — a Mailchimp
            # outage must degrade to "mirror lags," never "consented signup lost."
            raise ProviderTransientError(f"mailchimp: provider returned {status}")
        # 4xx that is not auth, not 404, not 429 — a malformed or refused request (400 "Invalid
        # Resource" on a bad address; a compliance-state refusal). Retrying cannot help. NOTE the
        # body is deliberately NOT read into `detail`: Mailchimp's `detail` field can echo the
        # submitted address, and `detail` is persisted to the audit trail.
        return SubscribeResult(outcome="rejected", detail=_DETAIL_REFUSED)

    def _member_id(self, response: httpx.Response) -> str | None:
        """Mailchimp's own reference for the member, for the audit trail. Parsed defensively: a
        provider that changes its envelope must not turn a successful push into a crash."""
        try:
            payload = response.json()
        except ValueError:
            return None
        if not isinstance(payload, dict):
            return None
        identifier = payload.get("id")
        return str(identifier) if identifier is not None else None

    def _parse_audiences(self, response: httpx.Response) -> list[ListTarget]:
        """Mailchimp's `{"lists": [{"id": …, "name": …}]}` envelope → the seam's value objects.
        A malformed row is skipped rather than raised: it must not deny the editor the rows that
        ARE well-formed."""
        try:
            payload = response.json()
        except ValueError:
            return []
        audiences = payload.get("lists", []) if isinstance(payload, dict) else []
        if not isinstance(audiences, list):
            return []
        return [
            ListTarget(id=str(a["id"]), name=str(a.get("name") or a["id"]))
            for a in audiences
            if isinstance(a, dict) and a.get("id") is not None
        ]
