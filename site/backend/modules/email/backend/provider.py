"""The `EmailProvider` seam (ADR-0056 §1, EMAIL-00 AC-1/AC-6).

This is the RTS-2 spec-first interface every adapter (Kit/Mailchimp, F2b/F2c) and every
consumer codes against. Two invariants are load-bearing and encoded structurally here,
not left to adapter goodwill:

  1. SUBSCRIBE RETURNS A RESULT OBJECT, NEVER A BOOL (AC-1). `SubscribeResult` names the
     outcome (`accepted | rejected | deferred`) and carries the provider's own reference.
     A bool would collapse "the ESP took it, pending confirmation" and "the ESP refused
     permanently" and "try again later" into one lossy flag — exactly the silent
     best-effort failure this primitive exists to not have (ADR-0056 §4, §9).

  2. PENDING HANDOFF IS THE ONLY HANDOFF (AC-6, ADR-0056 §6). `subscribe` has NO
     parameter by which a caller could request an already-confirmed / force-`subscribed`
     add. The subscriber is ALWAYS handed to the ESP unconfirmed, and the ESP runs its
     own double opt-in. This is the anti-poison control, not a nicety: force-adding as
     `subscribed` converts bot/typo injections into real subscribers and voids the
     double-opt-in posture. The seam makes the unsafe call unrepresentable.

`list_ref` is normalized at THIS boundary (`normalize_list_ref`): consumers pass an
opaque, per-tenant token; provider vocabulary (Kit's form/sequence/tag, Mailchimp's
audience/list) is the adapter's private business and NEVER leaks past the interface —
the same discipline that keeps `orders.py` ignorant of Accept Hosted (ADR-0045).

  3. THE SHAPE OF A `list_ref` IS THE ADAPTER'S TO JUDGE (EMAIL-F2d). `normalize_list_ref`
     deliberately does not interpret the token, because there is nothing universal to
     interpret: a Kit form id is numeric, a Mailchimp audience id is not. So every adapter
     declares `validate_list_ref`, and it is ABSTRACT — a new provider must state its shape
     rather than inherit a permissive default that silently ships mistyped config to the ESP
     and burns the tenant's quota on a guaranteed 404.
"""

from __future__ import annotations

import abc
from dataclasses import dataclass
from typing import Literal

# The three honest outcomes of a subscribe attempt (AC-1). Not a bool:
#   accepted — the ESP took the address (as a PENDING/unconfirmed subscriber; the ESP
#              will run its own confirmation). Our mirror job is done → `sent`.
#   rejected — the ESP refused PERMANENTLY (bad list_ref, blocked address, quota-hard-no).
#              Retrying cannot help → terminal `failed`.
#   deferred — the ESP could not commit NOW but the address is fine (throttle, transient
#              5xx). Retry later → bounded backoff, then dead-letter.
SubscribeOutcome = Literal["accepted", "rejected", "deferred"]


@dataclass(frozen=True)
class SubscribeResult:
    """The explicit outcome of one `subscribe` call (AC-1). Frozen — an outcome is a
    fact, not a mutable state bag."""

    outcome: SubscribeOutcome
    # The ESP's own reference for the subscriber/request when it gives one (Kit
    # subscriber id, Mailchimp member id). None on a rejection that produced none.
    provider_ref: str | None = None
    # A SHORT, non-sensitive reason for the audit trail (a public error code, a status
    # word). NEVER credential material or raw response bodies (ADR-0056 §7 / §9).
    detail: str | None = None


class ProviderTransientError(RuntimeError):
    """A transport/temporary failure reaching the ESP (timeout, connection reset, 5xx).
    Distinct from a `rejected` SubscribeResult: the request never got an answer, so the
    mirror job RETRIES with backoff rather than terminating. Carries only our own words
    (never response bodies) — the message is safe to audit."""


class ProviderRefusedError(RuntimeError):
    """The ESP answered, and the answer was "no" (bad key, refused request) on a READ path.

    `subscribe` has no use for this — a provider "no" there is a `rejected` SubscribeResult,
    because the mirror job's state machine, not an exception, is what records the outcome.
    This exists for `list_targets`, which has no result object and whose caller is an editor
    route that must distinguish "could not reach them" from "they said no". Carries only our
    own words: a message that echoed a response body could put provider-internal detail — or a
    submitted address — into a log or an HTTP response (ADR-0056 §7)."""


