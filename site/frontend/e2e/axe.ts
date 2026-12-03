// Reusable axe-core accessibility net for the e2e suite (Angela's 3A decision —
// automate the WCAG-AA portion of the a11y ACs that were previously a manual probe).
//
// WHAT THIS IS — AND IS NOT (read before relying on it):
//   axe is a NET, not a guarantee. It catches a well-defined slice of WCAG 2.2 AA:
//     • colour-contrast failures (the measured fg/bg ratio probe — replaces the
//       "eyeball the contrast" manual item),
//     • ARIA misuse, missing/duplicate landmark + role/name/value defects,
//     • and any rule axe rates `serious`/`critical`.
//   It DOES NOT exercise keyboard operability, focus order, or focus-trap behaviour —
//   those stay in the keyboard-parity e2e (PQ-10) and the focus-trace assertions.
//   Passing axe means "no machine-detectable AA violation in the scanned region",
//   never "this surface is accessible". Treat a green axe run as ONE piece of the
//   DOD-7 evidence for an a11y AC, alongside the keyboard/focus specs — not a
//   replacement for them.
//
// Scope to the WCAG 2.2 A + AA rule tags only (PQ-6 is the AA floor). We do not
// gate on best-practice/experimental rules — they are advisory, not the policy bar,
// and folding them in would make the net noisy and the failures dishonest.
//
// ONE NAMED EXCEPTION, public pages only (BACKLOG-0318, Cesar · Jen 2026-10-02):
// `aria-allowed-role` (best-practice, "minor") is what Lighthouse's accessibility score
// weighs and our AA net could not see — a role="button" on every gallery <figure> shipped
// to every site for that reason. A scan opted in with `{ publicPage: true }` runs it and
// HARD-FAILS on it whatever its impact, so it cannot come back unseen.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import type { Result } from "axe-core";

// The WCAG 2.2 A/AA rule tags axe ships (PQ-6 is WCAG 2.2 AA; BACKLOG-0552). This is the floor,
// nothing above it. axe ships no `wcag22a` tag; `wcag22aa` carries 2.5.8 Target Size.
export const WCAG_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] as const;

export const PUBLIC_PAGE_EXTRA_RULES = ["aria-allowed-role"] as const;

export interface AxeScanOptions {
  /** A visitor-facing page: also run {@link PUBLIC_PAGE_EXTRA_RULES}, gated at any impact. */
  publicPage?: boolean;
}

/**
 * Wait for running CSS animations/transitions in the scanned region to finish.
 *
 * WHY THIS IS NOT OPTIONAL, and how we know (BACKLOG-0018, 2026-08-06): the first run of
 * the restored Image-block scan failed with two `serious` colour-contrast violations —
 * the "Replace" util link and the "+Panel" label at 2.21:1 and 2.3:1 against a 4.5:1
 * requirement, foreground measured as `#78ace1`. Both are `#0066cc` at rest, which
 * passes comfortably. `#78ace1` is that blue composited at roughly half alpha over the
 * editor's light surface — axe had sampled them PART-WAY THROUGH the 320ms
 * `tlr-block-enter` entrance fade that `.tlr-blockstack-item[data-just-added]` runs.
 *
 * So the failure was real, reproducible, and about the test rather than the product. It
 * is worth fixing HERE rather than in the spec, twice: any surface with an entrance
 * animation would flake the same way, and a flaky a11y scan is one that gets quarantined
 * — which is precisely how the coverage this ticket restores was lost in the first place.
 *
 * You cannot measure the contrast of a surface that is still moving.
 *
 * WHAT "IN ITS SCOPE" MEANS (BACKLOG-0459, 2026-10-22): the v1.1.3 Tier 3 read an unselected
 * Segmented label at `#747475` (4.36:1), a colour no token produces: the Segmented animates
 * `color` over `$tlr-motion-base`, and axe sampled it between two states. The wait as first
 * written had three holes, each closed here:
 *
 *   1. It waited on `region`'s FIRST match only. A region that matches several elements (two code
 *      block editors on one page) left the others moving. Every match is waited on now.
 *   2. It read `el.getAnimations({ subtree: true })`, which holds only the region and what is
 *      inside it. A transition on an ANCESTOR (the block's entrance fade on
 *      `.tlr-blockstack-item`, a background behind the label) changes the composited colours axe
 *      measures just as much. It now takes `document.getAnimations()` and keeps every animation
 *      whose target is inside a region element OR contains one.
 *   3. It looked once, right after the action. A transition starts on the style change AFTER a
 *      click's handler runs, and one finishing can start the next (a selection gliding in, then
 *      its focus ring). So it waits two animation frames first, then repeats the look until a
 *      look finds nothing running.
 *
 * Infinite animations (spinners, pulses) are skipped — their `finished` promise never
 * resolves, and waiting on one would hang the scan rather than steady it. The whole wait
 * is bounded (`SETTLE_BOUND_MS`), so a stuck animation costs that long, not a timeout.
 * Reduced motion is untouched (AC-3): the fix is in the measurement, not in removing the glide.
 */
const SETTLE_BOUND_MS = 1500;

