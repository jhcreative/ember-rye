// The ONE console-error tracker for the suite (BACKLOG-0154; PQ-4).
//
// `isBenignNoise` + `trackConsoleErrors` were copy-pasted into five spec files (all five
// now import this), each with the
// same two dev-server lines filtered. When a third benign line had to be added — below — it
// would have been added five times or, more likely, once, and the other four specs would have
// gone red on a full run for a cause already understood. The Rule of Three was exceeded twice
// over; this is the extraction.
//
// A "clean console" assertion is only as honest as this list is short. Every entry names the
// thing it hides and why hiding it is correct; nothing is filtered by breadth.

import type { ConsoleMessage, Page } from "@playwright/test";

/** Console lines a clean-console assertion is right to ignore. */
export function isBenignNoise(text: string): boolean {
  return (
    // Vite dev-server chatter on a production build — the manifest patch endpoint and the
    // jsx-runtime fetch it makes are absent by design and log a fetch failure.
    /Failed to fetch manifest patches/i.test(text) ||
    /jsx-runtime-[^ ]*\.js.*Failed to fetch/i.test(text)
  );
}

/**
 * The pageview beacon's own 429. `analytics_limiter` is 30 requests per 60 s PER CLIENT (an
 * unauthenticated public write — Orly's bound), and this suite is ONE client that navigates
 * public pages hundreds of times, so past the first thirty in any minute the beacon is
 * refused. The beacon is best-effort and swallows that (lib/pageview-beacon.ts) — but the
 * BROWSER still logs "Failed to load resource: … 429" to the console, in every engine.
 *
 * Filtered by the message's SOURCE URL, not by its text: a 429 from anything else is still a
 * finding. And only this status — a 404 or 500 from the beacon endpoint is still a finding.
 */
function isBeaconRateLimit(m: ConsoleMessage): boolean {
  return (
    /status of 429/.test(m.text()) && /\/api\/analytics\/events/.test(m.location().url ?? "")
  );
}

/** Collect console errors and page errors, minus the benign lines above. */
export function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => {
    if (m.type() !== "error") return;
    if (isBenignNoise(m.text()) || isBeaconRateLimit(m)) return;
    errors.push(m.text());
  });
  page.on("pageerror", (e) => {
    if (!isBenignNoise(e.message)) errors.push(`pageerror: ${e.message}`);
  });
  return errors;
}
