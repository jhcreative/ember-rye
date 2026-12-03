"""Page-domain primitives — reserved-slug list and slug-shape regex.

This module is the single source of truth for two rules the API and the
schema validator both need to honor:

  - The set of reserved slugs that cannot be created via POST /api/pages.
  - The shape of a valid slug (`^[a-z0-9][a-z0-9-]*$`).

Both rules are imported by the Pydantic schema (so 422 fires before any DB
hit on a bad slug) AND by the router/service layer (so the same rule is
re-applied at the persistence boundary — defense in depth against a future
schema bypass). Per Fowler's DRY: the definition lives once, in this file,
and downstream uses are imports — not re-typings.

Pedagogical: every reserved slug has a one-sentence justification below.
A reader who is wondering "why is `assets` reserved?" should not have to
grep the codebase to find out.
"""

from __future__ import annotations

import re
from typing import Final

# ---- Slug shape -------------------------------------------------------------

# Lowercase alphanumerics plus hyphens, must start with an alphanumeric.
# No leading hyphen (avoids URL ambiguity with CLI flags / param syntax),
# no underscores (URL convention favors hyphens), no uppercase (case-folding
# routers are surprising; we choose to be unambiguously lowercase). This
# matches the spec at PRD §5.2A and the Wordpress-default-style slug shape.
SLUG_REGEX: Final[str] = r"^[a-z0-9][a-z0-9-]*$"
SLUG_PATTERN: Final[re.Pattern[str]] = re.compile(SLUG_REGEX)


# ---- Reserved slugs ---------------------------------------------------------
#
# Each entry below is reserved for a *structural* reason — the slug names a
# route the framework already owns or a path the admin must not be able to
# shadow with user-authored content. A future addition to this list belongs
# here only if the same standard applies: the slug names a framework-owned
# route or a path whose collision would compromise the gate.
#
# The list is frozen at type level (`frozenset`) so a downstream caller cannot
# mutate it by accident. Add new reserved slugs by editing this constant in
# place and re-running the tests — `test_pages.py::test_create_rejects_reserved`
# parametrizes over this exact set.

RESERVED_SLUGS: Final[frozenset[str]] = frozenset(
    {
        # `home` is the bootstrap row seeded by the migration. It is is_home=true
        # and the partial unique index guarantees exactly one such row exists.
        # Allowing a *non-home* page with slug='home' would let an admin shadow
        # the home page by URL while the home flag still pointed elsewhere — a
        # category of bug the seed migration cannot prevent on its own.
        "home",
        # `workbench` is the admin authoring surface (S2-CMS-04a/b). A user-created
        # page at /workbench would either collide with the admin route or — worse —
        # be shadowed silently if SvelteKit's static-route precedence picks the
        # admin route first, leaving an admin-authored page that is unreachable
        # but still consuming a database row and a slot in the menu.
        "workbench",
        # `ops` is the agency-only operational surface (S2-CMS-05 scaffolds the
        # stub). Same shadowing concern as `workbench`. Both are admin-only routes
        # that the router framework owns.
        "ops",
        # `api` is this backend's URL prefix. A user page at /api would be
        # shadowed by SvelteKit's reverse-proxy of /api/* to the backend, but
        # the page record would still exist and pollute the menu and the list
        # endpoint. Cleanest to reject at create time.
        "api",
        # `login` and `logout` are the auth gate's URL surface (AUTH-min). A
        # user-created page at /login would either be shadowed by the SvelteKit
        # auth route or — if a future routing change reverses precedence —
        # would shadow the auth route itself, which is the gate the rest of the
        # admin surface depends on. Reserved to keep the gate immutable from
        # the content side.
        "login",
        "logout",
        # `forgot-password` and `reset-password` are the self-serve password-
        # reset surface (ADR-0026/0027) — top-level, NOT under `/workbench`,
        # deliberately (they must be reachable while logged out). Same
        # shadowing concern as `login`/`logout`: a user-authored page here
        # would collide with, or be shadowed by, the reset flow.
        "forgot-password",
        "reset-password",
        # `assets` and `static` are the conventional URL prefixes for static
        # files served by Caddy (and, in dev, by Vite). A user-authored page at
        # either path could shadow a real asset request and break the site for
        # the duration of the misconfiguration. Reserved to keep the static
        # serving surface uncontested.
        "assets",
        "static",
        # `tag` is the prefix for the system-generated tag-hub landing pages
        # (`/tag/{slug}`, ADR-0010 / UPM-06). Reserved here (in UPM-01, before
        # the hub route exists) so a user-authored top-level page can never
        # shadow or collide with the hub namespace. Same structural reason as
        # `api`/`editor`: the framework owns this route prefix.
        "tag",
        # `search` is the full-text search results route (`/search?q=`, UPM-05).
        # Reserved so a user-authored top-level page cannot shadow it. Framework-
        # owned route, same rationale as `tag`.
        "search",
        # Editor tab names — the admin Editor surface tabs at `/workbench/<name>`
        # (Site / Users / Tags). A page slugged one of these would have its
        # editor route `/workbench/<slug>` shadowed by the tab, leaving it
        # uneditable. Reserve so the collision can't be created.
        "site",
        "users",
        "tags",
        # BACKLOG-0265 — the Traffic tab (`/workbench/analytics`). Same editor-tab shadowing
        # rationale as the three above; mirrored in frontend-react/app/lib/reserved-slugs.ts.
        "analytics",
        # ADR-0105 — the Workbench's Content and Audience sections (`/workbench/content`,
        # `/workbench/audience`). Same shadowing rationale; mirrored in reserved-slugs.ts.
        "content",
        "audience",
        # BACKLOG-0292 — every other literal first segment under /workbench. `site-feeds`,
        # `site-galleries` and `site-documents` are the moved addresses (workbench.moved.tsx
        # still answers them with a 301); `commerce` and `alterations` are live routes. A page
        # slugged any of them had its editor at /workbench/<slug> shadowed. The frontend mirror
        # is held to this set by tests/test_reserved_slugs_parity.py.
        "site-feeds",
        "site-galleries",
        "site-documents",
        "commerce",
        "alterations",
    }
)


