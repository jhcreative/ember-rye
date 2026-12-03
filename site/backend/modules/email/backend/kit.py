"""The Kit (formerly ConvertKit) `EmailProvider` adapter — ECOM-FRESH-M1a / EMAIL-00 F2b.

Kit is the FIRST ESP (John, 2026-07-29). Security-critical (it handles per-tenant key
material and ships PII to a subprocessor), so per the pedagogical-comments standard every
control below names what it defends against.

EVERY BEHAVIOUR ENCODED HERE WAS OBSERVED against a live Kit account on 2026-07-29, not
read off the docs — the v4 reference does not answer most of it:

    POST /v4/subscribers        new address           -> 201, body.subscriber.state honored
    POST /v4/subscribers        address already known -> 200, SAME subscriber id, state kept
    POST /v4/forms/{id}/subscribers  first add        -> 201, state stays "inactive"
    POST /v4/forms/{id}/subscribers  repeat add       -> 200, same id, state stays "inactive"
    POST /v4/forms/1/subscribers     unknown form     -> 404 {"errors":["Not Found"]}
    any endpoint                     bad key          -> 401

Two consequences shape this file:

1. THE PENDING HANDOFF IS EXPRESSIBLE, BUT ONLY IF WE ASK FOR IT (ADR-0056 §6, AC-6).
   `POST /v4/subscribers` DEFAULTS TO `state: "active"` — a confirmed subscriber. Sending
   the address without `state` would force-add it as already-subscribed, bypassing Kit's
   confirmation, converting bot/typo poison into real subscribers, and voiding the
   double-opt-in posture. So `_PENDING_STATE` is a CONSTANT written into every create
   body; there is deliberately no parameter, no kwarg, and no config by which a caller can
   change it. Adding one would make the unsafe call representable again.
   Observed: the subsequent form-add does NOT flip the subscriber to active — it stays
   `inactive`, which is what makes this two-step sequence a legitimate pending handoff.

2. THE FORM-ADD CANNOT CREATE. `POST /v4/forms/{id}/subscribers` 404s for an address Kit
   has never seen (observed), so create-then-add is the required order, not a preference.

`list_ref` reaches us already normalized (trimmed + lower-cased by `normalize_list_ref`).
For Kit it is a NUMERIC FORM ID. Kit's vocabulary — form / sequence / tag — never leaves
this module (ADR-0056 §1): the seam's callers know only an opaque token.
"""

from __future__ import annotations

import httpx

from . import credentials
from .provider import (
    EmailProvider,
    ListTarget,
    ProviderRefusedError,
    ProviderTransientError,
    SubscribeResult,
)

# Kit v4. Overridable ONLY so tests can point at a stub transport — never a per-tenant
# setting (a tenant-controlled base URL would be a credential-exfiltration sink: it would
# let a misconfiguration ship the tenant's API key to an arbitrary host).
_DEFAULT_BASE_URL = "https://api.kit.com/v4"

# The load-bearing invariant. See §1 in the module docstring — a constant, never a param.
_PENDING_STATE = "inactive"

# Kit authenticates with a single v4 API key in this header (NOT the deprecated v3
# api_key/api_secret pair). The key travels in a request header on a backend-to-backend
# call and nowhere else — never a query string (which lands in access logs), never a
# response, never the client (ADR-0056 §7).
_AUTH_HEADER = "X-Kit-Api-Key"

# A whole-request budget. Without it a wedged ESP would pin a mirror worker indefinitely;
# with it the job fails as transient and retries under the spine's bounded backoff.
_TIMEOUT_SECONDS = 10.0

# Public, non-sensitive audit codes. `SubscribeResult.detail` is written to the audit trail,
# so it carries ONLY these fixed strings — never a Kit response body, which could echo the
# submitted address or provider-internal detail (ADR-0056 §7/§9, Orly's F2b gate).
_DETAIL_INVALID_LIST_REF = "invalid_list_ref"
_DETAIL_UNKNOWN_LIST_REF = "unknown_list_ref"
_DETAIL_UNAUTHORIZED = "provider_unauthorized"
_DETAIL_REFUSED = "provider_refused"
_DETAIL_RATE_LIMITED = "provider_rate_limited"

# The closed set, declared for the conformance suite (see `EmailProvider.public_detail_codes`).
# Adding a `detail` value without adding it here fails the suite — which is the point: the
# check exists to catch the edit that quietly starts persisting a response body.
_PUBLIC_DETAIL_CODES = frozenset(
    {
        _DETAIL_INVALID_LIST_REF,
        _DETAIL_UNKNOWN_LIST_REF,
        _DETAIL_UNAUTHORIZED,
        _DETAIL_REFUSED,
        _DETAIL_RATE_LIMITED,
    }
)



def _leading_token(full_name: str) -> str:
    """The first whitespace-separated token of a full name, or "" when there is none.

    Deliberately naive and deliberately NOT exported: it is Kit's guess at a first name, made
    where Kit's vocabulary lives. Nothing else in the codebase should reuse it, because a
    different provider may want the whole name, the last name, or nothing at all.
    """
    return full_name.strip().split(" ", 1)[0] if full_name and full_name.strip() else ""


