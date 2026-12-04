// A code page's script on a CLIENT-SIDE navigation (Henry, 2026-12-01; was the v1 gap noted at
// the top of components/page-view.tsx).
//
// The page body's `<script>` runs when the HTML parser meets it: a full document load. On a
// client-side navigation React renders the same element, and a script React (or innerHTML)
// inserts never executes. So a code page reached from a hydrating document (a module page such
// as /blog, the shop, a tool route) showed its server markup and never ran its JS: the House
// Band page sat on its skeleton for good. Brochure documents navigate as a multi-page site and
// never had the problem, which is why it surfaced only after a visit to /blog.
//
// The fix keeps ONE script per page and one trust model:
//   1. The rendered script starts with PAGE_SCRIPT_MARK, which stamps `data-tlr-ran` on its own
//      element when, and only when, the parser actually runs it. That is the one honest signal
//      that the script already ran: a React-created element carries the same text but never
//      runs, so it is never stamped.
//   2. After render, PageBody asks `pageScriptAction`: an unstamped script whose page has not
//      run yet is run ONCE, as a fresh `<script>` carrying this document's own CSP nonce (the
//      nonce, not sanitisation, is the XSS control, T-T1; a navigation's loader nonce belongs
//      to a different response and would be refused). The fresh element is removed after it
//      has run; the code stays, the node does not.
//   3. The in-document read-back strips the mark, so a hydrating client renders the same
//      bytes the server did.
//
// BACKLOG-0575 (Orly, Cesar's review, 2026-12-02): running on a client navigation widened WHEN
// author code runs (T-T1), so three rules bound it:
//   4. ONCE PER ARRIVAL. The key is the router's location key and the slug, never the body: a
//      revalidation that re-renders the same page (same location key) runs nothing, and leaving
//      and coming back is a new arrival that runs once. A script's listeners outlive its run,
//      so a re-run on a revalidation doubled every one of them.
//   5. NEVER ON A BARRED PATH. No author script runs where `isScriptBarredPath` says so (the
//      Workbench, /login and the other tool and credential pages), whatever renders there.
//   6. A FULL LOAD INTO A BARRED PATH. Listeners an author script (or the site's JS layer) left
//      on window and document survive a client navigation. So once either has run in this
//      document, a navigation into a barred path loads a new document (`mustLoadDocument`,
//      root's `useAuthoredCodeBarrier`), and the admin page never shares a window with them.

import { BARRED_PREFIXES } from "./alterations";

/** Stamps the running script element; inert when the element is not parser-run. */
export const PAGE_SCRIPT_MARK =
  'document.currentScript&&document.currentScript.setAttribute("data-tlr-ran","");\n';

/** The text the page's `<script>` renders: the mark, then the (already guarded) IIFE. */
export function markPageScript(guardedIife: string): string {
  return guardedIife ? PAGE_SCRIPT_MARK + guardedIife : "";
}

/** The read-back's inverse of `markPageScript`, so hydration re-renders byte-identically. */
export function unmarkPageScript(rendered: string): string {
  return rendered.startsWith(PAGE_SCRIPT_MARK)
    ? rendered.slice(PAGE_SCRIPT_MARK.length)
    : rendered;
}

/**
 * What to do with the page's script after a render.
 *
 *   key       `pageScriptKey`: one arrival at one page; a change means a new arrival
 *   lastKey   the key the script last ran (or was found to have run) for; null on first render
 *   parserRan the element carries `data-tlr-ran`: the HTML parser ran it with the document
 *
 * "record": the document's parser already ran it; remember the key, run nothing.
 * "run":    this content has not run; run it once now.
 * "skip":   it already ran for this arrival (a re-render, a revalidation, or StrictMode's second
 *           pass), or the path is barred.
 */
export function pageScriptAction(
  key: string,
  lastKey: string | null,
  parserRan: boolean,
  hasScript: boolean,
  barred = false,
): "record" | "run" | "skip" {
  if (barred) return "skip"; // rule 5: whatever rendered here, no author code runs
  if (lastKey === key) return "skip";
  if (lastKey === null && parserRan) return "record";
  return hasScript ? "run" : "record";
}

