// The autofill defect, pinned. See `form-dom-reconcile.ts` for the full argument.
//
// The failure this prevents, in one line: the login box showed one password and the
// request carried another, because a password manager writes to the DOM and this form
// engine submits React state.

import { describe, expect, it } from "vitest";

import { reconcileStringFields } from "./form-dom-reconcile";

/** `FormData`-shaped entries, without needing a DOM. */
function entries(pairs: Record<string, string | { name: string }>) {
  return Object.entries(pairs) as ReadonlyArray<readonly [string, string | { name: string }]>;
}

describe("reconcileStringFields", () => {
  it("takes the field's real value when the DOM disagrees with state — the autofill case", () => {
    // React captured a stale password; the password manager put the real one in the box.
    const state = { email: "create@johnhiemstra.com", password: "stale-from-earlier" };
    const out = reconcileStringFields(state, entries({ ...state, password: "what-is-on-screen" }));
    expect(out.password).toBe("what-is-on-screen");
    expect(out.email).toBe("create@johnhiemstra.com");
  });

  it("handles the emptier version of the same bug: state never saw the autofill at all", () => {
    // A controlled input whose `onChange` never fired leaves state at "". Submitting that
    // sends an empty password to an endpoint that answers 'Invalid email or password'.
    const out = reconcileStringFields(
      { email: "", password: "" },
      entries({ email: "a@b.test", password: "filled-by-the-manager" }),
    );
    expect(out).toEqual({ email: "a@b.test", password: "filled-by-the-manager" });
  });

  it("returns the SAME object when nothing differs, so a no-op cannot cause a re-render", () => {
    const state = { email: "a@b.test", password: "typed" };
    expect(reconcileStringFields(state, entries(state))).toBe(state);
  });

  it("leaves a field the form does not carry exactly as state has it", () => {
    // `next` is submitted alongside the credentials but is not an input — it must survive.
    const state = { email: "a@b.test", password: "typed", next: "/workbench" };
    const out = reconcileStringFields(state, entries({ email: "a@b.test", password: "typed" }));
    expect(out.next).toBe("/workbench");
  });

  it("NEVER touches a non-string field — a fieldArray must not become '[object Object]'", () => {
    // The scoping that keeps this fix from being a worse bug than the one it fixes. A blind
    // merge would flatten these into strings and silently destroy authored content.
    const state = {
      title: "Page",
      count: 3,
      galleries: [{ id: "g1", items: [{ media_id: "m1", alt: "a" }] }],
      meta: { nested: true },
    };
    const out = reconcileStringFields(
      state,
      entries({ title: "Page", count: "999", galleries: "[object Object]", meta: "x" }),
    );
    expect(out.count).toBe(3);
    expect(out.galleries).toEqual([{ id: "g1", items: [{ media_id: "m1", alt: "a" }] }]);
    expect(out.meta).toEqual({ nested: true });
    expect(out).toBe(state); // nothing string-typed differed, so no copy was made
  });

  it("ignores a File — an upload has no business overwriting a string field", () => {
    const state = { title: "Keep me" };
    const out = reconcileStringFields(state, entries({ title: { name: "photo.jpg" } }));
    expect(out.title).toBe("Keep me");
  });

  it("accepts an empty field clearing a value — the user really did delete it", () => {
    // The mirror of the autofill case: state is stale HIGH, the DOM is empty because the
    // person cleared it. The DOM is still the truth.
    const out = reconcileStringFields({ note: "old text" }, entries({ note: "" }));
    expect(out.note).toBe("");
  });
});

describe("the credential routes surface a throttle honestly", () => {
  // `login_limiter` is 5-per-60s per IP. Collapsing its 429 into the credential message
  // told a user with the CORRECT password that it was wrong, so they retried, which
  // re-tripped the limiter, which said it again. Measured live: attempts 1-3 were 401,
  // 4-7 were 429, and the screen said "Invalid email or password" for all seven.
  //
  // A source assertion because these are route actions and this tree has no route-test
  // tooling — the same shape as the credential-relay guard in api.server.test.ts.
  const ROUTES = ["login.tsx", "forgot-password.tsx", "reset-password.tsx"];

  it.each(ROUTES)("%s branches on 429 before its generic failure message", async (route) => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(fileURLToPath(new URL(`../routes/${route}`, import.meta.url)), "utf8");
    expect(src).toMatch(/res\.status === 429/);
    // and it must say something about waiting, not something about credentials
    expect(src).toMatch(/Too many attempts/);
  });
});

describe("the form engine actually WIRES this in", () => {
  // Fault injection found this gap: replacing `reconcileWithDom(...)` with plain `values`
  // inside useForm still typechecks and still passes every test above, because the tests
  // exercise the pure rule and not its use. A rule nothing calls is the shape this repo
  // keeps paying for (BACKLOG-0081/0082) — so the call site is asserted too.
  //
  // There is no jsdom or hook-testing tooling in this tree, hence source, not behaviour.
  it("useForm reconciles with the DOM at submit, and validates the reconciled values", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(
      fileURLToPath(new URL("../components/forms/useForm.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toContain("reconcileStringFields");
    // the submitted object must come from the reconciliation, not from raw state
    expect(src).toMatch(/const submitted = reconcileWithDom\(/);
    // and the validators must run on it — an autofilled field failing `required()` was
    // half the original defect
    expect(src).toMatch(/runValidators\(submitted,/);
    expect(src).toMatch(/onValid\(submitted\)/);
  });
});
