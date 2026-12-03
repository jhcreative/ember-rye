"""Module feed sources — the awareness-case seam (FEEDS-03d, ADR-0033 §5).

An installed module MAY declare feeds in its module.json (`feeds[]`). Two halves:

  - DISCOVERY (build-time, deterministic): the scaffold writes each installed
    module's declared feeds into the generated MODULE_FEED_SOURCES block below —
    no runtime probing (ADR-0029 ethos). `/api/feeds/module-sources` and the
    save-time UNKNOWN_MODULE_FEED check read this manifest. A non-module instance
    (or modules that declare no feeds) leaves it empty → the editor's "From a
    module" option is honest-empty.

  - DISPATCH (runtime, in-process): a module backend registers a provider per
    feed_ref (`register_module_feed_provider`). The provider is
    `async (limit) -> list[dict]`, returning normalized records recent→least. The
    `ModuleFeedConnector` calls it IN-PROCESS — never an outbound fetch, so this
    path adds no SSRF surface (§9). Registration is a side-effect of importing the
    vendored module backend at boot (the module owns its code), so discovery does
    not depend on it: a declared-but-unregistered feed is `error`, not a crash.

Ecom is NOT in scope (SD-7) — this is the seam + honest-empty UI, proven by a
test-only stub module. When a real module declares feeds later, it lights up with
zero core changes.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from schemas.feeds import ModuleFeedScope, ModuleFeedSource

# An in-process feed provider: given a limit and an optional SCOPE, return normalized
# records recent→least. Records are open field-maps (untrusted third-party content —
# escaped at render).
#
# THE SCOPE is an opaque token the MODULE defines and the MODULE parses — core never
# interprets it (John, 2026-08-10: "All Providers, Florida, Mental Health in a second
# selector"). Core cannot: the set of scopes is INSTANCE DATA, not a build-time
# declaration. Which regions exist depends on who has been added, so it cannot live in
# module.json beside `feeds[]` the way a ref does.
#
# `None` means the whole feed — "All providers" is the absence of a scope, not a magic
# value, so a module that offers no scopes needs no code for the concept at all.
ModuleFeedProvider = Callable[[int, str | None], Awaitable[list[dict[str, object]]]]

# The scopes a module feed offers, resolved at RUNTIME against live data. Async because
# answering means a query — the regions and services actually in use.
ModuleFeedScopeProvider = Callable[[], Awaitable[list[ModuleFeedScope]]]


# --- BEGIN generated module feed sources (scaffold-owned; do not hand-edit) ---
_GENERATED_MODULE_FEED_SOURCE_DATA: tuple[dict[str, object], ...] = (
    {
        "module_key": "blog",
        "module_label": "Blog",
        "feeds": [
            {
                "ref": "recent",
                "label": "Latest posts",
                "description": "Every published post, newest first",
                "ordering": "recent"
            }
        ]
    },
    {
        "module_key": "ecom",
        "module_label": "Ecommerce",
        "feeds": [
            {
                "ref": "products",
                "label": "Products",
                "description": "Published physical goods, in the order the Pages table gives them",
                "ordering": "recent"
            },
            {
                "ref": "services",
                "label": "Services",
                "description": "Published services, in the order the Pages table gives them",
                "ordering": "recent"
            },
            {
                "ref": "events",
                "label": "Events",
                "description": "Published events, in the order the Pages table gives them",
                "ordering": "recent"
            },
            {
                "ref": "tagged",
                "label": "By tag (choose a tag)",
                "description": "Every kind of sellable carrying one tag — the only way kinds mix; empty until a tag is chosen",  # noqa: E501
                "ordering": "recent"
            }
        ]
    },
    {
        "module_key": "providers",
        "module_label": "Providers Directory",
        "feeds": [
            {
                "ref": "all",
                "label": "All providers",
                "description": "Every provider, newest first",
                "ordering": "recent"
            }
        ]
    },
)
# --- END generated module feed sources ---

_GENERATED_MODULE_FEED_SOURCES: tuple[ModuleFeedSource, ...] = tuple(
    ModuleFeedSource.model_validate(entry) for entry in _GENERATED_MODULE_FEED_SOURCE_DATA
)

# Core's own sources on this seam (BACKLOG-0513), declared by hand OUTSIDE the generated block
# so the scaffold never rewrites them: every instance has pages, so every instance offers a
# pillar's child pages. The provider and its scopes live in `core/integrations/page_children.py`
# (registered when `main.py` imports it). The key `pages` is core's; a module named `pages`
# would collide with it, and none exists.
_CORE_MODULE_FEED_SOURCE_DATA: tuple[dict[str, object], ...] = (
    {
        "module_key": "pages",
        "module_label": "Pages",
        "feeds": [
            {
                "ref": "children",
                "label": "Child pages",
                "description": "A pillar's published child pages, in page order",
                "ordering": "page_order",
            }
        ],
    },
)

_DECLARED_MODULE_FEED_SOURCES: tuple[ModuleFeedSource, ...] = (
    *(ModuleFeedSource.model_validate(entry) for entry in _CORE_MODULE_FEED_SOURCE_DATA),
    *_GENERATED_MODULE_FEED_SOURCES,
)

# The live manifest. A separate name so tests can override the declared sources
# without touching the generated block (set_module_feed_sources_for_test).
_MODULE_FEED_SOURCES: tuple[ModuleFeedSource, ...] = _DECLARED_MODULE_FEED_SOURCES

# Registered in-process providers, keyed (module_key, feed_ref).
_PROVIDERS: dict[tuple[str, str], ModuleFeedProvider] = {}

# Registered scope providers, same key. Absent = this feed offers no scopes, which is the
# default and needs no registration.
_SCOPE_PROVIDERS: dict[tuple[str, str], ModuleFeedScopeProvider] = {}


def module_feed_sources() -> list[ModuleFeedSource]:
    """The declared module feed sources (build-time manifest). `[]` when none — honest-empty."""
    return list(_MODULE_FEED_SOURCES)


def is_known_module_feed(module_key: str, feed_ref: str) -> bool:
    """True iff the build-time manifest declares `feed_ref` on installed `module_key`.

    The save-time UNKNOWN_MODULE_FEED gate (§5). Deterministic — reads the declared
    manifest, NOT the provider registry, so a declared feed whose provider has not yet
    registered still validates (it resolves to an honest `error` at data time, not a 422).
    """
    return any(
        src.module_key == module_key and any(f.ref == feed_ref for f in src.feeds)
        for src in _MODULE_FEED_SOURCES
    )


def register_module_feed_provider(
    module_key: str, feed_ref: str, provider: ModuleFeedProvider
) -> None:
    """Register a module's in-process provider for one feed_ref (module-owned; idempotent)."""
    _PROVIDERS[(module_key, feed_ref)] = provider


