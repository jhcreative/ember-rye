// The specs that DESTROY the shared admin session, named in one place (QA-05 / BACKLOG-0020).
//
// `UserSession.sub` is a primary key — one session row per user — so a spec that signs in as
// the admin SUPERSEDES the `storageState` token every other spec is carrying, and one that
// signs out DELETES it. Anything running after them holds a dead cookie, and the failure does
// not look like an auth failure: `GET /api/tags` is public, so reads keep returning 200 while
// writes 401, and a create dialog closes as though it had succeeded.
//
// Before this list existed, the suite's order was decided by something nobody could see.
// Playwright partitions tests into worker groups by their `use` options and, at `workers: 1`,
// runs one whole group before the other — and these two specs happen not to declare
// `video: "on"` while most editor specs do. So the suite passed only because the video group
// happened to run first. Adding ONE spec without `video: "on"` that sorted early flipped which
// group Playwright started with and turned **13 unrelated tests red with 401s**, reported
// against files the author had never touched. The obvious diagnosis — "my change broke auth" —
// was wrong, and chasing it cost a bisect.
//
// A `use` option must not be able to decide whether the auth tests run first. So the ordering
// is now DECLARED: these specs get their own Playwright project which `dependencies` on the
// main one, and Playwright enforces the order rather than a fixture hash implying it.
//
// KEEPING THIS LIST HONEST is `e2e-session-guard.test.ts`, a plain vitest row that scans every
// spec for the login form's `#password` field and fails if one is not listed here. That guard
// catches the CAUSE (a spec that signs in) rather than the symptom (unrelated 401s), and it
// runs in the fast unit gate instead of needing a browser to notice.
export const SESSION_DESTROYING_SPECS = [
  "kept-drafts-sign-out.spec.ts",
  "login.spec.ts",
  "sliding-session.spec.ts",
] as const;

/** The same list as a Playwright `testMatch` / `testIgnore` regex. */
export const SESSION_SPEC_PATTERN = new RegExp(
  `(${SESSION_DESTROYING_SPECS.map((f) => f.replace(/\./g, "\\.")).join("|")})$`,
);
