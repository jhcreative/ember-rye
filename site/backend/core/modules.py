"""Installed-module registry (ADR-0029) — which modules this instance vendored in.

Vendor-at-scaffold with GENERATED registration: the scaffold writes each
installed module's key into the generated block below. A non-module instance
ships this file with an EMPTY block (`INSTALLED_MODULES == frozenset()`). There
is NO runtime discovery — the set is codegen, inspectable in source. That is the
whole point of the deterministic install model: an instance's module set is a
fact you can read in the source tree, not a thing computed at boot. See ADR-0029
§2 and the scaffold module-install generator (Cesar owns the generator; this
file is the anchor it writes into).

Backs the pages router's check that a 'module'-mode page's `module_key` names a
module ACTUALLY installed here — a page can never mount what was never vendored.
"""

from __future__ import annotations

# --- BEGIN generated module registration (scaffold-owned; do not hand-edit) ---
_INSTALLED_MODULE_KEYS: tuple[str, ...] = (
    "blog",
    "ecom",
    "email",
    "providers",
)
# --- END generated module registration ---

INSTALLED_MODULES: frozenset[str] = frozenset(_INSTALLED_MODULE_KEYS)


def is_module_installed(key: str) -> bool:
    """True if `key` names a module vendored into this instance at scaffold time."""
    return key in INSTALLED_MODULES