class KitProvider(EmailProvider):
    """Outbound-only Kit adapter. Holds no state between calls; the per-tenant key is read
    from the environment at call time by `credentials.active_keys` and never cached on the
    instance (an instance could otherwise be logged or pickled with a live secret on it)."""

    name = "kit"
    public_detail_codes = _PUBLIC_DETAIL_CODES

    def __init__(
        self,
        *,
        base_url: str = _DEFAULT_BASE_URL,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        # Tests inject an `httpx.MockTransport`; production passes None and gets the real
        # network. Keeping this at construction (not per-call) means no test hook exists on
        # the hot path.
        self._transport = transport

    async def subscribe(
        self, *, email: str, attrs: dict[str, str], list_ref: str
    ) -> SubscribeResult:
        """Hand ONE address to Kit as an unconfirmed subscriber on `list_ref`'s form.

        Never raises for a provider "no" — that is a `rejected` result. Raises
        `ProviderTransientError` only when the request got no usable answer, which is the
        signal the spine uses to retry under bounded backoff.
        """
        # A wrong-shaped list_ref is a CONFIGURATION error, not a transient one: retrying
        # cannot fix it, so it terminates the job instead of burning the retry budget.
        # Caught here rather than at the API, where it would present as an indistinguishable
        # 404 (see `_DETAIL_UNKNOWN_LIST_REF`).
        if not self.validate_list_ref(list_ref):
            return SubscribeResult(outcome="rejected", detail=_DETAIL_INVALID_LIST_REF)

        # Raises EmailCredsNotConfigured when the tenant has no key — the spine records
        # that honestly rather than pretending to sync (ADR-0056 §9).
        keys = credentials.active_keys(self.name)

        async with httpx.AsyncClient(
            base_url=self._base_url,
            timeout=_TIMEOUT_SECONDS,
            transport=self._transport,
        ) as client:
            # Two-key overlap (AC-5): during a rotation both keys are live, and we cannot
            # know which one the tenant has already retired. A 401 on the primary is
            # therefore not fatal until every key has been tried — that is what makes a
            # rotation a swap rather than an outage. Any OTHER outcome returns immediately;
            # we only ever re-try the NEXT KEY for an auth failure.
            for index, key in enumerate(keys):
                is_last_key = index == len(keys) - 1
                headers = {_AUTH_HEADER: key}

                created = await self._request(
                    client, "POST", "/subscribers", headers, self._create_body(email, attrs)
                )
                if created.status_code in (401, 403):
                    if is_last_key:
                        return SubscribeResult(
                            outcome="rejected", detail=_DETAIL_UNAUTHORIZED
                        )
                    continue

                terminal = self._classify(created)
                if terminal is not None:
                    return terminal

                subscriber_ref = self._subscriber_id(created)

                added = await self._request(
                    client,
                    "POST",
                    f"/forms/{list_ref}/subscribers",
                    headers,
                    {"email_address": email},
                )
                if added.status_code in (401, 403):
                    if is_last_key:
                        return SubscribeResult(
                            outcome="rejected", detail=_DETAIL_UNAUTHORIZED
                        )
                    continue
                if added.status_code == 404:
                    # The form id does not exist on this account. Permanent: retrying an
                    # unknown list cannot succeed, and a silent retry loop against a
                    # mistyped form is the quota-drain shape ADR-0056 §8 warns about.
                    return SubscribeResult(
                        outcome="rejected", detail=_DETAIL_UNKNOWN_LIST_REF
                    )

                terminal = self._classify(added)
                if terminal is not None:
                    return terminal

                # Observed: 201 first time, 200 on a repeat — both leave the subscriber
                # `inactive` and return the same id, so a re-delivered mirror job is
                # naturally idempotent on Kit's side as well as ours.
                return SubscribeResult(
                    outcome="accepted",
                    provider_ref=self._subscriber_id(added) or subscriber_ref,
                )

        # Unreachable while `active_keys` guarantees a non-empty list, but an empty loop
        # must not fall through to an implicit None.
        return SubscribeResult(outcome="rejected", detail=_DETAIL_UNAUTHORIZED)

    def validate_list_ref(self, list_ref: str) -> bool:
        """For Kit a `list_ref` is a NUMERIC FORM ID. Offline and free — see the seam's
        docstring for why every adapter must state its own shape."""
        return list_ref.isdigit()

    async def list_targets(self) -> list[ListTarget]:
        """The account's forms, by id and name (EMAIL-F2d).

        Moved here from the module router, where the Kit URL and the Kit auth header sat inline
        outside the seam — the one place Kit vocabulary had escaped `kit.py` (ADR-0056 §1).

        Same two-key overlap as `subscribe` (AC-5): a 401 on the primary advances to the
        secondary, so a rotation is not an outage. Parsed defensively: a provider that changes
        its envelope must degrade to "no forms found", never crash an editor route.
        """
        keys = credentials.active_keys(self.name)

        async with httpx.AsyncClient(
            base_url=self._base_url,
            timeout=_TIMEOUT_SECONDS,
            transport=self._transport,
        ) as client:
            for index, key in enumerate(keys):
                is_last_key = index == len(keys) - 1
                try:
                    response = await client.get("/forms", headers={_AUTH_HEADER: key})
                except httpx.HTTPError as exc:
                    # Our own words only: a transport exception can embed the request URL, and
                    # this message reaches an editor's browser.
                    raise ProviderTransientError(
                        "kit: no answer from the provider for GET /forms"
                    ) from exc

                if response.status_code in (401, 403) and not is_last_key:
                    continue
                if response.status_code >= 300:
                    raise ProviderRefusedError("kit: the provider rejected the forms request")
                return self._parse_forms(response)

        return []

    def _parse_forms(self, response: httpx.Response) -> list[ListTarget]:
        """Kit's `{"forms": [{"id": …, "name": …}]}` envelope → the seam's value objects.
        Anything unexpected is skipped rather than raised: a malformed row must not deny the
        editor the rows that ARE well-formed."""
        try:
            payload = response.json()
        except ValueError:
            return []
        forms = payload.get("forms", []) if isinstance(payload, dict) else []
        if not isinstance(forms, list):
            return []
        return [
            ListTarget(id=str(form["id"]), name=str(form.get("name") or form["id"]))
            for form in forms
            if isinstance(form, dict) and form.get("id") is not None
        ]

    def _create_body(self, email: str, attrs: dict[str, str]) -> dict[str, object]:
        """The create payload. `state` is pinned to `_PENDING_STATE` — see §1."""
        body: dict[str, object] = {"email_address": email, "state": _PENDING_STATE}
        # `attrs` is a small flat map of non-sensitive merge fields. Only `first_name` maps
        # to a first-class Kit column; everything else goes to custom fields, which must
        # already exist on the account, so unknown keys are dropped rather than 422-ing a
        # consented signup over a merge field.
        #
        # THE SPLIT LIVES HERE, NOT AT THE PRODUCER (BACKLOG-0130). Checkout hands over `name`
        # — one free-text field, as the buyer wrote it — because that is all it has. Kit is the
        # provider that wants a FIRST name, so Kit's adapter is where a full name becomes one,
        # exactly as `list_ref` becomes a form id here and nowhere else (§1). An adapter that
        # wanted the whole name would use `name` untouched and never know this happened.
        #
        # The derivation is the first whitespace-separated token, and it is a GUESS. It is
        # right for "Heather Reilly Hiemstra" and wrong for "van der Berg"; no rule available
        # to this layer gets both. An explicit `first_name` therefore always wins — a caller
        # that KNOWS beats a heuristic that infers.
        first_name = attrs.get("first_name") or _leading_token(attrs.get("name", ""))
        if first_name:
            body["first_name"] = first_name
        return body

    async def _request(
        self,
        client: httpx.AsyncClient,
        method: str,
        path: str,
        headers: dict[str, str],
        json_body: dict[str, object],
    ) -> httpx.Response:
        """One HTTP call, with transport failures converted to the retry signal.

        `httpx.HTTPError` covers timeouts, connection resets and DNS failures — the cases
        where the request never got an answer, so the address may or may not have landed.
        Retrying is safe precisely because both Kit endpoints are idempotent (observed).
        The raised message carries only our own words: a transport exception can embed the
        request URL, and we never want key material or a target address in an audit row.
        """
        try:
            return await client.request(method, path, headers=headers, json=json_body)
        except httpx.HTTPError as exc:
            raise ProviderTransientError(
                f"kit: no answer from the provider for {method} {path}"
            ) from exc

    def _classify(self, response: httpx.Response) -> SubscribeResult | None:
        """Map a non-auth, non-404 response to a terminal result, or None to continue.

        Returns None for 2xx (the caller proceeds). Everything else terminates the attempt.
        """
        status = response.status_code
        if 200 <= status < 300:
            return None
        if status == 429:
            # Kit is throttling us. The address is fine; the spine backs off and retries.
            return SubscribeResult(outcome="deferred", detail=_DETAIL_RATE_LIMITED)
        if status >= 500:
            # A server-side fault gets the retry path, not a permanent failure — a Kit
            # outage must degrade to "mirror lags," never "consented signup lost."
            raise ProviderTransientError(f"kit: provider returned {status}")
        # 4xx that is not auth, not 404, not 429 — a malformed or refused request (422 on a
        # blocked or invalid address). Retrying cannot help.
        return SubscribeResult(outcome="rejected", detail=_DETAIL_REFUSED)

    def _subscriber_id(self, response: httpx.Response) -> str | None:
        """Kit's own reference for the subscriber, for the audit trail. Parsed defensively:
        a provider that changes its envelope must not turn a successful push into a crash."""
        try:
            payload = response.json()
        except ValueError:
            return None
        if not isinstance(payload, dict):
            return None
        subscriber = payload.get("subscriber")
        if not isinstance(subscriber, dict):
            return None
        identifier = subscriber.get("id")
        return str(identifier) if identifier is not None else None
