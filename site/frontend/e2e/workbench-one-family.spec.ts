import { expect, test, type Page } from "@playwright/test";

// ADR-0106 — "The Workbench speaks one family." THE GUARD.
//
// John, 2026-09-29: "change so that workbench always uses one font-family only for all content
// everything at different sizes and weights: IBM plex. keep Roboto Sans only for labels, blue
// links, error messages, status & toast messages in same small font size as now - be
// methodical and consistent in this and loop until done - no more references to chosen brand
// fonts."
//
// A static check (app/styles/workbench-one-family.test.ts) proves no Workbench stylesheet
// NAMES a brand face. This spec proves what actually PAINTS: it walks every Workbench tab and
// every per-page editor tab it can reach — discovered from the tab bars themselves, so a tab
// added or moved later is walked without editing this file — and reads the computed
// font-family of every visible, text-bearing element.
//
//   • Every element must resolve to the Workbench face, `--tlr-wb-font` (IBM Plex Sans).
//   • `--tlr-wb-font-util` (Roboto Condensed) is allowed ONLY on the five roles below.
//   • Anything else — the site's display or body face, a browser default, a stray monospace —
//     is a violation, and the failure lists each one with the text it was carrying.
//
// TWO PLACES ARE HELD TO A DIFFERENT RULE, and only these:
//   • PREVIEW_SURFACES — the live preview of the public page inside the editor (the Blocks
//     canvas's section content, the signup/panel WYSIWYG columns, the Fine Print stage). Keeping
//     the brand there is what makes it a preview, so it is checked the OTHER way round: text in
//     a preview must NOT be in the Workbench face. Mirrors `$tlr-wb-preview-surfaces` in
//     app/styles/tokens/_workbench.scss.
//   • CODE_SURFACES — the code editor (Monaco), where a monospace face is the tool. Not walked.
//
// It also asserts it WALKED something: a guard that visited zero elements would pass forever.

const PREVIEW_SURFACES = [".tlr-sec-editor", ".tlr-wb-preview", ".tlr-fine-print-surface"];
const CODE_SURFACES = [".monaco-editor", ".tlr-code-fill textarea"];

// The five roles Roboto Condensed may wear (John's list, verbatim order). Defined by what the
// element IS — its semantics or its caption treatment — never by a hashed CSS-module class.
//
//   label  — a caption that names something: <label>, <legend>, a table's column headers, and
//            any element set in the canon caption treatment (uppercase at the label size —
//            the `tlr-caption-label` mixin: section group headers, count captions, eyebrows).
//   link   — a blue link: an <a>, <button> or <summary> painted in the link blue (the `tlr-util-link`
//            mixin, the Button primitive's `text` variant, "+Page", "Edit", "Sign out").
//            A destructive text action in the error red counts too (Button text+danger).
//   error  — [role="alert"] (FieldError, the save-error float, login errors).
//   status — [role="status"] (StatusNote, save captions), or [data-wb-role="status"] on a
//            status caption that is deliberately NOT a live region (ColorInput's colour class).
//   toast  — the Toast region ([aria-live]).
const ROLE_SELECTORS = {
  label: 'label, legend, thead th, [data-wb-role~="label"]',
  error: '[role="alert"], [data-wb-role~="error"]',
  status: '[role="status"], output, [data-wb-role~="status"]',
  toast: '[aria-live], [data-wb-role~="toast"]',
};
// #0066cc ($tlr-color-link) and #b72d2d ($tlr-color-status-error).
const LINK_COLORS = ["rgb(0, 102, 204)", "rgb(183, 45, 45)"];
// The label size (~12.5px) plus rounding; the caption treatment is uppercase AT this size.
const LABEL_MAX_PX = 13.5;

type Finding = { surface: string; text: string; tag: string; family: string; why: string };

