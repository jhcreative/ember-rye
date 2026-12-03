/**
 * How long a server-side read may take before it is abandoned (BACKLOG-0108, BACKLOG-0137).
 *
 * WHY THESE LIVE IN ONE FILE. Two modules each declaring their own timeout is the drift this
 * codebase has already paid for elsewhere; a bound that differs between the loader and the
 * renderer for no stated reason is a bound nobody can reason about. There are exactly two
 * numbers here and the difference between them is a real design decision, stated below.
 *
 * WHAT THEY DEFEND AGAINST. A backend that REFUSES a connection fails fast, and every caller
 * in this codebase already handled that. A backend that ACCEPTS the connection and then never
 * writes a byte is the case nothing handled: Node/undici's default socket timeouts are on the
 * order of MINUTES, so the `await` simply sat there. In the root loader that hung every page
 * render on the site; in the renderer it hangs the page a visitor asked for.
 *
 * Found by review three times — GA-03's CSP middleware, BACKLOG-0108's three loader reads,
 * BACKLOG-0137's seven renderer reads — and never once by a test.
 */

/**
 * Reads that DEGRADE. Site identity, the feed/gallery registries, feed data, tag counts, the
 * module index, the redirect map, and the root loader's three chrome reads. Every one of them
 * has a documented safe value and renders an honest, lesser page without it.
 *
 * Aggressive on purpose. These calls cross a container network to a service in the same
 * compose project, where normal latency is single-digit milliseconds. A read that has not
 * answered in 1.5s is not slow, it is broken, and rendering the page without that piece beats
 * making the visitor wait for something we are going to give up on anyway.
 *
 * Mirrors `server.js`'s `GA_FETCH_TIMEOUT_MS` rather than being a second opinion about the
 * same backend on the same kind of request.
 */
export const CHROME_FETCH_TIMEOUT_MS = 1_500;

/**
 * The read that CANNOT degrade: the page itself (`fetchPage`).
 *
 * DELIBERATELY MUCH LONGER, and this is the whole reason there are two numbers. Every other
 * read has a fallback, so cutting it short costs a feature. This one has none — cutting it
 * short converts a slow-but-working page into a 504, which is strictly worse for a visitor
 * than waiting. An over-eager bound here would manufacture outages out of load.
 *
 * So it is sized to be unreachable by any healthy render and still recognisably finite: the
 * backend answers a page read in single-digit milliseconds, and the slowest legitimate case
 * is a large pillar assembling its children. 10s is roughly three orders of magnitude of
 * headroom, and it is also the point at which a human reading a blank tab has already decided
 * the site is broken — so waiting longer buys nothing and costs the honest status code.
 *
 * Not constrained by the proxy: `Caddyfile.template`'s `timeouts` block sets `read_header` and
 * `read_body` and deliberately leaves `write` unset (ADR-0067), so nothing upstream would have
 * cut this off first.
 */
export const PAGE_FETCH_TIMEOUT_MS = 10_000;

/**
 * An UPLOAD proxied to the backend (the ImagePicker's `media-upload` resource route, BACKLOG-0240).
 *
 * Longer than PAGE_FETCH_TIMEOUT_MS because the request carries a body of up to
 * MAX_UPLOAD_BYTES (10 MB) from a visitor's connection through this server, and the backend
 * then resizes it. 10s would cut off a legitimate upload on a slow uplink. 60s is still finite:
 * a backend that accepted the upload and never answered no longer holds the connection for
 * undici's default (minutes).
 */
export const UPLOAD_FETCH_TIMEOUT_MS = 60_000;

/**
 * A bound that ALSO follows the incoming request (BACKLOG-0257).
 *
 * Several workbench loaders already passed `request.signal`, so React Router can abandon a
 * loader when a newer navigation starts. That signal fires only when the BROWSER gives up;
 * against a backend that accepts and never answers, an editor who waits was still held for
 * undici's default (minutes). Either signal aborting ends the fetch.
 */
export function boundedBy(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

/**
 * The words for a server-side read that failed before any response arrived (BACKLOG-0257).
 *
 * A timeout and a refused connection are different faults with different next steps: the
 * first is a backend that is up and stuck, the second one that is not running. Saying "Is
 * the stack running?" over a stuck backend sends the reader to look at the wrong thing.
 * `AbortSignal.timeout` rejects with a DOMException named "TimeoutError".
 */
export function backendFailureMessage(
  err: unknown,
  timeoutMs: number,
  unreachable = "Could not reach the backend. Is the stack running?",
): string {
  if (err instanceof Error && err.name === "TimeoutError") {
    return `The backend didn't answer within ${timeoutMs / 1000} s. It is running but stuck: try again, then check its logs.`;
  }
  return unreachable;
}
