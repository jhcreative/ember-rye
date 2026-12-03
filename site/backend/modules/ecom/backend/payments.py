"""The payment seam — one shape, three processors (ADR-0060).

Authorize.net Accept UI, Square Web Payments SDK and Stripe Payment Element are the same
architecture wearing three names: the provider's own JS renders the provider's own fields
inside our page, hands back a single-use token, and our server charges that token against an
amount the browser never saw.

So there is one protocol and the checkout knows nothing about who is behind it.

WHAT A PROVIDER MAY AND MAY NOT DO (the controls are the decision, ADR-0060):

  • It may name PUBLIC values the browser needs to mount its fields — a publishable key, an
    application id, a location, an environment. Nothing secret ever reaches `client_config`,
    and a test asserts the transaction key never appears in it.
  • It may name the ORIGINS its script and its tokeniser need. Concrete https only; the
    scaffold refuses anything else at install time rather than filtering it quietly.
  • It may NOT accept card data. There is no parameter here that could carry one, which is
    what makes "no PAN touches this instance" a property of the code rather than a promise.

Money is integer cents throughout, as everywhere else in this module. A provider that speaks
decimals converts at its own boundary and nowhere else.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Protocol, runtime_checkable


@dataclass(frozen=True)
class ClientConfig:
    """What the browser needs to mount the provider's fields. PUBLIC values only."""

    provider: str
    #: e.g. {"clientKey": "...", "apiLoginId": "..."} — publishable identifiers, never keys
    #: that can move money.
    values: dict[str, str] = field(default_factory=dict)
    #: The provider's own script URL. The browser loads exactly this and nothing else.
    script_url: str = ""


@dataclass(frozen=True)
class ChargeOutcome:
    """The result of charging a token, in our vocabulary rather than the provider's.

    `provider_ref` is what the processor calls the transaction — kept so a human can find it
    in the processor's dashboard, and so a webhook can be matched back to a row.

    `failure` is a SHORT reason for us; it is never rendered to a buyer verbatim, because a
    processor's decline text is written for merchants and reads like an accusation.
    """

    ok: bool
    provider_ref: str = ""
    amount_cents: int = 0
    failure: str | None = None


@runtime_checkable
class PaymentProvider(Protocol):
    """One processor, as the checkout sees it."""

    name: str

    def configured(self) -> bool:
        """True when this instance carries a complete credential set.

        The honest gate: an unconfigured shop reports 503 rather than presenting a payment
        form that fails at the last step.
        """
        ...

    def client_config(self) -> ClientConfig:
        """Public values + the script URL the browser needs. Never a secret."""
        ...

    def csp_origins(self) -> dict[str, list[str]]:
        """Origins this provider needs, by CSP directive (ADR-0060 §4).

        Declared beside the adapter that needs them, so what a site trusts follows from which
        processor it installed rather than from a global list somebody has to remember to prune.
        """
        ...

    async def charge(
        self, *, amount_cents: int, currency: str, token: str, reference: str
    ) -> ChargeOutcome:
        """Charge a single-use token for an amount the CALLER supplies from its own record."""
        ...

    async def confirm(self, provider_ref: str) -> ChargeOutcome:
        """Read a transaction's real state back from the processor, server to server."""
        ...

    def verify_webhook(self, raw_body: bytes, headers: dict[str, str]) -> bool:
        """Constant-time signature verification over the RAW body, before any parsing.

        Fails CLOSED: an unconfigured signing secret means no webhook is ever valid, because
        the alternative is a public URL that anyone can use to say "paid".
        """
        ...


class ProviderNotConfigured(RuntimeError):
    """No processor is selected, or the selected one has no credentials."""


def selected_provider_name() -> str:
    """Which processor this instance uses.

    One per instance, from the environment. Deliberately not a runtime setting an editor can
    change: switching processor mid-life orphans in-flight transactions, and that is a
    migration with a human in it, not a dropdown.
    """
    return os.environ.get("ECOM_PAYMENT_PROVIDER", "authnet").strip().lower()


def get_provider(name: str | None = None) -> PaymentProvider:
    """Resolve the instance's provider.

    Imported lazily so a shop on one processor never imports another's client, and so a
    missing optional dependency for a processor nobody uses cannot break startup. An unknown
    name RAISES rather than falling back to a default: silently charging through a processor
    the operator did not choose is the worst available failure here.
    """
    key = (name or selected_provider_name()).lower()
    if key == "authnet":
        from .authnet import AuthnetProvider

        return AuthnetProvider()
    raise ProviderNotConfigured(
        f"unknown or unbuilt payment provider: {key!r} "
        f"(built: authnet; contracted: {', '.join(all_provider_names())})"
    )


def all_provider_names() -> tuple[str, ...]:
    """Every processor this module can speak to — used by the scaffold's CSP collection and
    by the tests that assert all three satisfy the protocol identically."""
    return ("authnet", "square", "stripe")