def is_reserved_slug(slug: str) -> bool:
    """Return True iff `slug` is in the reserved set.

    Case is significant — slugs are lowercased by the schema before this
    check is applied, so the comparison is exact-match against
    `RESERVED_SLUGS`. A future change that introduces case-folding here
    must update both the schema and `RESERVED_SLUGS` definition together.
    """
    return slug in RESERVED_SLUGS


# BACKLOG-0253 — the slug `+Post` generates before a title exists
# (`modules/blog/frontend-react/blog-api.ts`: `untitled-post-<6 base36>`). A slug of this
# shape has never been chosen by anyone, so it is the one slug the server may replace.
GENERATED_POST_SLUG: Final[re.Pattern[str]] = re.compile(r"^untitled-post-[a-z0-9]{1,12}$")


def is_generated_post_slug(slug: str) -> bool:
    """True iff `slug` is still the placeholder `+Post` generated, i.e. no author chose it."""
    return GENERATED_POST_SLUG.match(slug) is not None


def title_to_slug(title: str) -> str:
    """The server twin of `titleToSlug` (frontend `lib/reserved-slugs.ts`): lowercase,
    every run of anything outside [a-z0-9] becomes one hyphen, edges trimmed, 64 chars.
    The two must agree, or the address the editor promises is not the one published."""
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    return slug[:64].rstrip("-")


def is_valid_slug(slug: str) -> bool:
    """Return True iff `slug` matches `SLUG_REGEX`.

    Pure shape check — does not consult the reserved list. The router
    runs both checks in sequence (shape first, reserved second) so a
    422 message tells the operator *which* rule the slug violated.
    """
    return SLUG_PATTERN.match(slug) is not None


# ---- Default home composition -----------------------------------------------
#
# AC-CMS01.02 requires the migration to seed the home row with body fields
# populated by Jony's approved composition. That composition is a Nathan/Jony
# coordination point and is NOT load-bearing for CMS-01's data layer — the
# seed exists so the public site renders something on first deploy, but the
# real composition lands when CMS-02 (chrome) and CMS-03 (renderer) compose
# against it. Per the story's note: "use a placeholder composition for now —
# coordinate with Nathan/Jony for the real one if needed; do NOT block on it;
# mark the placeholder explicitly."
#
# These constants are deliberately minimal — a heading and a paragraph in the
# HTML buffer, an empty JS buffer, and an empty SCSS buffer. The placeholder
# status is documented in the migration's seed step and in the story.

DEFAULT_HOME_HTML: Final[str] = (
    "<!-- placeholder home composition — replaced by Jony's approved markup. -->\n"
    "<section>\n"
    "  <p>This is the seeded home page. Edit it through /workbench.</p>\n"
    "</section>\n"
)
"""Placeholder home HTML body. Replaced when Jony's composition lands."""

DEFAULT_HOME_JS: Final[str] = ""
"""Placeholder home JS buffer. Empty until a page-specific behavior is needed."""

DEFAULT_HOME_SCSS: Final[str] = ""
"""Placeholder home SCSS buffer. Empty until a page-specific style is needed."""