async function auditSurface(page: Page, surface: string): Promise<{ walked: number; bad: Finding[] }> {
  return page.evaluate(
    ({ surface, PREVIEW_SURFACES, CODE_SURFACES, ROLE_SELECTORS, LINK_COLORS, LABEL_MAX_PX }) => {
      const norm = (s: string) =>
        s
          .split(",")
          .map((f) => f.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean)
          .join(",");
      const root = getComputedStyle(document.body);
      const wb = norm(root.getPropertyValue("--tlr-wb-font"));
      const wbUtil = norm(root.getPropertyValue("--tlr-wb-font-util"));
      const bad: Finding[] = [];
      let walked = 0;
      for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
        const isControl = el.matches(
          "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range]):not([type=file]), textarea, select",
        );
        const ownText = Array.from(el.childNodes).some(
          (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "",
        );
        if (!isControl && !ownText) continue;
        if (el.closest("script, style, noscript, template")) continue;
        if (!el.getClientRects().length) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none") continue;
        // A closed <dialog> and anything under [hidden] render nothing; getClientRects covers
        // most of it, this catches content kept in layout but not shown.
        if (el.closest("dialog:not([open]), [hidden], [aria-hidden='true']")) continue;
        if (el.closest(CODE_SURFACES.join(", "))) continue;
        // The preview's promise, checked the other way round: text in a live preview of the
        // public page must NOT be in the Workbench face — it is what the page will look like.
        // (A site whose body face is Plex still passes: its stack has no Workbench fallback.)
        if (el.closest(PREVIEW_SURFACES.join(", "))) {
          if (wb && norm(cs.fontFamily) === wb)
            bad.push({
              surface,
              text: (el.textContent || "").trim().slice(0, 40),
              tag: el.tagName.toLowerCase(),
              family: norm(cs.fontFamily),
              why: "a live preview painted in the Workbench face, not the site's",
            });
          continue;
        }
        walked++;
        const family = norm(cs.fontFamily);
        if (wb && family === wb) continue;
        const text = (
          isControl
            ? (el as HTMLInputElement).value || el.getAttribute("placeholder") || ""
            : el.textContent || ""
        )
          .trim()
          .slice(0, 40);
        if (wbUtil && family === wbUtil) {
          const roles: string[] = [];
          for (const [role, sel] of Object.entries(ROLE_SELECTORS)) if (el.closest(sel)) roles.push(role);
          const uppercaseCaption =
            cs.textTransform === "uppercase" && parseFloat(cs.fontSize) <= LABEL_MAX_PX;
          if (uppercaseCaption) roles.push("label");
          if (el.closest("a[href], button, summary, [role='button']") && LINK_COLORS.includes(cs.color))
            roles.push("link");
          if (roles.length) continue;
          bad.push({
            surface,
            text,
            tag: el.tagName.toLowerCase(),
            family,
            why: "Roboto Condensed outside the five roles",
          });
          continue;
        }
        bad.push({
          surface,
          text,
          tag: el.tagName.toLowerCase(),
          family,
          why: wb ? "not the Workbench face" : "--tlr-wb-font is not defined",
        });
      }
      return { walked, bad };
    },
    { surface, PREVIEW_SURFACES, CODE_SURFACES, ROLE_SELECTORS, LINK_COLORS, LABEL_MAX_PX },
  );
}

// Every /workbench link in a tab bar — the Tab primitive renders a <nav> of links; a tablist
// is read too, so a bar built either way is walked — primary AND secondary, in order. Only the
// path: a tab may carry query state (the Audience tabs keep their window), which is not a
// different surface. Nothing here names a tab, so a tab added, renamed or moved (ADR-0105) is
// walked without editing this file.
async function tabHrefs(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLAnchorElement>(
        "nav a[href^='/workbench'], [role='tablist'] a[href^='/workbench']",
      ),
    ).map((a) => new URL(a.href).pathname),
  );
}

type EdgeFinding = { surface: string; what: string };