def get_module_feed_provider(module_key: str, feed_ref: str) -> ModuleFeedProvider | None:
    """The registered provider for (module_key, feed_ref), or None if none is registered."""
    return _PROVIDERS.get((module_key, feed_ref))


def register_module_feed_scopes(
    module_key: str, feed_ref: str, provider: ModuleFeedScopeProvider
) -> None:
    """Register the scope list a module feed offers (module-owned; idempotent, optional)."""
    _SCOPE_PROVIDERS[(module_key, feed_ref)] = provider


async def module_feed_scopes(module_key: str, feed_ref: str) -> list[ModuleFeedScope]:
    """The scopes this feed offers right now, or `[]` when it offers none.

    `[]` is the honest answer for both "this feed has no scopes" and "this feed's module
    registered none" — the selector shows only "All", which is exactly right in both cases.
    A provider that raises is NOT swallowed into `[]`: that would present a scoped feed as
    an unscoped one and quietly drop the author's ability to narrow it.
    """
    provider = _SCOPE_PROVIDERS.get((module_key, feed_ref))
    if provider is None:
        return []
    return list(await provider())


# --- Test seam (no production caller) ----------------------------------------
# The generated manifest is empty in the byte-clean baseline, so the seam's behaviour
# (discovery, dispatch, UNKNOWN_MODULE_FEED, honest-empty) is proven by registering a
# stub module's sources + provider directly — no scaffold run needed for the unit proof.


# The registries as they stood when a test first swapped the manifest — i.e. the BOOT state,
# with every vendored module's providers in it. `reset` restores THIS, not an empty dict:
# clearing wiped the boot registrations of every module imported before the test ran, so a
# module suite that ran after a reset found its own providers gone (ecom's declared-feeds
# check, red only when the blog suite ran first — 0.9.53 release gate, 2026-09-09, PQ-7).
_SNAPSHOT: (
    tuple[dict[tuple[str, str], ModuleFeedProvider], dict[tuple[str, str], ModuleFeedScopeProvider]]
    | None
) = None


def set_module_feed_sources_for_test(sources: tuple[ModuleFeedSource, ...]) -> None:
    """TEST ONLY — replace the declared manifest. Pair with reset in a fixture teardown."""
    global _MODULE_FEED_SOURCES, _SNAPSHOT
    if _SNAPSHOT is None:
        _SNAPSHOT = (dict(_PROVIDERS), dict(_SCOPE_PROVIDERS))
    _MODULE_FEED_SOURCES = sources


def reset_module_feeds_for_test() -> None:
    """TEST ONLY — restore the declared manifest and the boot-time provider registries.

    Providers a test registered on top of the boot state are dropped; the ones the vendored
    modules registered at import survive, exactly as they would in the running product.
    """
    global _MODULE_FEED_SOURCES, _SNAPSHOT
    _MODULE_FEED_SOURCES = _DECLARED_MODULE_FEED_SOURCES
    providers, scopes = _SNAPSHOT or ({}, {})
    _PROVIDERS.clear()
    _PROVIDERS.update(providers)
    _SCOPE_PROVIDERS.clear()
    _SCOPE_PROVIDERS.update(scopes)
    _SNAPSHOT = None
