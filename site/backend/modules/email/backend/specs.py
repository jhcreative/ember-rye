"""Provider declarations — the ONE place an ESP describes itself (EMAIL-F2d).

WHY THIS FILE EXISTS. The F2a spine and the F2b Kit adapter left the module agnostic
*below* the seam and hardwired to Kit *above* it: the router pinned `_PROVIDER = "kit"`,
the `/lists` route called `api.kit.com` inline, `credentials.py` kept its own second list
of provider names, and the Site tab hardcoded the label "Kit". Four places to edit for a
second ESP, and four places to forget for a third.

So every fact the rest of the module needs about a provider — what to call it, what its
lists are called, how it expresses pending handoff — is declared HERE, once, and read from
here everywhere. (There is no env-var stem any more: since 2026-07-31 credentials live only
in the database, so a provider has nothing to declare about the environment.) Adding a
provider is a new adapter module, one row in `SPECS`, and one row in the registry's factory
map. Nothing else.

THIS IS A LEAF MODULE. It imports nothing from the module (not `credentials`, not the
adapters, not `registry`), which is what lets `credentials.py` derive its allowlist from
`SPECS` without an import cycle. Keep it that way: put behaviour in the adapter, facts here.

THE TEST DOUBLE IS DELIBERATELY ABSENT. `SPECS` means "ESPs a site can be wired to". The
in-memory `noop` double is not one, so it has no spec — it is registered directly in
`registry.py` and can therefore never appear in the editor's provider picker.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class PendingHandoff(StrEnum):
    """HOW a provider lets us hand over an UNCONFIRMED subscriber (ADR-0056 §6, AC-6).

    The pending handoff is the anti-poison control, not a nicety: force-adding an address as
    already-confirmed bypasses the ESP's own confirmation and converts bot/typo injections
    into real subscribers. AC-6 makes the unsafe call structurally unrepresentable — but only
    for providers that let a REQUEST pin the state. Not all do.

    Declaring the mechanism keeps that difference visible instead of discovering it mid-build:

      PER_REQUEST  — the adapter pins pending state in every write, with no parameter by which
                     a caller could ask for anything else (Kit's `state: "inactive"`,
                     Mailchimp's `status_if_new`). AC-6 holds structurally.
      LIST_SETTING — the ESP decides double-opt-in at the LIST, and no request field can
                     override it. The adapter CANNOT pin pending state, so AC-6 cannot hold
                     structurally, and the editor must say so plainly rather than imply a
                     guarantee we do not have (PQ-5). Adding such a provider is a reviewed
                     decision (Orly, BP-6), not a quiet adapter merge.

    No `LIST_SETTING` provider ships today. The value exists so that when one is proposed, the
    conflict with AC-6 surfaces at spec time rather than after a client's list is poisoned.
    """

    PER_REQUEST = "per_request"
    LIST_SETTING = "list_setting"


@dataclass(frozen=True)
class ProviderSpec:
    """Everything the module knows about one ESP that is not behaviour. Frozen — a spec is a
    declaration, not a runtime setting."""

    #: Stable provider key. Stored on consent rows, mirror jobs, and the site config, so it is
    #: part of the audit trail's meaning — NEVER rename one after a site has used it.
    name: str
    #: What a human calls it. Every editor string reads from here; no UI hardcodes a brand.
    display_name: str
    #: What THIS provider calls a destination list — Kit "form", Mailchimp "audience". Used to
    #: label the picker ("Kit form", "Mailchimp audience"). Provider vocabulary is confined to
    #: this string and the adapter (ADR-0056 §1); it never reaches `provider.py` or `mirror.py`.
    target_noun: str
    #: How this provider expresses the pending handoff. See `PendingHandoff`.
    pending_handoff: PendingHandoff


# The closed set of real ESPs this build can be wired to, in the order the editor offers them.
# Kit and Mailchimp are PEERS — neither is a default, and there is no fallback provider (a site
# with no provider chosen refuses signups honestly rather than picking one for the owner).
SPECS: tuple[ProviderSpec, ...] = (
    ProviderSpec(
        name="kit",
        display_name="Kit",
        target_noun="form",
        pending_handoff=PendingHandoff.PER_REQUEST,
    ),
    ProviderSpec(
        name="mailchimp",
        display_name="Mailchimp",
        target_noun="audience",
        # PER_REQUEST, and VERIFIED rather than assumed (2026-07-31): the adapter pins
        # `status_if_new: "pending"` on every write, and a member handed over that way received
        # Mailchimp's own confirmation email — even though the audience under test had the
        # list-level `double_optin` setting OFF. So the guarantee is genuinely per-request and
        # does not depend on how the tenant has configured their audience.
        pending_handoff=PendingHandoff.PER_REQUEST,
    ),
)

_BY_NAME: dict[str, ProviderSpec] = {spec.name: spec for spec in SPECS}

#: The SANDBOX list (sandbox.py). Not in SPECS: it exists only where a deploy sets
#: EMAIL_LIST_PROVIDER=sandbox, and it needs no credential, so it never enters credential custody.
SANDBOX = ProviderSpec(
    name="sandbox",
    display_name="Sandbox (records sign-ups on this site; sends nothing)",
    target_noun="list",
    pending_handoff=PendingHandoff.PER_REQUEST,
)


def sandbox_enabled() -> bool:
    """True only when this deploy explicitly sets EMAIL_LIST_PROVIDER=sandbox."""
    from core.config import get_settings  # read at call time: a test may switch it

    return get_settings().EMAIL_LIST_PROVIDER == "sandbox"

# A spec table with a duplicate key would silently drop a provider — and the survivor would own
# the other's credentials. Cheap to check at import, impossible to debug at a signup.
if len(_BY_NAME) != len(SPECS):
    raise RuntimeError("email: duplicate provider name in SPECS")


class UnknownProviderSpec(KeyError):
    """A provider name with no spec in this build. Raised rather than returning None so a
    caller cannot accidentally proceed with a missing declaration."""


def spec_for(name: str) -> ProviderSpec:
    """The spec for `name`, or `UnknownProviderSpec`. The single lookup — callers do not index
    `SPECS` themselves."""
    if name == SANDBOX.name and sandbox_enabled():
        return SANDBOX
    try:
        return _BY_NAME[name]
    except KeyError as exc:
        raise UnknownProviderSpec(f"provider '{name}' has no spec in this build") from exc


def has_spec(name: str) -> bool:
    """Is `name` a real, selectable ESP in this build? False for `noop` and for anything a
    caller invented — which is what makes it usable as a validation gate on written config."""
    return name in _BY_NAME or (name == SANDBOX.name and sandbox_enabled())


def selectable_providers() -> tuple[ProviderSpec, ...]:
    """The providers the editor may offer, in declaration order. Names and labels only — this
    never touches credentials, so it is always safe to serve to an editor-gated route."""
    return (*SPECS, SANDBOX) if sandbox_enabled() else SPECS