/**
 * THE DOCUMENT'S NONCE, KEPT FROM FIRST EVALUATION (found live, 2026-12-01; Orly L1). The CSP
 * that governs a page is the one its DOCUMENT arrived with. After a client-side navigation React
 * re-renders the framework's `<script nonce>` elements with the new loader's nonce, which belongs
 * to a response the browser never applied; a script run with it is refused. So the nonce is read
 * ONCE, when this module first evaluates. Root imports it (through `early-opens`), so that is
 * at hydration, before any client navigation, while every script still carries the document's
 * own. It lives in this closure, never on `window`.
 */
const DOCUMENT_NONCE: string | undefined =
  typeof document === "undefined" ? undefined : bootNonce(document);

/** The nonce of the CSP this document is governed by: the one read at first evaluation. */
export function documentNonce(doc: Document): string | undefined {
  return typeof DOCUMENT_NONCE === "string" && DOCUMENT_NONCE ? DOCUMENT_NONCE : bootNonce(doc);
}

/**
 * The nonce this document's scripts carry, read from the bootstrap `<script>`'s IDL `nonce`
 * property (readable by same-origin script even though the attribute is hidden), or from
 * any nonce'd script when this is the hydrated path. Undefined when the page has none.
 */
export function bootNonce(root: Document): string | undefined {
  const el =
    root.querySelector<HTMLScriptElement>("script[data-tlr-boot]") ??
    root.querySelector<HTMLScriptElement>("script[nonce]");
  return el?.nonce || undefined;
}

/** Run `code` once as a fresh, nonce'd classic script, then remove the element. */
export function runPageScript(doc: Document, code: string): void {
  const el = doc.createElement("script");
  const nonce = documentNonce(doc);
  if (nonce) el.nonce = nonce;
  el.textContent = code;
  (doc.head ?? doc.documentElement).appendChild(el);
  el.remove();
}

/**
 * One arrival at one page (rule 4). The router gives every navigation entry its own key and keeps
 * it through revalidations of that entry, so the body is deliberately NOT part of it.
 */
export function pageScriptKey(locationKey: string, slug: string): string {
  return `${locationKey}\u0000${slug}`;
}

/**
 * Where no author script may run, and which a document that ran one may only enter by a full
 * load (rules 5 and 6). The admin surface ADR-0076 keeps alterations out of (`/workbench`,
 * `/login`), the gated tool prefixes (`/ops`), and the pages that carry a credential or a reset
 * token. Not `/logout`: it renders nothing, and a sign-out POSTed from a public page must stay a
 * POST (its redirect is caught by the fallback). A lookalike that only shares the letters
 * (`/workbench-tools`) is a public page.
 */
// One list with ADR-0076's alteration boundary (BACKLOG-0584): where the site layer may not render, no page script
// may run either.
export const SCRIPT_BARRED_PREFIXES = BARRED_PREFIXES;

