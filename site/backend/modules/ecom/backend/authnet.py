"""Authorize.net integration — token issuance, confirmation, webhook verification (M4).

One of the payment-critical files; per the pedagogical-comments standard every control
names what it defends against.

Design of record: ADR-0045 (E7's), re-adopted at ECOM-FRESH-M4 with one change —
the token binds to a `mod_ecom_transaction` row rather than to E7's discarded
order model.

THE THREE CALLS THIS MODULE MAKES (all server-side, all with the tenant's credentials —
the client/browser NEVER holds a credential or an amount):

  1. `get_hosted_payment_token` — Accept Hosted form token with the SERVER-SET amount
     bound in (§6: the buyer's browser cannot alter what will be charged; it only ever
     carries the opaque token). The hosted page collects card AND the guest's
     billing/shipping/email — so our surface never asks for PII the processor will
     collect anyway, and the PAN never exists on our infrastructure (§1, SAQ-A).
  2. `get_transaction_details` — the §2b server-initiated confirmation: transaction
     status + amount straight from Authorize.net, never from the browser.
  3. `get_unsettled_transactions` — the bounded reconciliation read (§ open-q 4) for
     orders stuck pending when a webhook was missed.

WEBHOOK VERIFICATION (`verify_webhook_signature`) — the load-bearing control (§2a,
T-S6): every inbound webhook is HMAC-SHA512 over the RAW request body with the tenant's
signature key, delivered as `X-ANET-Signature: sha512=<hex>`. We verify with
`hmac.compare_digest` (constant-time — a naive `==` leaks matching-prefix timing an
attacker can exploit to forge a signature byte by byte) BEFORE parsing a single byte of
the body. Unsigned or failed → the caller rejects 4xx fail-closed. Without this, anyone
who can reach the public webhook URL POSTs "payment approved" and gets free goods.

CREDENTIALS: read from the environment at call time (AUTHNET_API_LOGIN_ID,
AUTHNET_TRANSACTION_KEY, AUTHNET_SIGNATURE_KEY, AUTHNET_ENV=sandbox|production) — the
tenant `.env` tier (§4, same custody as JWT_SECRET). `configured()` is the honest gate:
unset credentials make checkout 503 "payments not configured", never a silent no-op.
NO CREDENTIAL EVER APPEARS in an exception message, a log line, or a response body
(T-I11): `AuthnetError` carries only our own words and Authorize.net's public result
codes — a test asserts the keys never surface.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import uuid
from typing import Any

import httpx

from .payments import ChargeOutcome, ClientConfig

_ENDPOINTS = {
    "sandbox": "https://apitest.authorize.net/xml/v1/request.api",
    "production": "https://api.authorize.net/xml/v1/request.api",
}
_GATEWAY_FORMS = {
    "sandbox": "https://test.authorize.net/payment/payment",
    "production": "https://accept.authorize.net/payment/payment",
}
_TIMEOUT_SECONDS = 30.0


class AuthnetError(RuntimeError):
    """An Authorize.net call failed. The message NEVER contains a credential."""


class AuthnetNotConfigured(AuthnetError):
    """The tenant has no Authorize.net credentials — payments honestly unavailable."""


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def configured() -> bool:
    """True when the tenant carries a full credential set. The checkout endpoint 503s
    honestly when this is False — a store without payment keys sells nothing quietly."""
    return bool(
        _env("AUTHNET_API_LOGIN_ID")
        and _env("AUTHNET_TRANSACTION_KEY")
        and _env("AUTHNET_SIGNATURE_KEY")
    )


def payment_env() -> str | None:
    """The gateway mode this instance will charge against — `"sandbox"` or `"production"` —
    or `None` when `AUTHNET_ENV` is unset or not one of those two words.

    Surfaced on `/api/health` (BACKLOG-0167) so a harness, a tunnel script, or an operator
    can refuse to act against a live gateway BEFORE placing an order, instead of reading the
    instance's `.env` off disk (which a remote operator cannot). One read, the same `_env`
    the charge path uses — never a second parse of the environment.

    Deliberately NOT the effective default. `_api_url` treats an unset variable as sandbox;
    this reports it as absent, because every consumer of the field is a refuse-unless-sandbox
    check and absence makes them refuse. That forces the operator to state the mode
    explicitly on any instance that anything automated will touch — fail-safe over faithful
    (BACKLOG-0087's rule for `commit_sha`: never a value that reads like an answer).
    """
    env = _env("AUTHNET_ENV")
    return env if env in _ENDPOINTS else None


def _api_url() -> str:
    env = _env("AUTHNET_ENV") or "sandbox"
    if env not in _ENDPOINTS:
        raise AuthnetError(f"AUTHNET_ENV must be sandbox or production, got {env!r}")
    return _ENDPOINTS[env]


def gateway_form_url() -> str:
    """The Accept Hosted form POST target the buyer's browser is handed to."""
    env = _env("AUTHNET_ENV") or "sandbox"
    return _GATEWAY_FORMS.get(env, _GATEWAY_FORMS["sandbox"])


def _merchant_auth() -> dict[str, str]:
    if not configured():
        raise AuthnetNotConfigured("Authorize.net credentials are not configured")
    return {
        "name": _env("AUTHNET_API_LOGIN_ID"),
        "transactionKey": _env("AUTHNET_TRANSACTION_KEY"),
    }


async def _call(payload: dict[str, Any]) -> dict[str, Any]:
    """One JSON call to the Authorize.net API. Raises AuthnetError on transport or an
    Error resultCode — with OUR words and their public codes only, never a credential."""
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT_SECONDS) as client:
            resp = await client.post(_api_url(), json=payload)
    except httpx.HTTPError as exc:
        # exc's repr may carry the URL (public) but never the body we sent — still,
        # collapse to the class name so nothing request-shaped rides the message.
        raise AuthnetError(f"Authorize.net transport failure: {type(exc).__name__}") from None
    if resp.status_code >= 300:
        raise AuthnetError(f"Authorize.net HTTP {resp.status_code}")
    # Authorize.net serves JSON with a UTF-8 BOM; utf-8-sig strips it.
    body: dict[str, Any] = json.loads(resp.content.decode("utf-8-sig"))
    messages = body.get("messages", {})
    if messages.get("resultCode") != "Ok":
        codes = ",".join(m.get("code", "?") for m in messages.get("message", []))
        raise AuthnetError(f"Authorize.net rejected the request ({codes or 'no code'})")
    return body


