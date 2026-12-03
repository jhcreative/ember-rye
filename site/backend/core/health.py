"""Module-contributed fields on `/api/health` (BACKLOG-0167, ADR-0098).

`/api/health` is core's liveness probe and must stay byte-identical between a no-module
instance and a module instance (ADR-0029 §2 — an uninstall reaches byte-clean). A module
that has something an operator or harness must be able to ask the running instance —
"which payment gateway will this hit?" — registers a provider here at import time, the same
way `core.integrations.module_feeds` takes feed providers. The handler merges whatever is
registered; with nothing registered it merges nothing.

Two rules, both from BACKLOG-0087's lesson (`commit_sha` answered `unknown` and read like
an answer):

- A provider returns `None` to say "I have nothing true to report" and the key is then
  ABSENT — never `null`, never a default. Absence is the fail-safe reading: a consumer that
  requires `payment_env == "sandbox"` refuses on absence, which is what we want when an
  operator forgot to set the variable.
- A provider that raises is NOT swallowed. Health returning 500 is honest about a broken
  health contributor; silently dropping the key would present a misconfigured instance as a
  merely quiet one. Providers are pure environment reads and must not touch the database
  (the handler's own docstring says why).
"""

from __future__ import annotations

from collections.abc import Callable

HealthFieldProvider = Callable[[], str | None]

# Core's own keys. A module must not be able to shadow them — a collision fails at import
# (instance boot), where it is a build defect, not at request time, where it is a lie.
_RESERVED: frozenset[str] = frozenset(
    {"status", "version", "commit_sha", "version_source", "label_drift"}
)

_PROVIDERS: dict[str, HealthFieldProvider] = {}


def register_health_field(key: str, provider: HealthFieldProvider) -> None:
    """Register a module-owned health field.

    Reserved keys are refused. Re-registering the SAME provider is a no-op (a module
    imported twice); a DIFFERENT provider under an existing key is refused — two modules
    contributing one key would otherwise race at import and the last one would win with
    no signal, which is a collision presented as an answer.
    """
    if key in _RESERVED:
        raise ValueError(f"health field {key!r} is core's; a module may not contribute it")
    existing = _PROVIDERS.get(key)
    if existing is not None and existing is not provider:
        raise ValueError(f"health field {key!r} is already contributed by another provider")
    _PROVIDERS[key] = provider


def contributed_health_fields() -> dict[str, str]:
    """Every registered field whose provider has a value right now. `{}` when none."""
    fields: dict[str, str] = {}
    for key, provider in _PROVIDERS.items():
        value = provider()
        if value is not None:
            fields[key] = value
    return fields