// ADR-0106 §2 — EDGE TO EDGE, measured. For every Table-primitive list (`table.tlr-admin-table`)
// that starts at its panel's content edge — i.e. is the panel's list, not one set inside a
// column further right — the table's BOX must reach the panel's left edge, and reach past the
// right edge of the content box it sits in by the same gutter (the panel's edge, or the edge of
// the pane it shares with a side band), so its row rules, header border and group-divider bands
// run edge to edge; and its first column's TEXT must sit at the gutter, where the rest of the
// panel's content sits ("distance from left edge of display is correct"). Any list that brings
// its own inset back, or loses the bleed, fails here with the pixels.
async function auditEdges(page: Page, surface: string): Promise<{ tables: number; bad: EdgeFinding[] }> {
  return page.evaluate((surface) => {
    const bad: EdgeFinding[] = [];
    let tables = 0;
    for (const panel of Array.from(document.querySelectorAll<HTMLElement>(".tlr-admin-tabpanel"))) {
      if (panel.querySelector(".tlr-admin-tabpanel") || !panel.getClientRects().length) continue;
      const p = panel.getBoundingClientRect();
      const gutter = parseFloat(getComputedStyle(panel).paddingLeft);
      const textEdge = p.left + gutter;
      for (const t of Array.from(panel.querySelectorAll<HTMLTableElement>("table.tlr-admin-table"))) {
        if (!t.getClientRects().length || t.closest("dialog, [aria-hidden='true']")) continue;
        const r = t.getBoundingClientRect();
        // table → the primitive's scroller → its wrap. A list set inside a CARD (an ancestor with
        // a border: Panel, a stat card) or a COLUMN (a grid item: Site's config grids; a side pane
        // that scrolls on its own) answers to that container's edges, not the panel's, and is not measured
        // here. Anything else — however many plain wrappers sit between it and the panel — is
        // the panel's list, and a wrapper that pads again is exactly the defect this catches.
        const content = t.parentElement?.parentElement?.getBoundingClientRect();
        if (!content) continue;
        let boxed = false;
        for (let a = t.parentElement?.parentElement?.parentElement; a && a !== panel; a = a.parentElement) {
          const cs = getComputedStyle(a);
          const parentDisplay = a.parentElement ? getComputedStyle(a.parentElement).display : "";
          // A side pane (a narrower box that scrolls on its own — the seam band) is a column too.
          const sidePane = cs.overflowX !== "visible" && a.getBoundingClientRect().width < p.width * 0.9;
          if (parseFloat(cs.borderLeftWidth) > 0 || parentDisplay.includes("grid") || sidePane) boxed = true;
        }
        if (boxed) continue;
        tables++;
        const cell = t.querySelector<HTMLElement>("thead tr:first-child > :first-child");
        if (Math.abs(r.left - p.left) > 1)
          bad.push({ surface, what: `table box starts ${Math.round(r.left - p.left)}px in from the edge` });
        const rightEdge = content.right + gutter;
        if (r.right < rightEdge - 1)
          bad.push({
            surface,
            what: `table box stops ${Math.round(rightEdge - r.right)}px short of the edge`,
          });
        if (cell) {
          const cs = getComputedStyle(cell);
          const text =
            cell.getBoundingClientRect().left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
          if (Math.abs(text - textEdge) > 2)
            bad.push({
              surface,
              what: `first column text at ${Math.round(text - p.left)}px, gutter is ${gutter}px`,
            });
        }
      }
    }
    return { tables, bad };
  }, surface);
}