#: Characters that survive into Authorize.net's hosted page unescaped.
#:
#: MEASURED, not assumed (2026-08-02, live sandbox through a public tunnel). A site named
#: "Ember & Rye" produced a hosted page that rendered NO CARD FIELDS AT ALL — their own
#: console showed `SyntaxError: Invalid or unexpected token` followed by
#: `ReferenceError: g_errorPanelMessage is not defined`. They interpolate `merchantName`
#: into an inline script without escaping it, so an `&` terminates the token and takes down
#: the script that draws the form — and then their error panel is itself broken, so the
#: buyer sees a blank box rather than any message.
#:
#: WHAT THIS DEFENDS AGAINST: a shop whose NAME silently disables its own checkout. The
#: failure is invisible from our side — the token request returns 200, our iframe loads,
#: and only a real browser shows an empty form. It is also not exotic: an ampersand in a
#: business name is ordinary ("Ember & Rye", "Smith & Sons").
#:
#: A DENYLIST, not an allowlist, and the distinction matters: an allowlist of ASCII letters
#: turns "Café Ñoño" into "Caf oo", which is a worse outcome than the bug for every shop
#: with an accented name. Only the characters that can terminate a string literal or an
#: inline `<script>` are removed; every letter, in every alphabet, is kept.
#:
#: ONLY `&` IS MEASURED. The rest — quotes, angle brackets, backslash, backtick — are
#: removed as precaution against the same class of interpolation bug, not because each was
#: observed to break. Said plainly so nobody later reads this list as five confirmed
#: findings.
_MERCHANT_NAME_UNSAFE = re.compile(r"""[<>"'`\\]|[\x00-\x1f]""")


def _safe_merchant_name(name: str) -> str:
    """Reduce a site name to what Authorize.net's hosted page can carry without breaking.

    Degrading the NAME is strictly better than losing the FORM: `merchantName` is decoration
    on the processor's own chrome and carries nothing the buyer depends on, whereas the card
    fields are the entire point of the page.
    """
    spelled = name.replace("&", " and ")
    return " ".join(_MERCHANT_NAME_UNSAFE.sub("", spelled).split())[:64]


