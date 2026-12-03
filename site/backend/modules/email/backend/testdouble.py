"""In-memory test-double `EmailProvider` — the F2a proof (ADR-0056 §1, EMAIL-00 AC-1).

This is NOT an ESP adapter and is NEVER wired in production (F2b/F2c ship the real Kit /
Mailchimp adapters against live credentials). It exists so the seam has a concrete,
deterministic implementation the spine's tests can drive end-to-end WITHOUT any external
call — proving the interface, the contacts→mirror trigger, the retry/dead-letter state
machine, and the audit trail are complete before a single real adapter exists.

It records every call (so a test can assert the address was handed off exactly once, in
pending state) and lets a test SCRIPT the outcomes — including transport failures — to
exercise the bounded-retry path.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from .provider import (
    EmailProvider,
    ListTarget,
    ProviderTransientError,
    SubscribeResult,
)


@dataclass
class RecordedCall:
    email: str
    attrs: dict[str, str]
    list_ref: str


class RecordingProvider(EmailProvider):
    """A deterministic in-memory provider.

    - `script`: outcomes to return in order. Each item is either a `SubscribeResult`
      (returned) or a `ProviderTransientError` instance (raised — to drive a retry).
      When the script is exhausted, `default` is returned.
    - Every call is appended to `calls`, so a test can assert the pending handoff
      happened and happened once (idempotency).
    """

    name = "noop"

    def __init__(
        self,
        *,
        script: list[SubscribeResult | ProviderTransientError] | None = None,
        default: SubscribeResult | None = None,
    ) -> None:
        self._script: list[SubscribeResult | ProviderTransientError] = list(script or [])
        self._default = default or SubscribeResult(
            outcome="accepted", provider_ref=None, detail="noop-accepted"
        )
        self.calls: list[RecordedCall] = []

    def validate_list_ref(self, list_ref: str) -> bool:
        """The double accepts any non-empty token: it models no real provider's id space, and a
        shape rule here would make spine tests fail for a reason the spine does not own."""
        return bool(list_ref)

    async def list_targets(self) -> list[ListTarget]:
        """The double has no account, so it has no lists. Returns empty rather than fixtures —
        the editor's picker is exercised against the real adapters, and inventing plausible
        list names here would be exactly the fake data PQ-5 forbids."""
        return []

    async def subscribe(
        self, *, email: str, attrs: dict[str, str], list_ref: str
    ) -> SubscribeResult:
        self.calls.append(RecordedCall(email=email, attrs=dict(attrs), list_ref=list_ref))
        nxt = self._script.pop(0) if self._script else self._default
        if isinstance(nxt, ProviderTransientError):
            raise nxt
        # Stamp a synthetic provider ref when the double "accepted" without an explicit
        # one, mimicking an ESP returning a subscriber id for a pending add.
        if nxt.outcome == "accepted" and nxt.provider_ref is None:
            return SubscribeResult(
                outcome="accepted",
                provider_ref=f"noop-{uuid.uuid4().hex[:12]}",
                detail=nxt.detail,
            )
        return nxt
