// BACKLOG-0205 — the strings a hydrating document already carries are not shipped a second time.
//
// WHAT WAS TRUE. On a document that hydrates (a module page, a page placing a primitive — see
// lib/hydration.ts) React Router serialises every route's loader data into the HTML so the
// client can hydrate. For a Tailor page that data held the page's rendered body, its scoped
// CSS and IIFE, every JSON-LD document and the site-wide CSS/JS layer — all of which are ALSO
// in the document, as the markup React just rendered. Measured on rockstarblends.com (rsb-992):
// the loader stream was 59% of the home page's HTML, and 103K of its 143K decoded characters
// were those five strings a second time. Agents read bytes; the page they fetched was mostly a
// copy of itself (Madi, AC-8 F-1).
//
// THE MECHANISM, in three parts:
//
//   1. SERVER, loader. `withholdInDocument` returns a LIGHT copy of the data in which the named
//      string fields are emptied and a `inDocument` mark lists what was taken out. The FULL
//      object is remembered in a WeakMap keyed by the light one. Only on a DOCUMENT request:
//      a client navigation's `.data` request has no document to read from and gets the full
//      data, exactly as before (`context.documentRequest`, set by server.js).
//
//   2. SERVER, render. React Router hands the component the very object the loader returned
//      (the static handler stores it by reference — pinned by in-document.test.ts), so
//      `resolveInDocument` finds the full object in the WeakMap and SSR renders every byte it
//      rendered before. The SERIALISER, meanwhile, encodes the light object.
//
//   3. CLIENT, hydration. `resolveInDocument` reads each withheld string back out of the DOM
//      the server just sent, BEFORE React commits anything (render runs before commit), and
//      memoises it against the loader-data object so every later render of the same data —
//      including a recovery re-render after a hydration error — gets the same string. React
//      therefore sees an unchanged `__html` and never rewrites the container.
//
// WHAT THIS DEFENDS AGAINST, and the fail-safe direction. Every path that cannot prove it has
// the document falls back to FULL data: a missing `documentRequest` flag (tests, a server that
// does not set it) withholds nothing; a client that cannot find a withheld element renders
// the empty string it was given, which is a visible bug rather than a silent one (and the
// e2e hydration suites exercise the real path). The failure is never "the page renders a
// DIFFERENT body than the server did".
//
// Each withheld field names how to read it back (`FieldSpec.read`): a container's innerHTML,
// a <style>/<script>'s text. The value read back must re-render byte-identically, so a field
// whose render wraps its value (the site IIFE) supplies the inverse (`unwrapSiteIife`).

import { unmarkPageScript } from "./page-script";
import { unwrapSiteIife } from "./scope-client";

/** Which fields of an object were withheld because the document carries them. */
export interface InDocumentMark {
  /** String fields, emptied in the light data. */
  strings: string[];
  /** String-array fields, emptied in the light data; the value is the original length. */
  lists: Record<string, number>;
}

/** How one withheld field is found in, and read back out of, the rendered document. */
export interface FieldSpec {
  /** A CSS selector for the element (for a list: the selector of item `i`). */
  selector: (index?: number) => string;
  /** Read the element back into the value the component renders from. Default: text. */
  read?: (el: Element) => string;
}

export type FieldSpecs = Record<string, FieldSpec>;

/** The attribute the page body's withheld elements carry, so the client can find them. */
export const DOC_ATTR = "data-tlr-doc";

/** `[data-tlr-doc="page-html"]` — one place that builds the selector the renderer's attribute
 *  must match. */
export function docSelector(key: string): string {
  return `[${DOC_ATTR}="${key}"]`;
}

const innerHtml = (el: Element) => el.innerHTML;
const text = (el: Element) => el.textContent ?? "";

/** The page body's fields (home, page, page.child — one leaf page per document). */
export const PAGE_FIELDS: FieldSpecs = {
  html: { selector: () => docSelector("page-html"), read: innerHtml },
  css: { selector: () => docSelector("page-css"), read: text },
  // Rendered as `markPageScript(iife)` (lib/page-script); hand back the iife so the re-render
  // is byte-identical.
  iife: { selector: () => docSelector("page-iife"), read: (el) => unmarkPageScript(text(el)) },
  jsonLd: { selector: (i) => docSelector(`page-jsonld-${i}`), read: text },
};

/** The site-wide authored layer (root loader's `siteLayer`, ALT-02). root.tsx renders both
 *  elements with `data-tlr-alteration`, which already names each one uniquely. */
export const SITE_LAYER_FIELDS: FieldSpecs = {
  css: { selector: () => '[data-tlr-alteration="css"]', read: text },
  js: {
    selector: () => '[data-tlr-alteration="js"]',
    // Rendered as `buildSiteIife(js)`; hand back `js` so the re-render is byte-identical.
    read: (el) => unwrapSiteIife(el.textContent ?? ""),
  },
};

// The server's full objects, keyed by the light object the loader returned. A WeakMap so a
// finished request's data is collected with it; on the client it is simply always empty.
const FULL = new WeakMap<object, object>();
// The client's read-back values, keyed the same way.
const READ_BACK = new WeakMap<object, object>();

interface Marked {
  inDocument?: InDocumentMark | null;
}

/**
 * The light copy of `data` for a document request: each named field that is non-empty is
 * emptied and listed in `inDocument`. Anything else — a data request, an empty field — passes
 * through untouched, so a page with nothing to withhold ships exactly what it did before.
 */
export function withholdInDocument<T extends object>(
  data: T,
  fields: FieldSpecs,
  documentRequest: boolean | undefined,
): T & Marked {
  if (!documentRequest) return data;
  const record = data as Record<string, unknown>;
  const light: Record<string, unknown> = { ...record };
  const mark: InDocumentMark = { strings: [], lists: {} };
  for (const name of Object.keys(fields)) {
    const value = record[name];
    if (typeof value === "string" && value) {
      light[name] = "";
      mark.strings.push(name);
    } else if (Array.isArray(value) && value.length > 0) {
      light[name] = [];
      mark.lists[name] = value.length;
    }
  }
  if (mark.strings.length === 0 && Object.keys(mark.lists).length === 0)
    return data;
  light.inDocument = mark;
  FULL.set(light, { ...record, inDocument: null });
  return light as T & Marked;
}

/**
 * The data a component renders from: the full strings, wherever they are. Pure for a given
 * `data` object (memoised on it), so it is safe to call in render on server and client alike.
 */
export function resolveInDocument<T>(data: T, fields: FieldSpecs): T {
  if (!data || typeof data !== "object") return data;
  const mark = (data as Marked).inDocument;
  if (!mark) return data;
  const full = FULL.get(data as object);
  if (full) return full as T;
  const memo = READ_BACK.get(data as object);
  if (memo) return memo as T;
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) return data;
  const out: Record<string, unknown> = { ...(data as Record<string, unknown>) };
  for (const name of mark.strings) {
    const spec = fields[name];
    const el = spec ? doc.querySelector(spec.selector()) : null;
    if (spec && el) out[name] = (spec.read ?? text)(el);
  }
  for (const [name, length] of Object.entries(mark.lists)) {
    const spec = fields[name];
    if (!spec) continue;
    const items: string[] = [];
    for (let i = 0; i < length; i++) {
      const el = doc.querySelector(spec.selector(i));
      if (el) items.push((spec.read ?? text)(el));
    }
    out[name] = items;
  }
  out.inDocument = null;
  READ_BACK.set(data as object, out);
  return out as T;
}