async def get_hosted_payment_token(
    *,
    transaction_id: uuid.UUID,
    amount_cents: int,
    currency: str,
    return_url: str,
    cancel_url: str,
    communicator_url: str | None = None,
    accent_color: str = "#1E2A38",
    button_text: str = "Pay",
    merchant_name: str = "",
) -> str:
    """Obtain the Accept Hosted form token with the SERVER-SET amount bound in (§1/§6).

    `invoiceNumber` carries OUR transaction id (truncated to Authorize.net's 20-char
    field — the hex uuid prefix; unique enough to correlate, and `refId` carries the full
    id). That is how the webhook and the confirmation path find their way back to the row.

    WHAT THE HOSTED PAGE COLLECTS, AND WHY IT IS LESS THAN E7 ASKED FOR. E7 had the
    processor gather email and shipping because its own checkout collected neither. M3b's
    does: the buyer gave us an email and, for a physical cart, a structured address, and
    asking twice would read as a form that forgot. So only BILLING is required here — it
    is what AVS scores against, and it is card-adjacent data we deliberately never hold.
    """
    amount = f"{amount_cents // 100}.{amount_cents % 100:02d}"  # integer-cents split, no float
    payload = {
        "getHostedPaymentPageRequest": {
            "merchantAuthentication": _merchant_auth(),
            "refId": transaction_id.hex,
            "transactionRequest": {
                "transactionType": "authCaptureTransaction",
                "amount": amount,
                "currencyCode": currency,
                "order": {"invoiceNumber": transaction_id.hex[:20]},
            },
            "hostedPaymentSettings": {
                "setting": [
                    {
                        "settingName": "hostedPaymentReturnOptions",
                        "settingValue": json.dumps(
                            {
                                "showReceipt": True,
                                "url": return_url,
                                "urlText": "Back to the store",
                                "cancelUrl": cancel_url,
                                "cancelUrlText": "Cancel",
                            }
                        ),
                    },
                    {
                        "settingName": "hostedPaymentBillingAddressOptions",
                        "settingValue": json.dumps({"show": True, "required": True}),
                    },
                    # Shipping and email are NOT collected here: M3b already holds both,
                    # and a second ask is how a checkout starts feeling like paperwork.
                    {
                        "settingName": "hostedPaymentShippingAddressOptions",
                        "settingValue": json.dumps({"show": False, "required": False}),
                    },
                    {
                        "settingName": "hostedPaymentCustomerOptions",
                        "settingValue": json.dumps({"showEmail": False, "requiredEmail": False}),
                    },
                    {
                        "settingName": "hostedPaymentPaymentOptions",
                        "settingValue": json.dumps({"cardCodeRequired": True}),
                    },
                    # ── Presentation (M4, probed against the sandbox 2026-08-01) ──────
                    #
                    # THIS IS THE WHOLE PALETTE. `bgColor` is one colour and there is no
                    # second: a stylesheet URL and a font family are both REFUSED, and the
                    # settings object is strict enough that one unknown key invalidates it
                    # entirely. So the brand lives in the panel AROUND the frame, and what
                    # goes in here is the accent that stops the form looking borrowed.
                    {
                        "settingName": "hostedPaymentStyleOptions",
                        "settingValue": json.dumps({"bgColor": accent_color}),
                    },
                    # The amount, on the button the buyer actually presses. A "Pay" button
                    # with the number somewhere above it is where second-guessing starts.
                    {
                        "settingName": "hostedPaymentButtonOptions",
                        "settingValue": json.dumps({"text": button_text}),
                    },
                    # THEIR order summary is hidden because OURS is better: the review step
                    # already shows the lines in the house style, and two summaries that
                    # format money differently is worse than one. `merchantName` still
                    # names the shop on the processor's own chrome.
                    {
                        "settingName": "hostedPaymentOrderOptions",
                        "settingValue": json.dumps(
                            {"show": False, "merchantName": _safe_merchant_name(merchant_name)}
                        ),
                    },
                    # Embedded mode (ADR-0045 §1's iframe/lightbox variant — John,
                    # 2026-07-23: the buyer stays ON OUR PAGE; the payment form
                    # renders in an overlay iframe still served from Authorize.net's
                    # origin, so SAQ-A is unchanged). The communicator is our
                    # same-origin relay page for resize/cancel/complete UI events —
                    # display signals only, never fulfillment authority (AC-E7.11).
                    *(
                        [
                            {
                                "settingName": "hostedPaymentIFrameCommunicatorUrl",
                                "settingValue": json.dumps({"url": communicator_url}),
                            }
                        ]
                        if communicator_url
                        else []
                    ),
                ]
            },
        }
    }
    body = await _call(payload)
    token = body.get("token", "")
    if not token:
        raise AuthnetError("Authorize.net returned no hosted-payment token")
    return str(token)


