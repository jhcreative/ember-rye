/**
 * The rule's own tests (BACKLOG-0137).
 *
 * WHY THESE EXIST. The argument for a rule over an eighth hand-fix is that a check does not
 * forget. A check nobody tested forgets silently — it can be narrowed to nothing by a later
 * edit and keep reporting zero, which reads exactly like success. The two `valid` cases below
 * are the ones that matter most: they pin that this rule stays SILENT where it cannot prove a
 * problem, because a rule with false positives collects `eslint-disable` comments and then
 * stops being read (ADR-0071's failure mode, and BACKLOG-0116's).
 */
import { RuleTester } from "eslint";
import { describe, it } from "vitest";

import rule from "./require-fetch-timeout.js";

// ESLint's RuleTester drives its own assertions; wire it to vitest so `npx vitest run`
// covers it alongside everything else rather than needing a second runner.
RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2024, sourceType: "module" },
});

tester.run("require-fetch-timeout", rule, {
  valid: [
    // The shape this codebase actually uses.
    { code: `await fetch(url, { signal: AbortSignal.timeout(1500) });` },
    // Quoted key — same property, different syntax.
    { code: `await fetch(url, { "signal": ctrl.signal });` },
    // signal alongside other options, in either order.
    { code: `await fetch(url, { headers: h, signal: s });` },
    { code: `await fetch(url, { signal: s, method: "POST" });` },

    // OPAQUE OPTIONS ARE NOT REPORTED. A signal could be in there and this rule cannot see
    // it. Guessing would make the rule wrong about real code, which is how a rule dies.
    { code: `await fetch(url, opts);` },
    { code: `await fetch(url, { ...opts });` },
    { code: `await fetch(url, { ...base, headers: h });` },
    { code: `await fetch(url, makeOptions());` },

    // Not the global fetch. A method that happens to be named `fetch` on someone's object is
    // not a network call this rule knows anything about.
    { code: `await client.fetch(url);` },
    { code: `await this.fetch(url);` },

    // Not a fetch at all.
    { code: `await get(url);` },

    // BACKLOG-0257 — the request's signal COMBINED with a bound is the fix, not the defect.
    { code: `await fetch(url, { signal: boundedBy(request.signal, 10000) });` },
    // Another object's `.signal` could be a controller with its own timer; not provable.
    { code: `await fetch(url, { signal: ctrl.signal });` },
  ],

  invalid: [
    // The bare call — the exact shape of every one of the ten sites 0108 and 0137 fixed.
    { code: `await fetch(url);`, errors: [{ messageId: "missing" }] },
    // Options present, no signal. This is the one review keeps missing, because the call
    // LOOKS configured.
    { code: `await fetch(url, { headers: h });`, errors: [{ messageId: "missing" }] },
    { code: `await fetch(url, {});`, errors: [{ messageId: "missing" }] },
    // A computed key cannot be read as `signal`, so it does not count as one.
    { code: `await fetch(url, { [k]: v });`, errors: [{ messageId: "missing" }] },
    // Explicitly-qualified global.
    { code: `await globalThis.fetch(url);`, errors: [{ messageId: "missing" }] },
    // Not awaited is the same defect — the hang is in the promise, not the await.
    { code: `fetch(url).then(r => r.json());`, errors: [{ messageId: "missing" }] },
    // BACKLOG-0257 — `request.signal` alone aborts on the browser's say-so, never the
    // backend's. Six workbench loaders passed this rule that way and were still unbounded.
    {
      code: `await fetch(url, { headers: h, signal: request.signal });`,
      errors: [{ messageId: "requestSignalOnly" }],
    },
  ],
});