async function settle(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  // Fonts are part of the thing under test: read the computed style after the faces settle.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

test.describe("ADR-0106 — the Workbench speaks one family, and its rules run edge to edge", () => {
  test.setTimeout(480_000);

  test("every Workbench tab and editor tab paints in IBM Plex Sans; Roboto only on the five roles", async ({
    page,
  }) => {
    const visited = new Set<string>();
    const findings: Finding[] = [];
    const perSurface: Record<string, number> = {};
    let walked = 0;
    const edgeFindings: EdgeFinding[] = [];
    let tablesMeasured = 0;

    async function walk(path: string) {
      if (visited.has(path)) return;
      visited.add(path);
      await settle(page, path);
      // A route that bounced (a tab the instance does not offer) is not a surface. A bounce OUT
      // of the Workbench is a lost session, and auditing the sign-in page would report the
      // site's own faces as Workbench violations — so that is a failure with its real reason.
      const landed = new URL(page.url()).pathname;
      if (!landed.startsWith("/workbench"))
        throw new Error(`${path} landed on ${landed} — the admin session was lost`);
      if (landed !== path && visited.has(landed)) return;
      const r = await auditSurface(page, path);
      walked += r.walked;
      perSurface[path] = r.walked;
      findings.push(...r.bad);
      const e = await auditEdges(page, path);
      tablesMeasured += e.tables;
      edgeFindings.push(...e.bad);
      // Secondary tab rows (Site's Audience · Brand · …, Images' Galleries · Images) appear
      // only on their parent, so each surface is asked for the tabs it shows.
      for (const href of await tabHrefs(page)) {
        if (!visited.has(href)) await walk(href);
        if (new URL(page.url()).pathname !== path) await settle(page, path);
      }
    }

    // 1. The top-level Workbench and every tab (and sub-tab) it links to.
    await walk("/workbench");
    // Direct-URL surfaces that are no longer tabs but are still Workbench (tags, alterations).
    for (const extra of ["/workbench/tags", "/workbench/alterations"]) await walk(extra);

    // 2. The per-page editor: every page the Pages list links an editor for (home, the plain
    //    pages, and the module pages — the shop's and the blog's Module tabs are where the
    //    module admin surfaces live), with every editor tab each one shows.
    await settle(page, "/workbench");
    const tabs = new Set(await tabHrefs(page));
    const editors = await page.evaluate(
      (tabs) =>
        Array.from(document.querySelectorAll<HTMLAnchorElement>("table a[href^='/workbench/']"))
          .map((a) => ({
            path: new URL(a.href).pathname,
            module: /module/i.test(a.closest("tr")?.textContent ?? ""),
          }))
          .filter(
            (e, i, all) =>
              /^\/workbench\/[^/]+$/.test(e.path) &&
              !tabs.includes(e.path) &&
              all.findIndex((x) => x.path === e.path) === i,
          ),
      [...tabs],
    );
    // Every module page (each module's admin lives in its page's tabs) and the first three plain
    // pages: the editor's tabs are the same for every plain page, so a fixture-heavy instance
    // does not turn one more page into five more identical surfaces.
    const plain = editors.filter((e) => !e.module).slice(0, 3);
    const modules = editors.filter((e) => e.module);
    for (const editor of ["/workbench/home", ...[...modules, ...plain].map((e) => e.path)])
      await walk(editor);

    const report = findings.map(
      (f) => `${f.surface}  <${f.tag}> "${f.text}"  → ${f.family || "(none)"}  [${f.why}]`,
    );
    test.info().annotations.push({
      type: "walked",
      description: `${walked} text-bearing elements on ${visited.size} surfaces: ${JSON.stringify(perSurface)}`,
    });
    console.log(
      `[one-family] walked ${walked} elements on ${visited.size} surfaces; ${findings.length} violations`,
    );

    // The guard must have looked at something real: at least the Pages list, one Site tab and
    // one editor tab, each carrying text.
    expect(visited.size, "surfaces visited").toBeGreaterThanOrEqual(8);
    expect(walked, "text-bearing elements walked").toBeGreaterThanOrEqual(400);
    expect(report, `${findings.length} element(s) not in the Workbench family`).toEqual([]);
    // Edge to edge: the lists were measured (every Workbench list is the Table primitive now,
    // ADR-0105), and none brought its own inset back.
    console.log(`[edge-to-edge] measured ${tablesMeasured} lists; ${edgeFindings.length} inset`);
    expect(tablesMeasured, "Table-primitive lists measured edge to edge").toBeGreaterThanOrEqual(5);
    expect(
      edgeFindings.map((f) => `${f.surface}  ${f.what}`),
      "lists whose rules do not run edge to edge",
    ).toEqual([]);
  });
});
