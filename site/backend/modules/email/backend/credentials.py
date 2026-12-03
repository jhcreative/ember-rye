"""Per-tenant ESP credential custody + domain-separated key derivation (ADR-0056 §7/§10,
EMAIL-00 AC-5). Security-critical; per the pedagogical-comments standard every control names
its threat.

ONE STORE: THE DATABASE (John, 2026-07-31). Keys are entered in the editor and held encrypted
at rest (`keystore.py`). The environment-variable path that predated F2f is GONE — not
deprecated, removed — because two stores meant two answers to "where is this site's key", a
precedence rule to explain, and a stale `.env` value able to shadow what an operator had just
typed. There is now nothing to reconcile.

WHAT THAT COSTS, STATED PLAINLY: a fresh instance has no ESP credential until someone signs in
and enters one (signups refuse honestly until then, which they already did), and there is no
fallback if `JWT_SECRET` is rotated out from under the stored ciphertext — recovery is
re-entering the key. Both are in the DR runbook. The gain is that "where is the key" has one
answer on every instance.

BLAST RADIUS (why this is at payment-credential severity, ADR-0002 / ADR-0045 §4): a leaked
per-tenant ESP key exfiltrates the tenant's ENTIRE audience (mass PII) and lets an attacker
spam it under the tenant's own sender reputation — with none of the SAQ-A boundary or processor
fraud-monitoring that backstops a payment key.

  - SERVER-SIDE ONLY. A key is decrypted at call time, used in one outbound header, and
    discarded. It never transits the client and no route returns it.
  - NEVER IN AN ERROR, LOG, OR RESPONSE. `EmailCredsNotConfigured` carries fixed prose. The
    tripwire tests are the enforcement for future edits.
  - ROTATION WITHOUT REDEPLOY. Two-key overlap: `primary` and `secondary` are BOTH tried, so a
    rotation is a swap, not an outage — performable in the editor since F2f.
  - LEAST-PRIVILEGE lives at the provider, and neither Kit nor Mailchimp can issue a scoped key
    (ADR-0056 §7a). Credential separation — one ESP account per instance — is the control that
    does the work instead.

DOMAIN SEPARATION (AC-5, the F1 `client_hint` lesson): any key we DERIVE is derived from a
LABELED subkey of `JWT_SECRET`, never raw `JWT_SECRET`. `derive_subkey(label)` is the single
primitive, and `keystore` is its only caller.
"""

from __future__ import annotations

import hashlib
import hmac
from contextlib import contextmanager
from contextvars import ContextVar

from core.config import get_settings

from . import specs

# ── Resolution: the only way a key reaches an adapter ─────────────────────────
#
# Credentials live in the database, so reading them needs a SESSION — but the adapters call
# `active_keys` from inside `subscribe`, which has no session and MUST NOT GROW ONE. That
# signature is a security control in its own right: the conformance suite asserts `subscribe`
# takes exactly (email, attrs, list_ref), because any extra parameter is a way to ask for
# something the pending-handoff invariant forbids (AC-6). Threading a session through it to
# satisfy a storage decision would trade a control away for plumbing.
#
# So RESOLUTION happens where a session already exists — `registry.resolved_for`, the single
# boundary — and is published to the call below through a context variable scoped to that one
# operation. Nothing is cached: set on entry, reset on exit, never outliving the job or request
# that set it. A secret therefore never lands on an adapter instance (which could be logged or
# pickled) and never becomes module state.
#
# UNSET IS THE SAFE DEFAULT. Code that reaches an adapter without going through the registry
# finds no keys and fails closed with `EmailCredsNotConfigured` — it does not quietly fall back
# to some other source, because there is no other source.
_RESOLVED: ContextVar[dict[str, list[str]] | None] = ContextVar(
    "email_resolved_credentials", default=None
)


@contextmanager
def resolved(keys_by_provider: dict[str, list[str]]):
    """Publish decrypted keys for the duration of ONE operation.

    The token/reset pair matters: `reset` restores whatever was set before rather than clearing,
    so nesting is safe and an inner operation cannot strand an outer one's resolution."""
    token = _RESOLVED.set(keys_by_provider)
    try:
        yield
    finally:
        _RESOLVED.reset(token)


def _resolved_for(provider: str) -> list[str]:
    return (_RESOLVED.get() or {}).get(provider) or []

# Providers this custody layer knows how to look up, DERIVED from the spec table (EMAIL-F2d)
# rather than kept as a second hand-maintained list — two lists of provider names drift, and the
# failure mode of drift here is custody looking at the wrong variable. The test-double ('noop')
# has no spec and needs NO credentials — it is why the F2a spine is provable without a single
# ESP secret.
#
# The allowlist itself is a CONTROL, not bookkeeping: `_var` composes an environment variable
# NAME from the provider string, so an unconstrained provider value would let a caller aim
# credential lookup at an arbitrary `EMAIL_*` variable. Only spec'd names get that far.
_KEYED_PROVIDERS = frozenset(spec.name for spec in specs.SPECS)


class EmailCredsNotConfigured(RuntimeError):
    """A provider's per-tenant credentials are absent. Fixed prose — no env material is
    interpolated (a message that echoed the missing var name would still be safe, but the
    tripwire posture is 'never interpolate env into a credential error', kept absolute)."""




def configured(provider: str) -> bool:
    """Honest gate: does this tenant have usable credentials for `provider`? True iff at
    least one of the primary/secondary keys is present (two-key overlap). 'noop' is always
    'configured' — it needs no secret. An unconfigured real provider makes the mirror job
    fail honestly rather than pretend to sync (ADR-0056 §9)."""
    if provider == "noop" or (provider == "sandbox" and specs.sandbox_enabled()):
        return True
    if provider not in _KEYED_PROVIDERS:
        return False
    return bool(_resolved_for(provider))


def active_keys(provider: str) -> list[str]:
    """The key material an adapter should TRY, in order (primary then secondary), so a
    rotation with both keys live is not an outage (AC-5 two-key overlap). Returns the raw
    secrets — callers MUST pass them only in an outbound Authorization header and never
    surface them. Raises `EmailCredsNotConfigured` (fixed prose) when none is present."""
    if provider not in _KEYED_PROVIDERS:
        raise EmailCredsNotConfigured(
            f"provider '{provider}' has no credential custody in this module"
        )
    keys = _resolved_for(provider)
    if not keys:
        raise EmailCredsNotConfigured(
            f"provider '{provider}' is not configured for this tenant"
        )
    return keys




def derive_subkey(label: bytes) -> bytes:
    """Derive a purpose-specific key from `JWT_SECRET` via HMAC under a LABEL (AC-5,
    domain separation — the F1 lesson: never key with raw `JWT_SECRET`). Distinct labels
    yield independent keys; the same label is stable across restarts (JWT_SECRET is
    stable), which is what lets a derived value (e.g. the mirror idempotency digest) be
    reproducible for dedupe. Include a version suffix in the label so the scheme can roll."""
    if not isinstance(label, bytes) or not label:
        raise ValueError("derive_subkey requires a non-empty bytes label")
    return hmac.new(get_settings().JWT_SECRET.encode(), label, hashlib.sha256).digest()
