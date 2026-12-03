"""Name-keyed provider registry — the structural half of Orly's F2b gate (EMAIL-00).

THE THREAT THIS CLOSES. The consent invariant (`no consent record → no mirror`) binds the
`enqueue_mirror → job → process_job` path, NOT a bare `provider.subscribe()` call. As long
as a consumer can obtain a live `EmailProvider` handle, it can ship a subscriber's address
to the tenant's ESP with no consent row behind it — the exact unlawful-egress shape
ADR-0056 §5 exists to prevent, and it would leave no trace in the audit trail.

So this module keeps every provider constructor private and exposes only entry points that
take a provider NAME and return DATA. A consumer never holds the thing that can talk to the
ESP. Resolution is a closed dict, not an import path or a plugin lookup — a consumer cannot
name its way to an arbitrary object.

TWO entry points now, and the second one narrows rather than widens the surface (EMAIL-F2d):

  * `run_job` — the only sanctioned path from a mirror job to an ESP. Unchanged.
  * `fetch_list_targets` — READ-ONLY. It reads the tenant's own list names for the editor's
    picker; it cannot create a subscriber, moves no PII outbound, and writes nothing. It
    exists so the `/lists` route stops holding an adapter's job itself: before F2d that route
    called `api.kit.com` inline with the raw credential, which is the exact "a caller outside
    the seam is talking to the ESP" shape this file exists to prevent.

Adding a provider means adding a spec row (`specs.py`) and a factory here — and nowhere else.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from contextlib import asynccontextmanager

from sqlalchemy.ext.asyncio import AsyncSession

from . import credentials, keystore, specs
from .kit import KitProvider
from .mailchimp import MailchimpProvider
from .mirror import process_job
from .models import EmailMirrorJob
from .provider import EmailProvider, ListTarget
from .sandbox import SandboxProvider
from .testdouble import RecordingProvider

_log = logging.getLogger(__name__)


class UnknownProvider(RuntimeError):
    """The job names a provider this build does not carry. Fixed prose — the job fails
    honestly and terminally rather than silently mirroring nowhere."""


# The closed set. `noop` is the in-memory test double: it needs no credentials, which is
# what lets the spine be provable without a single ESP secret. It is deliberately NOT in
# `specs.SPECS`, so it can never be offered as a choice in the editor.
_FACTORIES: dict[str, Callable[[], EmailProvider]] = {
    "kit": KitProvider,
    "mailchimp": MailchimpProvider,
    "noop": RecordingProvider,
    # Present in every build, reachable only when the deploy enables it (specs.sandbox_enabled).
    "sandbox": SandboxProvider,
}

# Specs and factories must be 1:1 (EMAIL-F2d). A spec with no factory is a provider the editor
# would happily offer and every signup would then fail on; a real-ESP factory with no spec has
# no credential custody, no display name, and no declared pending-handoff mechanism. Both are
# caught HERE, at import, so the module refuses to boot rather than failing at a live signup.
_missing_factories = sorted(spec.name for spec in specs.SPECS if spec.name not in _FACTORIES)
if _missing_factories:
    raise RuntimeError(
        f"email: provider spec(s) with no adapter factory: {', '.join(_missing_factories)}"
    )
_unspecified = sorted(
    name for name in _FACTORIES if name not in ("noop", "sandbox") and not specs.has_spec(name)
)
if _unspecified:
    raise RuntimeError(f"email: adapter factory with no spec: {', '.join(_unspecified)}")


def known_providers() -> frozenset[str]:
    """Every provider name this build can mirror to, INCLUDING the `noop` test double. Safe to
    log — names only, never credentials.

    Not the right source for a UI picker: use `specs.selectable_providers()`, which carries the
    display strings and excludes the test double."""
    return frozenset(_FACTORIES)


async def run_job(session: AsyncSession, job: EmailMirrorJob) -> EmailMirrorJob:
    """Resolve the job's provider by NAME and run one bounded attempt through the seam.

    This is the only sanctioned path from a job to an ESP. `process_job` still owns the
    state machine, the audit row, and the session contract (it runs on its own session,
    after the enqueue transaction has committed) — this wrapper adds resolution and takes
    away the handle.
    """
    factory = _FACTORIES.get(job.provider)
    # A sandbox job on a deploy that no longer enables the sandbox fails honestly, like any
    # provider this build does not offer, rather than "succeeding" somewhere it was not chosen.
    if job.provider == "sandbox" and not specs.sandbox_enabled():
        factory = None
    if factory is None:
        raise UnknownProvider(f"provider '{job.provider}' is not available in this build")
    # Resolve editor-entered credentials HERE, where a session exists, and publish them for the
    # duration of this one push (EMAIL-F2f). The adapter still calls `credentials.active_keys`
    # exactly as before and never receives a session or a secret as an argument — which is what
    # keeps `subscribe`'s signature, and the AC-6 control the conformance suite asserts on it,
    # untouched by a storage decision.
    async with resolved_for(session, job.tenant_id, [job.provider]):
        return await process_job(session, factory(), job)


@asynccontextmanager
async def resolved_for(session: AsyncSession, tenant_id: str, providers: list[str]):
    """Load stored credentials for `providers` and publish them for the enclosed operation.

    PUBLIC because the config surface must answer "is this configured" through the SAME
    resolution the mirror path uses (Orly F-2). Two functions computing that separately is
    exactly the pair that disagreed during implementation — a stored, verified key reporting
    "not connected" because the projection consulted only the environment. One rule, one place.

    Providers with nothing stored are simply absent from the map, so the environment fallback
    still applies to them — the override says "use these", never "there are none"."""
    stored = await keystore.load_all(session, tenant_id=tenant_id, providers=providers)
    with credentials.resolved(stored):
        yield


def validate_list_ref(provider: str, list_ref: str) -> bool:
    """Is `list_ref` shaped like one of `provider`'s destination ids?

    OFFLINE and credential-free: the adapter's shape rule is pure, so this makes no request and
    reads no key. Same no-handle-escapes discipline as the other entry points — the caller passes
    a name and gets a bool, never the adapter.

    Exists so the config route can refuse a cross-provider paste at the edge instead of storing
    it and discovering it at a real subscriber's signup.
    """
    if not specs.has_spec(provider):
        raise UnknownProvider(f"provider '{provider}' is not available in this build")
    return _FACTORIES[provider]().validate_list_ref(list_ref)


async def fetch_list_targets(
    provider: str, *, session: AsyncSession | None = None, tenant_id: str = "default"
) -> list[ListTarget]:
    """The destination lists `provider` offers this tenant — ids and names, nothing else.

    Resolution by NAME, and the handle stays inside: the caller gets plain value objects and no
    way to reach `subscribe`. Restricted to spec'd providers, so the editor's read path can
    never construct the test double. Raises `UnknownProvider` for anything else, and lets the
    adapter's `ProviderTransientError` / `ProviderRefusedError` reach the route, which is what
    lets it tell "could not reach them" from "they said no".
    """
    if not specs.has_spec(provider):
        raise UnknownProvider(f"provider '{provider}' is not available in this build")
    factory = _FACTORIES[provider]
    # A session is optional so the environment-only path (and every existing caller) still works
    # unchanged; when one is supplied, stored credentials take precedence exactly as they do on
    # the mirror path.
    if session is None:
        return await factory().list_targets()
    async with resolved_for(session, tenant_id, [provider]):
        return await factory().list_targets()


if specs.sandbox_enabled():
    # Said once, loudly, at boot: this deploy's customer list is the sandbox, not an ESP.
    _log.warning(
        "EMAIL LIST SANDBOX: EMAIL_LIST_PROVIDER=sandbox. Sign-ups are recorded on this site "
        "only and no email service is called. Not for a production shop."
    )