async def get_transaction_details(transaction_id: str) -> dict[str, Any]:
    """§2b — confirm a transaction server-side. Returns the raw `transaction` object
    (status, settleAmount/authAmount, order.invoiceNumber, billTo/shipTo/customer)."""
    body = await _call(
        {
            "getTransactionDetailsRequest": {
                "merchantAuthentication": _merchant_auth(),
                "transId": transaction_id,
            }
        }
    )
    txn = body.get("transaction")
    if not isinstance(txn, dict):
        raise AuthnetError("Authorize.net returned no transaction detail")
    return txn


async def get_unsettled_transactions() -> list[dict[str, Any]]:
    """The bounded reconciliation read: recent unsettled transactions (first page,
    newest first). Used only for orders stuck pending past the window (AC-E7.14)."""
    body = await _call(
        {
            "getUnsettledTransactionListRequest": {
                "merchantAuthentication": _merchant_auth(),
                "sorting": {"orderBy": "submitTimeUTC", "orderDescending": True},
                "paging": {"limit": "100", "offset": "1"},
            }
        }
    )
    txns = body.get("transactions", [])
    return txns if isinstance(txns, list) else []


def verify_webhook_signature(raw_body: bytes, signature_header: str | None) -> bool:
    """HMAC-SHA512 verification of an inbound webhook — BEFORE any parsing (§2a, T-S6).

    Header format: `sha512=<hex>` (case-insensitive hex). Constant-time compare
    (`hmac.compare_digest`) — see the module docstring for the timing-oracle threat a
    naive `==` opens. Returns False for a missing/malformed header, an unconfigured
    signature key (fail CLOSED — no key means no webhook can ever be valid), or a
    mismatch. The caller turns False into a 4xx and never parses the body.
    """
    key = _env("AUTHNET_SIGNATURE_KEY")
    if not key or not signature_header:
        return False
    prefix, _, provided = signature_header.partition("=")
    if prefix.strip().lower() != "sha512" or not provided:
        return False
    expected = hmac.new(key.encode(), raw_body, hashlib.sha512).hexdigest()
    return hmac.compare_digest(expected.lower(), provided.strip().lower())


# ── The M5 adapter: Accept UI, in-page hosted fields (ADR-0060) ───────────────────────
#
# SAME PROCESSOR, DIFFERENT SHAPE. Accept Hosted (above) renders Authorize.net's whole
# checkout in an iframe on their origin. Accept UI renders THEIR fields inside OUR page and
# hands back an opaque `dataDescriptor` + `dataValue` pair, which this server charges.
#
# Both remain supported. Accept Hosted is the `hosted_session` shape a shop can choose when it
# wants no payment surface of its own; this is the `inline_token` shape John chose as the
# default so all three processors present one form.
#
# WHAT THE BROWSER GETS: a PUBLIC client key and the API login id. Neither can move money —
# the transaction key never leaves this process, and a test asserts it never appears in the
# client config.


# Accept.js, NOT AcceptUI.js (ADR-0060 revised 2026-08-02).
#
# The two are different products and the difference is the whole reason this changed:
# `AcceptUI.js` renders a LIGHTBOX MODAL launched from a button, so an Authorize.net shop
# could never match the inline card fields Stripe's Payment Element and Square's Web
# Payments SDK give. `Accept.js` is the tokeniser only — WE render the inputs, it reads them
# and hands back an opaque pair — which is the one Authorize.net product that can produce the
# same in-page form as the other two.
#
# Both return the identical `opaqueData` { dataDescriptor, dataValue }, so nothing downstream
# of the browser changed: `charge()` and the token seam are untouched.
_ACCEPT_JS_SCRIPTS = {
    "sandbox": "https://jstest.authorize.net/v1/Accept.js",
    "production": "https://js.authorize.net/v1/Accept.js",
}
_ACCEPT_ORIGINS = {
    "sandbox": ["https://jstest.authorize.net", "https://apitest.authorize.net"],
    "production": ["https://js.authorize.net", "https://api.authorize.net"],
}


