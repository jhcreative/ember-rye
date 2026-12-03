import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SESSION_DESTROYING_SPECS } from "../../e2e/session-specs";

// BACKLOG-0020 — the guard that fails LOUDLY when a spec would silently reorder the e2e run.
//
// The suite shares ONE admin session (`e2e/auth.setup.ts` → `storageState`), because the
// backend's `login_limiter` allows five logins per sixty seconds and a login per test once
// burned an entire CI run on 429s. `UserSession.sub` is a primary key — one session row per
// user — so any spec that SIGNS IN as that admin supersedes the shared token, and one that
// signs out deletes it. Everything after it holds a dead cookie.
//
// The specs that do this are declared in `e2e/session-specs.ts` and given their own Playwright
// project that runs last by `dependencies`. This row is what keeps that declaration true when
// the next spec is written.
//
// IT CHECKS THE CAUSE, NOT THE SYMPTOM, and that is the point. The symptom is 13 unrelated
// tests going red with 401s in files the author never touched — a failure so misleading that
// the obvious diagnosis ("my change broke auth") is wrong and costs a bisect. By the time you
// can see the symptom you need a browser, a full suite run, and an instance. The cause is one
// grep, and it runs in the fast unit gate.
//
// The signal is the login form's `#password` field, which exists on exactly one page. A spec
// that fills it is signing in.

const E2E_DIR = join(import.meta.dirname, "..", "..", "e2e");
const LOGIN_FIELD = "#password";

function specFiles(): string[] {
  return readdirSync(E2E_DIR).filter((f) => f.endsWith(".spec.ts"));
}

describe("e2e session ordering guard (BACKLOG-0020)", () => {
  it("every spec that signs in is declared as session-destroying", () => {
    const signsIn = specFiles().filter((file) =>
      readFileSync(join(E2E_DIR, file), "utf8").includes(LOGIN_FIELD),
    );
    const undeclared = signsIn.filter(
      (file) => !(SESSION_DESTROYING_SPECS as readonly string[]).includes(file),
    );
    expect(
      undeclared,
      `These specs fill the login form (${LOGIN_FIELD}) and are therefore DESTROYING the ` +
        `shared admin session, but are not listed in e2e/session-specs.ts:\n` +
        `  ${undeclared.join("\n  ")}\n\n` +
        `Everything that runs after them will hold a dead cookie — and it will not look like ` +
        `an auth failure, because public GETs keep returning 200 while writes 401. Add them ` +
        `to SESSION_DESTROYING_SPECS so Playwright runs them last by declaration.`,
    ).toEqual([]);
  });

  it("every declared session spec exists — the list does not rot", () => {
    // A stale entry is not harmless: it makes the `chromium-session` project's `testMatch`
    // name a file that is not there, so the ordering guarantee quietly covers nothing. Same
    // reasoning that made `section-editor`'s dangling ROUND_TRIP_SLUG worth deleting (QA-04).
    const present = specFiles();
    const missing = (SESSION_DESTROYING_SPECS as readonly string[]).filter(
      (f) => !present.includes(f),
    );
    expect(
      missing,
      `e2e/session-specs.ts names spec files that no longer exist: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("the declared specs really do sign in — the list is not over-broad either", () => {
    // The inverse of the first row. A spec parked in this list "to be safe" is moved out of
    // the main project for no reason, and the list stops meaning what it says it means.
    const notSigningIn = (SESSION_DESTROYING_SPECS as readonly string[]).filter(
      (file) => !readFileSync(join(E2E_DIR, file), "utf8").includes(LOGIN_FIELD),
    );
    expect(
      notSigningIn,
      `Declared session-destroying but never fills ${LOGIN_FIELD}: ${notSigningIn.join(", ")}`,
    ).toEqual([]);
  });
});
