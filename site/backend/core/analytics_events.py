"""The browser events the public beacon accepts, and what each may carry (BACKLOG-0283b, ADR-0107).

`POST /api/analytics/events` is a public, unauthenticated write. Before 0283 it took one event,
`pageview`. Shop analytics needs three more signals that happen only in the browser:
- how long a page was VISIBLE;
- an item added to the cart (the cart lives in the browser's localStorage);
- a buyer going to checkout.

Each is a new thing an anonymous caller can write, so each is named and bounded here, and
nothing else is accepted:

- **Core events** are fixed: `pageview` (no meta) and `page_leave` (meta `{seconds}`, an
  integer 0–1800: the seconds the page was visible, capped at 30 minutes, the ADR's cap).
- **Module events** are `<module>.<name>`, registered by the module at its own import, the way
  `core.health` takes a module's fields. Core never names a module. ecom registers
  `ecom.cart_add {slug}` and `ecom.checkout_start {}`.

A meta value is one of two kinds, and each kind is bounded:
- `seconds`: an int (never a bool), 0..MAX_VISIBLE_SECONDS;
- `slug`: a page slug by the pages' own rule (SLUG_REGEX), at most 120 characters.

The keys must be EXACTLY the declared ones. An extra key is refused rather than dropped: a
beacon that could smuggle a free-form field would be an unbounded, unreviewed column (PQ-5,
Orly's review in ADR-0107).

WHAT THIS DOES NOT ADD: an identifier. The events reuse the pageview's in-memory,
server-minted session id; nothing new is stored on the device, and nothing about the
visitor is stored on the server beyond what a pageview already stores.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Literal

MAX_VISIBLE_SECONDS = 1800
MAX_SLUG_LEN = 120
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
_NAME_RE = re.compile(r"^[a-z][a-z0-9_]*$")

MetaKind = Literal["seconds", "slug"]

CORE_EVENTS: dict[str, dict[str, MetaKind]] = {
    "pageview": {},
    "page_leave": {"seconds": "seconds"},
}

_MODULE_EVENTS: dict[str, dict[str, MetaKind]] = {}


def register_module_event(module: str, name: str, meta: dict[str, MetaKind]) -> None:
    """Accept `<module>.<name>` on the public beacon, carrying exactly `meta`'s keys.

    Called at a module's import. Registering the same event twice with the same meta is a
    no-op (a re-import); with DIFFERENT meta it's a programming error and raises.
    """
    if not _NAME_RE.match(module) or not _NAME_RE.match(name):
        raise ValueError(f"analytics event names are lowercase words: {module}.{name}")
    key = f"{module}.{name}"
    if key in _MODULE_EVENTS and _MODULE_EVENTS[key] != meta:
        raise ValueError(f"analytics event {key} registered twice with different meta")
    _MODULE_EVENTS[key] = dict(meta)


def accepted_events() -> dict[str, dict[str, MetaKind]]:
    """Every event the beacon accepts right now, core first."""
    return {**CORE_EVENTS, **_MODULE_EVENTS}


def check_event(event_type: str, meta: Mapping[str, object] | None) -> dict[str, int | str] | None:
    """The event's meta, validated against its declaration, or ValueError naming what's wrong.

    Returns None for an event that carries no meta, so the stored row's `meta` stays NULL.
    """
    spec = accepted_events().get(event_type)
    if spec is None:
        raise ValueError(f"unknown event '{event_type}'")
    given = meta or {}
    if set(given) != set(spec):
        raise ValueError(
            f"'{event_type}' carries exactly {sorted(spec) or 'no meta'}; got {len(given)} key(s)"
        )
    out: dict[str, int | str] = {}
    for key, kind in spec.items():
        value = given[key]
        if kind == "seconds":
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError(f"'{key}' is a whole number of seconds")
            if not 0 <= value <= MAX_VISIBLE_SECONDS:
                raise ValueError(f"'{key}' is between 0 and {MAX_VISIBLE_SECONDS}")
            out[key] = value
        else:
            if not isinstance(value, str) or len(value) > MAX_SLUG_LEN or not _SLUG_RE.match(value):
                raise ValueError(f"'{key}' is a page slug")
            out[key] = value
    return out or None
