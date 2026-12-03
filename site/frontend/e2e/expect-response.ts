import { expect, type APIResponse } from "@playwright/test";

/**
 * Assert an API call succeeded, and SAY WHAT HAPPENED when it did not.
 *
 * WHY THIS EXISTS (BACKLOG-0027, 2026-08-07). The instance suite failed three times in four
 * cold CI runs, on a different set of specs each time, and the most repeated failure reported:
 *
 *     Error: e2e-hero-text is not publicly readable after provisioning
 *
 * That is `expect(res.ok(), "…").toBe(true)`. It is true, and it is useless. The three live
 * hypotheses for that run were 404 (the row is not there), 429 (the per-IP budget refused the
 * read — `core/rate_limit.py` allows 120/60s and this suite is measured running close to it),
 * and 503 (the backend was still coming up). **The message distinguishes none of them**, so
 * every diagnostic attempt costs a full seven-minute CI cycle and returns the same sentence.
 *
 * The sibling assertion four lines above it *does* interpolate the status, which is the only
 * reason the first failing run was more informative than the fourth. That inconsistency is the
 * whole bug: whether a failure is diagnosable currently depends on which line it happens on.
 *
 * So this is a HELPER rather than ten repaired call sites. A repaired call site fixes today's
 * ten; a helper is the thing the eleventh gets written with. It reports:
 *   · the status code — 404 vs 429 vs 503 is the entire question;
 *   · the response body — carries our own `{"error":{"code":…}}` envelope, so `RATE_LIMITED`
 *     names itself rather than being inferred from a number;
 *   · the method and URL — which of a provisioning helper's several calls this was.
 *
 * Body read defensively: a failing response may have none, and a helper that throws while
 * building an error message replaces a bad diagnostic with no diagnostic.
 */
export async function expectOk(res: APIResponse, what: string): Promise<APIResponse> {
  if (res.ok()) return res;

  let body: string;
  try {
    body = (await res.text()).slice(0, 400) || "(empty body)";
  } catch {
    body = "(body unreadable)";
  }

  expect(
    res.ok(),
    `${what} — ${res.status()} ${res.statusText()} on ${res.url()}\n  body: ${body}`,
  ).toBe(true);
  return res;
}