export function isScriptBarredPath(pathname: string): boolean {
  // Lowercased (Orly's N1, v1.1.10): routes match case-insensitively, so `/Workbench` is the
  // Workbench and must be barred like `/workbench`.
  const path = pathname.toLowerCase();
  return SCRIPT_BARRED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

// Whether author code has run in THIS document: a page script (parser-run or run by
// `usePageScript`) or the site's JS layer, which the server emits only on public routes. Read
// for the layer once at evaluation, with the nonce, at hydration.
let authoredCodeRan =
  typeof document !== "undefined" &&
  typeof document.querySelector === "function" &&
  document.querySelector('script[data-tlr-alteration="js"]') !== null;

/** Called whenever an author page script has run in this document. */
export function noteAuthoredCodeRan(): void {
  authoredCodeRan = true;
}

export function authoredCodeHasRun(): boolean {
  return authoredCodeRan;
}

/**
 * Rule 6: a client navigation from `from` to `to` must become a full document load. Only when
 * author code ran in this document, and only on the way INTO a barred path (inside one, the
 * document is already a clean admin document: it was entered by a full load).
 */
export function mustLoadDocument(
  from: string,
  to: string,
  codeRan: boolean,
): boolean {
  return codeRan && isScriptBarredPath(to) && !isScriptBarredPath(from);
}

/**
 * BACKLOG-0586: how the barrier's full load enters `to`, matching the router's own action. A PUSH adds the entry
 * (`assign`), a REPLACE takes the current one's place (`replace`). A POP (the browser's back or forward) is a
 * TRAVERSAL: the entry already exists, and the router has put the browser back on the page the visitor left before it
 * reports the block. Neither `assign` (history held the barred page twice, and the next back returned to the code page)
 * nor `replace` (the code page's entry overwritten) keeps that history; `traversePop` goes to the entry and loads it.
 */
export function barrierLoad(action: "POP" | "PUSH" | "REPLACE"): "assign" | "replace" | "traverse" {
  return action === "PUSH" ? "assign" : action === "REPLACE" ? "replace" : "traverse";
}

/**
 * The blocked POP's load (BACKLOG-0586). React Router answers a blocked POP by stepping the history back to the entry
 * the visitor left (`history.go(-delta)`), so this waits for that step to land, then steps to the target entry itself
 * and loads it fresh. That last step's `popstate` must not reach the router, which would block it again and step back
 * (a loop), or render the barred route in this document, which author code has touched. A window's popstate listeners
 * of the same phase run in the order they were added (the DOM spec, every engine), so the stop is a NON-capture
 * listener added before the router's own: `installTraverseGuard`, at module load. Since Chrome 89 (Firefox and Safari
 * alike) capture listeners at the target run BEFORE non-capture ones, so never give either listener `capture: true`
 * (Cesar, v1.1.11 review). `targetIdx` is the target's React Router `history.state.idx`.
 */
export function traversePop(win: Window, targetIdx: number): void {
  const idx = () => {
    const v = (win.history.state as { idx?: unknown } | null)?.idx;
    return typeof v === "number" ? v : targetIdx;
  };
  const land = () => {
    const delta = targetIdx - idx();
    if (delta === 0) {
      win.location.reload();
      return;
    }
    guardOf(win).pending = true;
    win.history.go(delta);
  };
  // Still on the target: the router's step back has not landed yet. Let it reach the router, then go.
  if (idx() === targetIdx) win.addEventListener("popstate", () => setTimeout(land, 0), { once: true });
  else land();
}

type TraverseGuard = { pending: boolean };
const GUARD = "__tlrTraverseGuard";

function guardOf(win: Window): TraverseGuard {
  const w = win as unknown as Record<string, TraverseGuard | undefined>;
  return (w[GUARD] ??= { pending: false });
}

/**
 * The listener `traversePop` relies on (BACKLOG-0586): added once per document, BEFORE the router adds its own, it
 * stops the traversal's popstate from reaching the router and loads the entry fresh. Idle (`pending` false) it lets
 * every other popstate through untouched.
 */
export function installTraverseGuard(win: Window): void {
  const w = win as unknown as Record<string, TraverseGuard | undefined>;
  if (w[GUARD]) return;
  const guard = guardOf(win);
  win.addEventListener("popstate", (e) => {
    if (!guard.pending) return;
    guard.pending = false;
    e.stopImmediatePropagation();
    win.location.reload();
  });
}

/**
 * Rule 6's fallback, for an arrival the router's blocker did not see (a loader's or an action's
 * redirect): reload when this document reached `to` by client navigation from `from`. `from` is
 * null on the document's first render, which is a full load already, so it never reloads: a
 * document loaded on a barred path with the site's JS layer would otherwise reload for ever.
 */
export function reloadsOnArrival(from: string | null, to: string, codeRan: boolean): boolean {
  return from !== null && from !== to && mustLoadDocument(from, to, codeRan);
}
