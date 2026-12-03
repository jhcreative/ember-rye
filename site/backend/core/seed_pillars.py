"""Seed-pillar registry (BLOG-01, ADR-0039 §1) — the boot-time "a module claims a pillar" seam.

A core-generic hook, sibling of `core/integrations/tag_syndication.py` and `module_feeds`.
An installed module registers ONE `SeedPillar` — enough to insert a `page_mode='module'`
pillar page — and the boot step `core.bootstrap.ensure_seed_pillars` reads the registry and
idempotently inserts any pillar that isn't present yet. Registration is a side-effect of
importing the vendored module backend (the module owns its declaration), the same idiom
`tag_syndication` / `module_feeds` use.

Why a `no-table` module (ADR-0040) seeds at BOOT, not via a migration: a no-table module
ships no `migrations/` (that is the whole point of the kind — ADR-0039). So its one piece of
persistent state — the `/blog` pillar — is seeded the way the bootstrap agency user is
(`core.bootstrap.ensure_bootstrap_user`): idempotent insert-if-absent at startup, before the
app accepts traffic. The pillar is a normal CORE `pages` row (ADR-0010 — one page model); the
module contributes only the *fact that it should exist*, not a table.

Core names nothing blog-specific: `SeedPillar` carries a `module_key`, and the blog module is
what registers `SeedPillar(module_key="blog", …)`. A non-blog instance registers nothing, so
the registry is empty and `ensure_seed_pillars` is a no-op — no `/blog`, byte-clean.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class SeedPillar:
    """A module's declared pillar page — enough to insert a `page_mode='module'` core pillar.

    Frozen (immutable): a registered declaration is a constant, not mutable state. The boot
    step reads these fields to build the `pages` row; it does NOT mutate the declaration.

    Fields:
      module_key — the installed module that mounts this pillar (ADR-0029 `page_mode='module'`,
                   `module_key=<this>`). Also the registry key (one pillar per module, mirroring
                   the one-provider-per-module shape of `tag_syndication`).
      slug       — the pillar's top-level slug and public route (`/blog`). The idempotent insert
                   skips when a top-level page has this slug OR already mounts `module_key`
                   (a renamed pillar is still the pillar, v1.1.6 review B-1).
      title      — the pillar's page title (menu label + `<title>`), e.g. "Blog".
      nav_area   — which nav the pillar lives in. `header` COUNTS against MAX_PILLARS and stays
                   the dataclass default, because a module that IS the site's business (providers)
                   belongs in the header. `footer` does not count, and is the right answer for a
                   module that is a utility destination (blog).

                   **This field is a per-module decision, not a constant.** It read "the only
                   sensible value for a module pillar … a module pillar is a header pillar by
                   design — John's 'modules take a header pillar spot', ADR-0039" until
                   2026-08-08, when that rule met a real client sitemap and lost: header pillars
                   are capped at five, blog was silently spending one, and four content pillars +
                   providers + blog is six. Bloom's ACCEPTED sitemap lost a whole pillar and its
                   five children at seed time. Reversed for blog by ADR-0074 (BACKLOG-0045); the
                   default is unchanged, so every other module keeps the old behaviour until it
                   makes the same argument.
      status     — publication state at seed time. Defaults to `draft` — a brand-new module
                   pillar with no content is born draft exactly like every other new page
                   (models/pages.py: the app-wide create default; only `home` is special-cased
                   published). The operator publishes it when there is something to show; while
                   it is draft it is absent from the public nav AND — load-bearing — a draft
                   parent means none of its children syndicate or surface (ADR-0039's draft-
                   parent obligation), the safe default before the operator says go.
    """

    module_key: str
    slug: str
    title: str
    nav_area: str = "header"
    status: str = "draft"


# Registered declarations, keyed by module_key (idempotent — re-registration by the same
# module on a re-import replaces, never duplicates). Exact idiom as `tag_syndication._PROVIDERS`.
_SEED_PILLARS: dict[str, SeedPillar] = {}


def register_seed_pillar(pillar: SeedPillar) -> None:
    """Register a module's seed pillar (module-owned; idempotent by module_key).

    Called as a boot-time import side-effect from the vendored module backend (e.g.
    `modules/blog/backend/seed.py`). Re-registering the same module_key replaces the prior
    declaration rather than duplicating it, so importing the module twice is harmless.
    """
    _SEED_PILLARS[pillar.module_key] = pillar


def seed_pillars() -> list[SeedPillar]:
    """Every registered seed pillar — `ensure_seed_pillars` iterates this at boot.

    Empty on a no-module instance (nothing registered), which is exactly what makes a
    Blog-absent scaffold seed no `/blog` (byte-clean boot, BLOG-01 AC).
    """
    return list(_SEED_PILLARS.values())


# --- Test seam (no production caller) ----------------------------------------
# Core tests register a stub via set_...; a fixture snapshots the live map and restores it on
# teardown so a module's boot registration is never clobbered across tests. Mirrors
# `tag_syndication.snapshot_/set_..._for_test` exactly (PQ-4 — one idiom, both seams).


def set_seed_pillars_for_test(pillars: dict[str, SeedPillar]) -> None:
    """TEST ONLY — replace the registered pillar map. Pair with a snapshot/restore."""
    global _SEED_PILLARS
    _SEED_PILLARS = dict(pillars)


def snapshot_seed_pillars() -> dict[str, SeedPillar]:
    """TEST ONLY — a copy of the current pillar map (to restore after a test override)."""
    return dict(_SEED_PILLARS)
