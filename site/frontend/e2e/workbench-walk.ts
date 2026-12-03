import type { Page } from "@playwright/test";

// The Workbench walk, shared (BACKLOG-0268). This is the ADR-0106 font guard's discovery. The
// tab-gap guard copies it too, and a third copy is where the Rule of Three says to extract.
// It visits every /workbench path linked from a tab bar, then the per-page editors: home, every
// module page, and one plain page. Nothing is named, so a tab added or moved later is walked
// without editing a spec.
//
// `visit` runs once per landed path. The walk throws if the admin session is lost, because a
// walk that silently lands on /login would measure the login page and pass.

export async function tabHrefs(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLAnchorElement>(
        "nav a[href^='/workbench'], [role='tablist'] a[href^='/workbench']",
      ),
    ).map((a) => new URL(a.href).pathname),
  );
}

export async function settle(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

export async function walkWorkbench(
  page: Page,
  visit: (landed: string) => Promise<void>,
): Promise<number> {
  const visited = new Set<string>();

  async function walk(path: string) {
    if (visited.has(path)) return;
    visited.add(path);
    await settle(page, path);
    const landed = new URL(page.url()).pathname;
    if (!landed.startsWith("/workbench"))
      throw new Error(
        `${path} landed on ${landed} — the admin session was lost`,
      );
    if (landed !== path && visited.has(landed)) return;
    visited.add(landed);
    await visit(landed);
    for (const href of await tabHrefs(page)) {
      if (!visited.has(href)) await walk(href);
      if (new URL(page.url()).pathname !== landed) await settle(page, landed);
    }
  }

  await walk("/workbench");
  await settle(page, "/workbench/content");
  const tabs = new Set(await tabHrefs(page));
  const editors = await page.evaluate(
    (tabs) =>
      Array.from(
        document.querySelectorAll<HTMLAnchorElement>(
          "table a[href^='/workbench/']",
        ),
      )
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
  for (const editor of [
    "/workbench/home",
    ...[...modules, ...plain].map((e) => e.path),
  ])
    await walk(editor);
  return visited.size;
}

// BACKLOG-0268: what the 390px guard measures on one landed path (see its spec's header).
export type Finding = { path: string; what: string };

export async function measure(page: Page, path: string): Promise<Finding[]> {
  return page.evaluate((path) => {
    const out: { path: string; what: string }[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth + 1)
      out.push({
        path,
        what: `page scrolls sideways: ${root.scrollWidth} > ${window.innerWidth}`,
      });

    const visible = (el: Element) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none";
    };
    // BACKLOG-0303: a control CLIPPED past the edge is invisible to the scrollWidth checks (nothing
    // scrolls, it is simply cut off: the page editor's Design control read "Text B…" at 390px).
    // Any visible control whose box runs past the viewport is a finding. Inside a scroller that is
    // meant to scroll sideways (a table's, a declared exception) it is that scroller's business.
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>(
        "button, input:not([type='hidden']), select, textarea, [role='radio'], [role='combobox']",
      ),
    )) {
      if (
        !visible(el) ||
        el.closest("dialog:not([open]), table, [data-tlr-table-exception]")
      )
        continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > window.innerWidth + 1 || r.left < -1) {
        out.push({
          path,
          what: `control "${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("name") || el.tagName).trim().slice(0, 30)}" runs off the edge: ${Math.round(r.left)}–${Math.round(r.right)} of ${window.innerWidth}`,
        });
        return out;
      }
    }
    for (const table of Array.from(document.querySelectorAll("table"))) {
      if (
        !visible(table) ||
        table.closest("[data-tlr-table-exception], dialog:not([open])")
      )
        continue;
      let box: HTMLElement | null = table.parentElement;
      while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowX))
        box = box.parentElement;
      const name =
        table.querySelector("caption")?.textContent?.trim() ||
        table.querySelector("th")?.textContent?.trim() ||
        table.className;
      if (box && box.scrollWidth > box.clientWidth + 1)
        out.push({
          path,
          what: `table "${name}" scrolls sideways: ${box.scrollWidth} > ${box.clientWidth}`,
        });
      if (!table.matches("[data-tlr-table]")) continue;
      for (const tr of Array.from(table.querySelectorAll("tbody tr"))) {
        const rowWidth = tr.getBoundingClientRect().width;
        for (const td of Array.from(
          tr.querySelectorAll<HTMLElement>(
            ":scope > td:first-child, :scope > td[data-label]",
          ),
        )) {
          if (!visible(td) || td.hasAttribute("colspan")) continue;
          const w = td.getBoundingClientRect().width;
          if (Math.abs(w - rowWidth) > 1) {
            out.push({
              path,
              what: `table "${name}": a cell is ${Math.round(w)}px in a ${Math.round(rowWidth)}px row`,
            });
            return out;
          }
        }
      }
    }
    return out;
  }, path);
}