class ListTarget:
    """One selectable destination list, as the editor's picker needs it: an id and a human
    name, nothing else.

    A plain value object with NO provider fields. It exists so `/lists` can render names
    without the browser ever holding a credential (that is the whole reason the route exists),
    and so provider vocabulary stops at the adapter — the editor labels it with the spec's
    `target_noun`, never with a field the provider sent."""

    __slots__ = ("id", "name")

    def __init__(self, id: str, name: str) -> None:  # `id` is the wire field name
        self.id = id
        self.name = name

    def __eq__(self, other: object) -> bool:
        return (
            isinstance(other, ListTarget) and other.id == self.id and other.name == self.name
        )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<ListTarget {self.id!r} {self.name!r}>"


class EmailProvider(abc.ABC):
    """The per-tenant outbound ESP adapter contract. Adapters implement `subscribe`,
    `list_targets` and `validate_list_ref`; consumers depend ONLY on this interface and never
    import a provider SDK."""

    #: Stable provider key (`kit` | `mailchimp` | `noop`), stored on the consent record
    #: and mirror job so the audit trail names WHERE the address went (ADR-0056 §5).
    name: str

    #: EVERY value this adapter may put in `SubscribeResult.detail` — declared, closed, and
    #: checkable (Orly's F2b/F2c gate). `detail` is written to the audit trail, so an adapter
    #: that stuffed a raw ESP response body in there would persist provider-internal detail or
    #: an echoed subscriber address (ADR-0056 §7/§9). Declaring the set lets the conformance
    #: suite assert both that nothing else is ever returned AND that each code is shaped like a
    #: code rather than a message. Real adapters must override; the empty default belongs to the
    #: in-memory test double, which is not a subprocessor and has no audit consequence.
    public_detail_codes: frozenset[str] = frozenset()

    @abc.abstractmethod
    async def subscribe(
        self, *, email: str, attrs: dict[str, str], list_ref: str
    ) -> SubscribeResult:
        """Hand ONE address to the ESP as a PENDING/unconfirmed subscriber (AC-6).

        `list_ref` arrives already normalized by `normalize_list_ref` (opaque token);
        the adapter maps it to its own vocabulary internally. `attrs` is a small, flat
        map of non-sensitive merge fields (name, source). MUST NOT raise for a plain
        provider "no" — return `SubscribeResult(outcome="rejected", ...)`; raise
        `ProviderTransientError` ONLY for a genuine transport failure that warrants a
        retry. There is deliberately no way to request a confirmed subscriber."""
        raise NotImplementedError

    @abc.abstractmethod
    def validate_list_ref(self, list_ref: str) -> bool:
        """Is `list_ref` the SHAPE this provider's destination ids take (EMAIL-F2d)?

        Called before any network round-trip so a mistyped or wrong-provider list is refused
        LOCALLY — a config error then costs the tenant's ESP quota nothing, and it stays
        distinguishable from a real "that list does not exist" 404. Pure and offline: no
        request, no credential.

        Abstract on purpose. A permissive inherited default would let a new adapter ship
        without ever considering its id shape, which is exactly the omission this catches."""
        raise NotImplementedError

    @abc.abstractmethod
    async def list_targets(self) -> list[ListTarget]:
        """The destination lists this tenant's account offers, by id and name.

        READ-ONLY, and it must stay that way: this is the one provider capability reachable
        from an editor route rather than from a mirror job, so it deliberately cannot create a
        subscriber. It moves no PII outbound — it only reads the tenant's own list names — so
        the consent invariant (no consent row → no mirror) is untouched by its existence.

        THIS METHOD IS WHY THE KEY STAYS SERVER-SIDE (ADR-0056 §7): the browser needs names to
        render a picker, and handing it the credential would put a whole-audience key in a
        browser. Raises `ProviderTransientError` when the provider could not be reached and
        `ProviderRefusedError` when it answered with a refusal."""
        raise NotImplementedError


def normalize_list_ref(raw: str) -> str:
    """Normalize the opaque per-tenant list identifier at the seam (AC-1).

    The consumer configured this token; it must survive round-trips to the same stable
    form so the idempotency key (`hash(tenant, list_ref, email)`) is stable. We trim and
    lower-case and forbid empties — we do NOT interpret it (no provider vocabulary lives
    here). Whitespace-only or empty is a configuration error, surfaced loudly rather than
    silently mirroring to a nowhere-list."""
    token = (raw or "").strip().lower()
    if not token:
        raise ValueError("list_ref is empty — a mirror target must be configured")
    return token
