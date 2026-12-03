// Reserved slugs and slug shape validation — frontend single source of truth.
//
// Must mirror templates/backend/core/pages.py::RESERVED_SLUGS and SLUG_REGEX
// exactly. If the backend list changes, this file changes in the same PR.
//
// Used for client-side slug validation (AC-CMS04a.07). The server validates
// again at the API layer — both sides check, neither trusts the other alone.

export const RESERVED_SLUGS = new Set([
  'home',
  // The admin surface. (This list said `editor` here, the route's old name, which was retired
  // in BACKLOG-0249; the backend always said `workbench`. BACKLOG-0292's parity test found it.)
  'workbench',
  'ops',
  'api',
  'login',
  'logout',
  // Self-serve password reset (ADR-0026/0027) — top-level, not under /workbench
  // (must be reachable while logged out).
  'forgot-password',
  'reset-password',
  'assets',
  'static',
  // Mirror the backend's `tag` (the /tag/{slug} hub) and `search`.
  'tag',
  'search',
  // Editor tab names live at /workbench/<name>; a page with one of these slugs would
  // be unreachable (its /workbench/<slug> is shadowed by the tab route). Reserve them.
  'site',
  'users',
  'tags',
  // BACKLOG-0265 — the Traffic tab lives at /workbench/analytics (the ticket's route name; the
  // tab's LABEL is "Traffic"). Mirrored in core/pages.py in the same change.
  'analytics',
  // ADR-0105 — the Workbench's Content and Audience sections (/workbench/content,
  // /workbench/audience). Mirrored in core/pages.py in the same change.
  'content',
  'audience',
  // BACKLOG-0292 — every other literal first segment under /workbench (three moved addresses
  // that still redirect, two live routes). Mirrored in core/pages.py in the same change.
  'site-feeds',
  'site-galleries',
  'site-documents',
  'commerce',
  'alterations',
]);

export const SLUG_REGEX = /^[a-z0-9][a-z0-9-]*$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug);
}

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug);
}

// Returns an error message string, or null if the slug is acceptable.
export function slugError(slug: string): string | null {
  if (!isValidSlug(slug)) {
    return 'Slug must start with a letter or number and contain only lowercase letters, numbers, and hyphens.';
  }
  if (isReservedSlug(slug)) {
    return `'${slug}' is reserved by the framework. Choose a different slug.`;
  }
  return null;
}

// Suggest a slug from a title string.
export function titleToSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    // The cut can land on a hyphen; the server trims it (core/pages.py title_to_slug), and the
    // address the editor promises must be the one published.
    .replace(/-+$/, '');
}
