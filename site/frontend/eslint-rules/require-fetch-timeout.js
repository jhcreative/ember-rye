/**
 * require-fetch-timeout — a server-side `fetch` must bound how long it will wait.
 *
 * WHY THIS RULE EXISTS (BACKLOG-0108, BACKLOG-0137). A backend that REFUSES a connection
 * fails fast, and every caller in this codebase already handled that. A backend that ACCEPTS
 * the connection and then never writes a byte is the case nothing handled: Node/undici's
 * default socket timeouts are on the order of MINUTES, so the `await` simply sits there.
 *
 * That shape has now been found by REVIEW three times — GA-03's CSP middleware (which ran on
 * every request, including every static asset), BACKLOG-0108's three root-loader reads (which
 * hung every page render on the site), and BACKLOG-0137's seven renderer reads (one of them
 * the load-bearing page read itself) — and by a TEST exactly never. Each was individually
 * fixed and correct. Three sightings of one class is the point at which the team's own Rule of
 * Three says stop fixing instances and put in a check (John, 2026-09-10).
 *
 * DELIBERATELY NARROW, in the spirit of the file that wires it in.
 *
 *   · SERVER-SIDE ONLY. A hung fetch in the browser costs one user one feature and they can
 *     navigate away. A hung fetch on the server holds a request open, and in a loader it
 *     holds every visitor's first paint. Different blast radius, different rule.
 *
 *   · IT ONLY REPORTS WHAT IT CAN PROVE. A missing second argument, or an options object
 *     literal with no `signal`, is a fact. An options object passed as a VARIABLE, or one
 *     carrying a spread, could contain a signal this rule cannot see — those are skipped
 *     rather than guessed at. A lint rule earns its place by having no false positives worth
 *     the name; one that cries wolf collects `eslint-disable` comments and then stops being
 *     read, which is the same disease as a permanently red gate (ADR-0071, BACKLOG-0116).
 *
 * THE ESCAPE HATCH IS DELIBERATE AND IT IS `eslint-disable-next-line` WITH A REASON. There
 * are legitimately unbounded server fetches — `server.js`'s dev-only `/api` proxy is one, and
 * it never ships (Caddy serves `/api` in production). The rule's job is to make that a
 * sentence someone wrote on purpose rather than an omission nobody noticed.
 */

/** The two named bounds this codebase uses, quoted in the message so the fix is obvious. */
const BOUNDS = "CHROME_FETCH_TIMEOUT_MS (reads that degrade) or PAGE_FETCH_TIMEOUT_MS (the read that cannot)";

/** `fetch(...)` or `globalThis.fetch(...)` / `global.fetch(...)`. */
function isFetchCall(node) {
  const c = node.callee;
  if (c.type === "Identifier") return c.name === "fetch";
  return (
    c.type === "MemberExpression" &&
    !c.computed &&
    c.property.type === "Identifier" &&
    c.property.name === "fetch" &&
    c.object.type === "Identifier" &&
    (c.object.name === "globalThis" || c.object.name === "global")
  );
}

/** A property literally named `signal`, on an object literal we can actually read. */
function hasSignal(objectExpression) {
  return objectExpression.properties.some((p) => {
    if (p.type === "SpreadElement") return false;
    if (p.computed) return false;
    if (p.key.type === "Identifier") return p.key.name === "signal";
    if (p.key.type === "Literal") return p.key.value === "signal";
    return false;
  });
}

/**
 * The `signal` property's value, when it is literally `request.signal` (BACKLOG-0257).
 *
 * That signal aborts when the BROWSER gives up (React Router cancels a superseded
 * navigation's loaders), never when the backend does. Six workbench fetches passed it and
 * nothing else, so they satisfied this rule and still waited minutes on a backend that
 * accepted and never answered. It is provable from the source, so it is reported; the fix is
 * `boundedBy(request.signal, ...)` in app/lib/fetch-bounds.ts, which keeps both.
 */
function isRequestSignalOnly(objectExpression) {
  const p = objectExpression.properties.find(
    (q) =>
      q.type === "Property" &&
      !q.computed &&
      ((q.key.type === "Identifier" && q.key.name === "signal") ||
        (q.key.type === "Literal" && q.key.value === "signal")),
  );
  const v = p?.value;
  return (
    v?.type === "MemberExpression" &&
    !v.computed &&
    v.object.type === "Identifier" &&
    v.object.name === "request" &&
    v.property.type === "Identifier" &&
    v.property.name === "signal"
  );
}

/** True when we cannot see inside the options — a variable, a call, a spread. Skip those. */
function isOpaque(node) {
  if (node.type !== "ObjectExpression") return true;
  return node.properties.some((p) => p.type === "SpreadElement");
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require an AbortSignal on server-side fetch, so a backend that accepts a connection and never answers cannot hang the request.",
    },
    schema: [],
    messages: {
      missing:
        "This server-side fetch has no timeout. A backend that accepts the connection and never responds will hang this request for minutes (undici's socket default), not fail it. Add `signal: AbortSignal.timeout(...)` — see app/lib/fetch-bounds.ts for {{bounds}}. If unbounded is genuinely correct here, say so with an eslint-disable-next-line and a reason. (BACKLOG-0108 / BACKLOG-0137)",
      requestSignalOnly:
        "`request.signal` aborts when the browser gives up, not when the backend does, so this server-side fetch can still hang for minutes on a backend that accepts and never answers. Use `boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS)` from app/lib/fetch-bounds.ts, which keeps the navigation abort and adds the bound. (BACKLOG-0257)",
    },
  },

  create(context) {
    return {
      CallExpression(node) {
        if (!isFetchCall(node)) return;

        const options = node.arguments[1];

        // No options at all — `fetch(url)`. Provably unbounded.
        if (options === undefined) {
          context.report({ node, messageId: "missing", data: { bounds: BOUNDS } });
          return;
        }

        // Options we cannot read. Skipped on purpose; see the header.
        if (isOpaque(options)) return;

        if (!hasSignal(options)) {
          context.report({ node, messageId: "missing", data: { bounds: BOUNDS } });
        } else if (isRequestSignalOnly(options)) {
          context.report({ node, messageId: "requestSignalOnly" });
        }
      },
    };
  },
};
