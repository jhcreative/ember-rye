/**
 * The three public reads the root loader makes to dress every page: the nav/footer menu,
 * the published contact block, and the authored site layer.
 *
 * WHY THESE LIVE HERE AND NOT IN `root.tsx` (BACKLOG-0108). They were three private
 * functions inside the route module, which made them unreachable from a unit test — and the
 * thing that needed testing was precisely that a hung backend cannot hang them. Moving them
 * to `app/lib` is the same shape `api.server.ts` and `env.server.ts` already take, and it
 * adds no export to a route module, where the framework owns the export contract.
 *
 * ALL THREE ARE TOTAL FUNCTIONS. None throws. Each degrades to a documented safe value on
 * ANY failure, because all three dress optional chrome and none of them is a gate:
 *
 *     loadMenu       → STUB_PAGES     (home only)
 *     loadContact    → null           (footer falls back to name-only)
 *     loadSiteLayer  → {css:"", js:""} (the page renders unaltered)
 *
 * THE BOUND IS THE PART THAT WAS MISSING. "ANY failure" did not include "never responds at
 * all": nothing bounded how long the `await` waited, and Node/undici's default socket
 * timeouts are on the order of MINUTES. Unlike `server.js`'s CSP middleware — which was
 * given the same fix in GA-03 and whose failure only skipped a feature — these run inside
 * the ROOT LOADER, the thing that has to resolve before ANY page renders. A backend that
 * accepted the connection and then went silent hung every page load on the site,
 * indefinitely, with nothing to interrupt it. That is the whole of BACKLOG-0108.
 *
 * `AbortSignal.timeout` turns the hang into a rejection, which every one of these already
 * knows how to handle: the abort surfaces as a normal `DOMException` and lands in the same
 * generic `catch` that was already there. No new error path, and no new failure MODE — a
 * timed-out read is indistinguishable, to a visitor, from the unreachable backend these
 * functions were always written to survive.
 */
import { CHROME_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import type { SiteSettingsRead } from "./api.server";
import type { MenuPage } from "./menu";

// The bound, and the reasoning for its value, live in `fetch-bounds` alongside the page
// read's — BACKLOG-0137 gave the renderer's seven fetches the same treatment, and a timeout
// declared in two files is a timeout that drifts. Re-exported so this module stays the one
// import site for everything the root loader needs.
export { CHROME_FETCH_TIMEOUT_MS } from "./fetch-bounds";

/** Home-only menu: the standalone-template fallback, and the safe value on any failure. */
export const STUB_PAGES: MenuPage[] = [
  {
    slug: "home",
    title: "Home",
    sort_order: 0,
    is_home: true,
    parent_slug: null,
  },
];

export async function loadContact(
  apiUrl: string,
): Promise<SiteSettingsRead | null> {
  // Public read; null on any failure so the footer degrades to name-only rather
  // than crash the whole document over optional chrome.
  try {
    const res = await fetch(`${apiUrl}/api/site-settings`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return (await res.json()) as SiteSettingsRead;
  } catch {
    return null;
  }
}

export async function loadSiteLayer(
  apiUrl: string,
): Promise<{ css: string; js: string }> {
  // Public read, and empty on ANY failure. A site layer is optional chrome: a brochure
  // install carries none, and an unreachable backend must degrade to an unaltered page
  // rather than take the document down over styling (the same posture `loadContact` takes).
  try {
    const res = await fetch(`${apiUrl}/api/alterations/site-layer`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { css: "", js: "" };
    const data = (await res.json()) as { css?: string; js?: string };
    return { css: data.css ?? "", js: data.js ?? "" };
  } catch {
    return { css: "", js: "" };
  }
}

export async function loadMenu(apiUrl: string): Promise<MenuPage[]> {
  // STUB/INTEGRATION POINT: falls back to home-only if /api/pages is
  // unreachable so the template develops standalone. Once the backend is wired
  // per instance, a real fetch failure should surface, not silently stub (PQ-5).
  try {
    const res = await fetch(`${apiUrl}/api/pages`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return STUB_PAGES;
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return STUB_PAGES;
    const rows: MenuPage[] = [];
    for (const row of data) {
      if (
        row !== null &&
        typeof row === "object" &&
        "slug" in row &&
        "title" in row &&
        "sort_order" in row &&
        "is_home" in row &&
        typeof row.slug === "string" &&
        typeof row.title === "string" &&
        typeof row.sort_order === "number" &&
        typeof row.is_home === "boolean"
      ) {
        // parent_slug is optional in the payload (UPM-01); absent or null both
        // mean "top-level". Narrow defensively so a malformed row can't crash
        // the chrome.
        const parentSlug =
          "parent_slug" in row && typeof row.parent_slug === "string"
            ? row.parent_slug
            : null;
        // nav_area (FOOTERNAV): which menu a top-level page belongs to. Narrowed
        // defensively — an unknown/absent value reads as 'header' (the pre-
        // FOOTERNAV default) so the header nav is unchanged and only explicit
        // 'footer'/'private' rows divert.
        const navArea =
          "nav_area" in row &&
          (row.nav_area === "footer" || row.nav_area === "private")
            ? row.nav_area
            : "header";
        // page_mode (ADR-0029): a 'module' pillar suppresses its children from the
        // header dropdown (BLOG-03). Narrowed defensively — an unknown/absent value
        // reads as 'navigation' (the pre-BLOG-03 default) so ordinary pillars keep
        // their two-level dropdown.
        const pageMode =
          "page_mode" in row && row.page_mode === "module"
            ? "module"
            : "navigation";
        rows.push({
          slug: row.slug,
          title: row.title,
          sort_order: row.sort_order,
          is_home: row.is_home,
          parent_slug: parentSlug,
          nav_area: navArea,
          page_mode: pageMode,
        });
      }
    }
    return rows.length > 0 ? rows : STUB_PAGES;
  } catch {
    return STUB_PAGES;
  }
}

/**
 * Fetch all three at once and return them together.
 *
 * WHY THIS EXISTS AND NOT THREE AWAITS (BACKLOG-0108, and NOT what the ticket asked for —
 * see the note below). The root loader used to await these one after another. Bounding each
 * one at 1.5s therefore bounded the LOADER at 4.5s, and 0108's own acceptance criterion is
 * that "the loader resolves within the timeout bound" — singular. Sequentially it does not.
 *
 * There is no data dependency between the three: `menu` comes from pages, `siteName` from
 * contact, and the site layer from neither. The only condition is `withSiteLayer`, which is
 * decided from the request path before any fetch starts. And because all three are total
 * functions that never reject, `Promise.all` here can never itself reject.
 *
 * So the change is small and the win is not: a fully hung backend now costs one bound, not
 * three, and an ordinary page load pays the SLOWEST of the three reads rather than their
 * sum.
 */
export async function loadSiteChrome(
  apiUrl: string,
  { withSiteLayer }: { withSiteLayer: boolean },
): Promise<{
  pages: MenuPage[];
  contact: SiteSettingsRead | null;
  siteLayer: { css: string; js: string };
}> {
  const [pages, contact, siteLayer] = await Promise.all([
    loadMenu(apiUrl),
    loadContact(apiUrl),
    // ALT-02 / ADR-0076: the authored layer's bytes never leave the server for an admin
    // route, so the read is not made at all there rather than made and discarded.
    withSiteLayer
      ? loadSiteLayer(apiUrl)
      : Promise.resolve({ css: "", js: "" }),
  ]);
  return { pages, contact, siteLayer };
}
