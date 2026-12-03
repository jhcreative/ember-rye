import { expect, test, type Page } from "@playwright/test";

// ADR-0105, "Canon, 2026-09-30" — ONE GAP BETWEEN THE TAB BAR AND THE FIRST TITLE, on every tab.
//
// John, 2026-09-30: "make the white space above title below tabs consistent on every tab."
//
// The space under the last tab bar is one token, `--tlr-wb-tab-gap`, applied by the layout
// that owns the bar (the tab panel, SectionTabs, the Images tab's bar) — never by a page. This
// spec measures what the browser draws: on every Workbench tab and every per-page editor tab it
// can reach from the tab bars (the ADR-0106 font guard's discovery — nothing is named, so a tab
// added or moved later is walked without editing this file), the distance from the bottom of
// the lowest tab bar to the top of the first thing under it. Every one must equal the token,
// ±1px, at a desktop and a phone width. It also asserts it walked enough tabs to mean something.
//
// A TAB BAR is a <nav> whose /workbench links go to DIFFERENT paths. The Audience period switch
// is a <nav> of /workbench links too, but they differ only in their query: it filters a view, it
// does not switch one, so it is content under the bar (the filter row beside the title), not a bar.
//
// THE FIRST THING is the topmost visible, in-flow, text-bearing element, control or framed box in
// the tab's panel below the bar — a title, a table toolbar, a form's first label, a segmented
// control's frame. Absolutely placed chrome
// (the page editor's floating Publish/View cluster) is not in the flow and is skipped.

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

type Gap = { path: string; width: number; gap: number | null; token: number; first: string };

async function measure(page: Page, path: string, width: number): Promise<Gap> {
  return page.evaluate(
    ({ path, width }) => {
      const tokenRaw = getComputedStyle(document.body).getPropertyValue("--tlr-wb-tab-gap").trim();
      const probe = document.createElement("div");
      probe.style.cssText = `position:absolute;visibility:hidden;height:${tokenRaw || "0px"}`;
      document.body.append(probe);
      const token = probe.getBoundingClientRect().height;
      probe.remove();

      const visible = (el: Element) => {
        if (!el.getClientRects().length) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== "hidden" && cs.display !== "none";
      };
      const bars = Array.from(document.querySelectorAll<HTMLElement>("nav")).filter((nav) => {
        if (!visible(nav)) return false;
        // The header breadcrumb is not a tab bar, even when it links two paths ("‹ All pages",
        // and a module pillar's "Page settings", BACKLOG-0283a). A Tab primitive bar is a bar
        // even with one tab (a pillar whose module claims no tabs, e.g. Blog's "Posts").
        if (nav.matches("[aria-label='Breadcrumb']")) return false;
        if (nav.matches("[aria-label='Page sections'], [aria-label='Editor sections']")) return true;
        const paths = new Set(
          Array.from(nav.querySelectorAll<HTMLAnchorElement>("a[href^='/workbench']")).map(
            (a) => new URL(a.href).pathname,
          ),
        );
        return paths.size > 1;
      });
      if (!bars.length) return { path, width, gap: null, token, first: "no tab bar" };
      const barBottom = Math.max(...bars.map((b) => b.getBoundingClientRect().bottom));

      // The innermost visible tab panel is the tab's own surface.
      const panels = Array.from(document.querySelectorAll<HTMLElement>(".tlr-admin-tabpanel")).filter(
        (p) => visible(p) && !p.querySelector(".tlr-admin-tabpanel"),
      );
      const panel = panels[0];
      if (!panel) return { path, width, gap: null, token, first: "no tab panel" };

      let best: { top: number; label: string } | null = null;
      for (const el of Array.from(panel.querySelectorAll<HTMLElement>("*"))) {
        if (bars.some((b) => b.contains(el) || el.contains(b))) continue;
        if (!visible(el)) continue;
        if (el.closest("dialog, [hidden], [aria-hidden='true']")) continue;
        const isControl = el.matches(
          "input:not([type=hidden]), select, textarea, button, img, svg, canvas, table",
        );
        const ownText = Array.from(el.childNodes).some(
          (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "",
        );
        // A drawn box counts from its border: a segmented control's frame is where it starts,
        // not the label a pixel inside it.
        const cs = getComputedStyle(el);
        // …and so does a FILLED box (a preview surface on its own ground, e.g. Fine Print's footer
        // stage): it visibly starts at its edge, not at the field 10px inside its padding.
        const parentBg = el.parentElement ? getComputedStyle(el.parentElement).backgroundColor : "";
        // Not a sticky band (the media tabs' pinned header sits flush under the bar by design;
        // its first text is what the gap is measured to, as before).
        const filled =
          cs.position !== "sticky" &&
          cs.backgroundColor !== "rgba(0, 0, 0, 0)" &&
          cs.backgroundColor !== "transparent" &&
          cs.backgroundColor !== parentBg;
        const framed =
          (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none") || filled;
        if (!isControl && !ownText && !framed) continue;
        // Out of the flow: absolutely placed or fixed chrome (and anything inside it).
        let placed = false;
        for (let a: HTMLElement | null = el; a && a !== panel; a = a.parentElement) {
          const pos = getComputedStyle(a).position;
          if (pos === "absolute" || pos === "fixed") placed = true;
        }
        if (placed) continue;
        const top = el.getBoundingClientRect().top;
        if (top < barBottom - 1) continue;
        if (!best || top < best.top - 0.5)
          best = {
            top,
            label: `<${el.tagName.toLowerCase()}> "${(el.textContent || el.getAttribute("placeholder") || "").trim().slice(0, 30)}"`,
          };
      }
      if (!best) return { path, width, gap: null, token, first: "nothing under the bar" };
      return { path, width, gap: Math.round((best.top - barBottom) * 10) / 10, token, first: best.label };
    },
    { path, width },
  );
}

// The ADR-0106 guard's discovery: every /workbench link in a tab bar, by path.
async function tabHrefs(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLAnchorElement>(
        "nav a[href^='/workbench'], [role='tablist'] a[href^='/workbench']",
      ),
    ).map((a) => new URL(a.href).pathname),
  );
}