async function settleAnimations(page: Page, region?: string): Promise<void> {
  // BACKLOG-0462 AC-4: the bound used to win in silence, a paused animation (which never
  // finishes on its own) always cost the whole bound, and the in-page loop ran on after the
  // Node side had given up. Now paused and idle animations are not waited for, a lost race says
  // so, and the loss stops the loop through a flag on `window`.
  const STOP = "__tlrSettleStop";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<"bound">((r) => {
    timer = setTimeout(() => r("bound"), SETTLE_BOUND_MS);
  });
  const settled = page.evaluate(
    async ({ selector, stop }) => {
      const flags = window as unknown as Record<string, boolean>;
      flags[stop] = false;
      const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
      const scopes = [...document.querySelectorAll(selector)];
      const inScope = (a: Animation) => {
        const target = (a.effect as KeyframeEffect | null)?.target;
        if (!target) return false;
        return scopes.some((s) => s.contains(target) || target.contains(s));
      };
      const finite = (a: Animation) =>
        Number.isFinite(a.effect?.getComputedTiming().iterations ?? Infinity);
      // Only a RUNNING animation will finish by waiting: paused and idle ones never do.
      const running = () =>
        document
          .getAnimations()
          .filter((a) => a.playState === "running" && finite(a) && inScope(a));
      while (!flags[stop]) {
        await frame();
        await frame();
        const now = running();
        if (now.length === 0) return "settled" as const;
        // `.catch()` per animation: one cancelled mid-flight rejects, and a rejection here
        // means "it stopped", which is exactly the state we were waiting for. The stop flag is
        // polled each frame, so a lost race ends the loop within a frame, not at the animation's end.
        await Promise.race([
          Promise.all(now.map((a) => a.finished.catch(() => undefined))),
          new Promise<void>((r) => {
            const poll = () => (flags[stop] ? r() : requestAnimationFrame(poll));
            requestAnimationFrame(poll);
          }),
        ]);
      }
      return "stopped" as const;
    },
    { selector: region ?? "body", stop: STOP },
  );
  const outcome = await Promise.race([settled, bound]);
  clearTimeout(timer);
  if (outcome === "bound") {
    console.warn(
      `axe: animations in ${region ?? "body"} still running after ${SETTLE_BOUND_MS} ms; scanning anyway`,
    );
    await page
      .evaluate((stop) => {
        (window as unknown as Record<string, boolean>)[stop] = true;
      }, STOP)
      .catch(() => undefined);
    await settled.catch(() => undefined);
  }
}

export interface AxeScanResult {
  /** Every WCAG 2.2 A/AA violation axe found in the scanned region. */
  violations: Result[];
  /** Just the serious/critical ones — the set we hard-fail on. */
  blocking: Result[];
}

/**
 * Run axe over a page (or a CSS region of it) at the WCAG 2.2 A/AA rule set and
 * return the violations for honest reporting. Does NOT assert — callers decide the
 * bar via {@link expectNoSeriousA11yViolations}, so a spec can also log/inspect the
 * full list (Tufte: show the data, don't just throw a boolean).
 *
 * @param page    the Playwright page under test
 * @param region  optional CSS selector to scope the scan (e.g. the editor surface);
 *                omit to scan the whole document.
 */
export async function runAxe(
  page: Page,
  region?: string,
  opts: AxeScanOptions = {},
): Promise<AxeScanResult> {
  // A region selector that matches NOTHING scans nothing, finds nothing, and passes —
  // the loudest kind of false green, because the spec reads as though a surface were
  // covered when the surface was never there (a renamed class, a control that failed
  // to mount, a test that scanned before its await settled). Every restored scan in
  // BACKLOG-0018 depends on this check to mean anything at all: "a green result whose
  // precondition was absent is not a result."
  if (region) {
    const count = await page.locator(region).count();
    expect(
      count,
      `axe was asked to scan "${region}" and it matched NOTHING on this page. ` +
        `The scan would have passed by having nothing to fail on. Fix the selector ` +
        `or the setup that should have mounted it — do not delete the assertion.`,
    ).toBeGreaterThan(0);
  }

  await settleAnimations(page, region);

  const extra: readonly string[] = opts.publicPage ? PUBLIC_PAGE_EXTRA_RULES : [];
  // `options()` replaces the whole options object, so it goes first and `withTags` adds
  // `runOnly` to it. axe lets an explicit `rules[id].enabled` override the tag filter.
  let builder = new AxeBuilder({ page })
    .options({ rules: Object.fromEntries(extra.map((id) => [id, { enabled: true }])) })
    .withTags([...WCAG_AA_TAGS]);
  if (region) builder = builder.include(region);
  const results = await builder.analyze();
  const violations = results.violations;
  const blocking = violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical" || extra.includes(v.id),
  );
  return { violations, blocking };
}

/**
 * The assertion the a11y specs use: scan the region and FAIL on any
 * serious/critical WCAG 2.2 AA violation. On failure the error names the exact
 * rule ids and the offending DOM targets, so a regression points at the element —
 * not "axe found something" (the meticulous-record principle, DOD-7).
 *
 * Returns the full result so a passing spec can still inspect the (non-blocking)
 * violations if it wants to record them.
 */
export async function expectNoSeriousA11yViolations(
  page: Page,
  region?: string,
  opts: AxeScanOptions = {},
): Promise<AxeScanResult> {
  const result = await runAxe(page, region, opts);
  expect(result.blocking, formatViolations(result.blocking, region)).toEqual(
    [],
  );
  return result;
}

/** Human-readable failure message — rule id, impact, and the failing DOM targets. */
function formatViolations(violations: Result[], region?: string): string {
  if (violations.length === 0)
    return "no serious/critical WCAG 2.2 AA violations";
  const where = region ? ` in "${region}"` : "";
  const lines = violations.map((v) => {
    const targets = v.nodes.map((n) => n.target.join(" ")).join(", ");
    return `  • [${v.impact}] ${v.id} — ${v.help}\n    at: ${targets}`;
  });
  return `axe found ${violations.length} serious/critical WCAG 2.2 AA violation(s)${where}:\n${lines.join("\n")}`;
}
