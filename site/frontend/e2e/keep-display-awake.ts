// Global setup: hold the Mac's display awake for as long as this Playwright run lives.
//
// WHAT FAILED WITHOUT IT (v0.9.98 Tier 3, 2026-09-29, overnight). The cold full run gave
// 314 passed · 1 failed · 54 did not run, three times out of three, always the same way:
// `[webkit-mobile] … AC-03` timed out "while setting up context", on Playwright's own
// storage-state page (an intercepted `<html></html>`, no request ever reaches the instance),
// stalled after WebKit's `Page.willCheckNavigationPolicy`. Nothing in AC-03 or in the product
// was involved: drop one earlier test and the same timeout lands on a later test instead.
//
// THE MECHANISM, measured. Playwright's WebKit on macOS is a real AppKit app, and each page it
// renders starts a threaded `NSAnimation` whose `-[NSAnimation _runBlocking]` sits on a GCD
// worker thread until the animation completes. Animations are paced by the display. With the
// display ASLEEP they never complete, so every page leaks one to three blocked threads on the
// user-interactive global queue (`sample` of the stalled browser: 75 of 82 threads parked in
// `_runBlocking`). GCD's constrained pool is 64 threads; once it is full, any work WebKit
// dispatches to a global queue — the navigation-policy hop among it — never runs, and the next
// `browser.newContext()` hangs until the test's 30 s timeout. The hero specs (deep-link + text
// + touch ≈ 40 pages) cross that line at AC-03. With the display awake the count stays flat
// (14 threads for all of hero-text.spec.ts, against 12 → 42 asleep).
//
// Why it looked new in v0.9.98: every green Tier 3 before it ran in the daytime with a lit
// screen. v0.9.97's own cold instance, run tonight with the display asleep, fails identically.
//
// WHAT THIS DEFENDS AGAINST: an unattended run (overnight, lid-open-screen-off, a remote
// session) reporting a WebKit resource starvation as a product failure — and pushing 54
// dependent tests into "did not run". `caffeinate -d -u` wakes the display if it is off and
// keeps it from idle-sleeping; `-w` ties the assertion to this runner's pid, so it can never
// outlive the run even if teardown is skipped. It is a no-op anywhere but macOS (CI is Linux).
import { spawn, type ChildProcess } from "node:child_process";

export default function keepDisplayAwake(): (() => void) | undefined {
  if (process.platform !== "darwin") return undefined;
  let child: ChildProcess;
  try {
    child = spawn("caffeinate", ["-d", "-u", "-w", String(process.pid)], {
      stdio: "ignore",
    });
  } catch (err) {
    console.warn(
      `[keep-display-awake] caffeinate unavailable (${String(err)}) — with the display asleep, ` +
        "the webkit-mobile lane starves after ~40 pages; see e2e/keep-display-awake.ts",
    );
    return undefined;
  }
  child.on("error", (err) =>
    console.warn(
      `[keep-display-awake] caffeinate failed (${err.message}) — with the display asleep, ` +
        "the webkit-mobile lane starves after ~40 pages; see e2e/keep-display-awake.ts",
    ),
  );
  child.unref();
  return () => {
    child.kill();
  };
}