class AuthnetProvider:
    """Authorize.net as the `PaymentProvider` protocol sees it (ECOM-FRESH-M5)."""

    name = "authnet"

    def configured(self) -> bool:
        """A charge needs the API pair; the PUBLIC client key is what the browser needs.

        All three are required rather than just the charging pair: a shop whose fields cannot
        mount is not a shop that can take a card, and finding that out at the last step is the
        failure mode the honest 503 exists to prevent.
        """
        return bool(configured() and _env("AUTHNET_PUBLIC_CLIENT_KEY"))

    def client_config(self) -> ClientConfig:
        """Public values only — asserted by AC-M5.05.

        `apiLoginId` is an identifier, not a credential: it is published in every Accept UI
        integration by design. The TRANSACTION key, which can move money, is deliberately
        absent and must never be added here however convenient it looks.
        """
        env = "production" if _env("AUTHNET_ENV").lower() == "production" else "sandbox"
        return ClientConfig(
            provider=self.name,
            values={
                "apiLoginId": _env("AUTHNET_API_LOGIN_ID"),
                "clientKey": _env("AUTHNET_PUBLIC_CLIENT_KEY"),
                "environment": env,
            },
            script_url=_ACCEPT_JS_SCRIPTS[env],
        )

    def csp_origins(self) -> dict[str, list[str]]:
        """The script that mounts the fields, and the API those fields tokenise against.

        Declared HERE rather than in a global list, so a site that installed no processor
        trusts nothing extra, and switching processor changes the allowlist with it.
        """
        env = "production" if _env("AUTHNET_ENV").lower() == "production" else "sandbox"
        origins = _ACCEPT_ORIGINS[env]
        return {"script-src": [origins[0]], "connect-src": origins, "frame-src": origins}

    async def charge(
        self, *, amount_cents: int, currency: str, token: str, reference: str
    ) -> ChargeOutcome:
        """Charge the opaque data Accept UI produced.

        THE AMOUNT COMES FROM THE CALLER, which reads it off the transaction row. The token
        carries no amount and cannot: that is what makes a tampered client unable to change
        what is charged.

        `token` arrives as "<dataDescriptor>|<dataValue>" — Accept UI produces the pair, and
        joining them keeps the protocol's single-token shape rather than leaking one
        processor's two-field quirk into the seam every other processor has to model.
        """
        descriptor, _, value = token.partition("|")
        if not descriptor or not value:
            return ChargeOutcome(ok=False, failure="malformed payment token")

        amount = f"{amount_cents // 100}.{amount_cents % 100:02d}"
        try:
            body = await _call(
                {
                    "createTransactionRequest": {
                        "merchantAuthentication": _merchant_auth(),
                        "refId": reference[:20],
                        "transactionRequest": {
                            "transactionType": "authCaptureTransaction",
                            "amount": amount,
                            "currencyCode": currency,
                            "payment": {
                                "opaqueData": {
                                    "dataDescriptor": descriptor,
                                    "dataValue": value,
                                }
                            },
                            "order": {"invoiceNumber": reference[:20]},
                        },
                    }
                }
            )
        except AuthnetError as exc:
            # Their words never reach a buyer: a decline text is written for merchants and
            # reads like an accusation. The caller turns this into a blameless sentence.
            return ChargeOutcome(ok=False, failure=str(exc))

        response = body.get("transactionResponse") or {}
        code = str(response.get("responseCode", ""))
        provider_ref = str(response.get("transId", ""))
        if code != "1":
            errors = response.get("errors") or []
            reason = errors[0].get("errorText", "declined") if errors else "declined"
            return ChargeOutcome(ok=False, provider_ref=provider_ref, failure=str(reason))
        return ChargeOutcome(ok=True, provider_ref=provider_ref, amount_cents=amount_cents)

    async def confirm(self, provider_ref: str) -> ChargeOutcome:
        """Read the real state back, server to server — the authority for `paid`."""
        try:
            details = await get_transaction_details(provider_ref)
        except AuthnetError as exc:
            return ChargeOutcome(ok=False, provider_ref=provider_ref, failure=str(exc))
        status_text = str(details.get("transactionStatus", "")).lower()
        settled = status_text in (
            "capturedpendingsettlement",
            "settledsuccessfully",
            "authorizedpendingcapture",
        )
        raw = details.get("settleAmount") or details.get("authAmount") or "0"
        return ChargeOutcome(
            ok=settled,
            provider_ref=provider_ref,
            amount_cents=int(round(float(raw) * 100)),
            failure=None if settled else status_text or "unsettled",
        )

    def verify_webhook(self, raw_body: bytes, headers: dict[str, str]) -> bool:
        """Delegates to the module-level verifier — same control, one implementation."""
        signature = headers.get("x-anet-signature") or headers.get("X-ANET-Signature")
        return verify_webhook_signature(raw_body, signature)