async function settle(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

test.describe("ADR-0105 canon — one gap between the tab bar and the first title", () => {
  test.setTimeout(480_000);

  test("every Workbench tab and editor tab opens its content the same distance under the bar", async ({
    page,
  }) => {
    const gaps: Gap[] = [];
    for (const size of WIDTHS) {
      await page.setViewportSize(size);
      const visited = new Set<string>();

      async function walk(path: string) {
        if (visited.has(path)) return;
        visited.add(path);
        await settle(page, path);
        const landed = new URL(page.url()).pathname;
        if (!landed.startsWith("/workbench"))
          throw new Error(`${path} landed on ${landed} — the admin session was lost`);
        if (landed !== path && visited.has(landed)) return;
        visited.add(landed);
        gaps.push(await measure(page, landed, size.width));
        for (const href of await tabHrefs(page)) {
          if (!visited.has(href)) await walk(href);
          if (new URL(page.url()).pathname !== landed) await settle(page, landed);
        }
      }

      await walk("/workbench");
      // The per-page editor: home, the module pages (their tabs are the module's admin), and one
      // plain page — a plain page's tabs are the same on every plain page.
      await settle(page, "/workbench/content");
      const tabs = new Set(await tabHrefs(page));
      const editors = await page.evaluate(
        (tabs) =>
          Array.from(document.querySelectorAll<HTMLAnchorElement>("table a[href^='/workbench/']"))
            // A module page's row links its Module tab (/workbench/shop/module): the editor is
            // the page's own address, and its tab bar leads to the rest.
            .map((a) => ({
              path: new URL(a.href).pathname.split("/").slice(0, 3).join("/"),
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
      const plain = editors.filter((e) => !e.module).slice(0, 1);
      const modules = editors.filter((e) => e.module);
      for (const editor of ["/workbench/home", ...[...modules, ...plain].map((e) => e.path)])
        await walk(editor);
    }

    const lines = gaps.map(
      (g) => `${g.width}  ${g.path}  gap=${g.gap}  (token ${g.token})  first=${g.first}`,
    );
    console.log(`[tab-gap]\n${lines.join("\n")}`);
    test.info().annotations.push({ type: "gaps", description: lines.join("\n") });

    const desktop = gaps.filter((g) => g.width === 1440);
    expect(desktop.length, "tabs walked at the desktop width").toBeGreaterThanOrEqual(15);
    const measured = gaps.map((g) => g.gap ?? NaN);
    expect(
      Math.max(...measured) - Math.min(...measured),
      "spread between the widest and the narrowest gap, px",
    ).toBeLessThanOrEqual(1);
    const token = gaps[0]?.token ?? 0;
    expect(token, "--tlr-wb-tab-gap is defined").toBeGreaterThan(0);
    const off = gaps.filter((g) => g.gap === null || Math.abs(g.gap - g.token) > 1);
    expect(
      off.map((g) => `${g.width}  ${g.path}  gap=${g.gap}  first=${g.first}`),
      `tabs whose first title is not ${token}px under the bar`,
    ).toEqual([]);
  });
});
