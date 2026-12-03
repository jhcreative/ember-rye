import { expect, test } from "@playwright/test";

import { walkWorkbench } from "./workbench-walk";

// ADR-0105 canon rule 6 (John, 2026-10-01): "never let wayfinding (titles) and actions (buttons)
// scroll out of sight and leave user without context".
//
// On every Workbench tab and per-page editor tab the shared walk can reach (nothing is named, so a
// tab added later is walked without editing this file), at a desktop width and a SHORT height so
// most views must scroll: scroll every scroller to its end, then the title of whatever section is
// in view must still be on screen and the topmost thing at its own centre (pinned, not merely
// painted under something else). The same for every visible action row (`.tlr-admin-actions`, a
// WorkbenchSection head) that is inside a scroller whose content is on screen.
//
// At a desktop and a phone width (BACKLOG-0302, John 2026-10-01: "yes house style should broadly
// translate to phones").
const SIZES = [
  { width: 1440, height: 600 },
  { width: 390, height: 700 },
];

type Miss = { path: string; what: string };

for (const size of SIZES)
  test(`every tab keeps its title in sight after scrolling to the end, at ${size.width}×${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    test.setTimeout(240_000);
    const misses: Miss[] = [];
    let checked = 0;

    await walkWorkbench(page, async (path) => {
      const found = await page.evaluate((path) => {
        const out: { path: string; what: string }[] = [];
        const panel = document.querySelector(".tlr-admin-tabpanel");
        if (!panel) return { out, checked: 0 };
        const visible = (el: Element) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          // > 1, not > 0: a visually-hidden heading (1×1, clipped) names a view for a screen reader
          // only — the Audience tabs carry no visible title by design (John, 2026-10-02), and the
          // tab that names them is pinned with the row.
          return (
            r.width > 1 &&
            r.height > 1 &&
            cs.visibility !== "hidden" &&
            cs.display !== "none"
          );
        };
        if (!Array.from(panel.querySelectorAll("h1, h2")).some(visible))
          return { out, checked: 0 };
        // Only a view that actually scrolls is a test of pinning.
        const scrollers = Array.from(
          document.querySelectorAll<HTMLElement>("*"),
        ).filter(
          (el) =>
            el.scrollHeight > el.clientHeight + 4 &&
            /auto|scroll/.test(getComputedStyle(el).overflowY),
        );
        if (!scrollers.length) return { out, checked: 0 };
        for (const el of scrollers) el.scrollTop = el.scrollHeight;
        const onTop = (el: HTMLElement) => {
          const r = el.getBoundingClientRect();
          if (r.bottom <= 0 || r.top >= window.innerHeight) return false;
          const hit = document.elementFromPoint(
            r.left + Math.min(8, r.width / 2),
            r.top + r.height / 2,
          );
          return !!hit && (hit === el || el.contains(hit));
        };
        // WHERE AM I? The content in the middle of the scroller now, and the nearest heading that
        // names it: the first h1/h2 of the closest ancestor that has one before that content. A
        // tab can hold several titled sections (Shop → Orders holds Orders, After a paid order,
        // Product pages); at the end of the scroll it is the one in view that must keep its title.
        const box = (panel as HTMLElement).getBoundingClientRect();
        const probe = document.elementFromPoint(
          box.left + Math.min(120, box.width / 3),
          Math.min(window.innerHeight, box.bottom) - 40,
        );
        // Every heading that names what is in view: at each level from the probe up, the headings
        // that come before it. Context holds if ANY of them is still in sight (a view title pinned
        // above a sub-section heading that scrolled is still "where am I"); it is lost only when
        // none is.
        const naming: HTMLElement[] = [];
        for (
          let el = probe;
          el && el !== panel.parentElement;
          el = el.parentElement
        )
          for (const h of Array.from(
            el.querySelectorAll<HTMLElement>("h1, h2"),
          ))
            if (
              visible(h) &&
              !h.closest("dialog") &&
              !naming.includes(h) &&
              probe &&
              (h.contains(probe) ||
                !!(
                  h.compareDocumentPosition(probe) &
                  Node.DOCUMENT_POSITION_FOLLOWING
                ))
            )
              naming.push(h);
        if (naming.length && !naming.some(onTop))
          out.push({
            path,
            what: `no title in sight; nearest was "${naming[0].textContent?.trim().slice(0, 40)}"`,
          });
        for (const row of Array.from(
          document.querySelectorAll<HTMLElement>(
            ".tlr-admin-actions, .tlr-wb-section-head",
          ),
        )) {
          if (!visible(row) || row.closest("dialog:not([open])")) continue;
          // An action belongs to its own section (a WorkbenchSection, or the form a closing row
          // ends); it must stay in sight only while that section is on screen.
          const owner = (row.closest(".tlr-wb-section") ??
            row.parentElement) as HTMLElement;
          const o = owner.getBoundingClientRect();
          const view = (panel as HTMLElement).getBoundingClientRect();
          if (
            o.bottom <= Math.max(0, view.top) + 1 ||
            o.top >= Math.min(window.innerHeight, view.bottom) - 1
          )
            continue;
          const control = row.querySelector<HTMLElement>(
            "button, a, [role='switch']",
          );
          if (control && !onTop(control))
            out.push({
              path,
              what: `action "${control.textContent?.trim().slice(0, 30)}" scrolled out of sight`,
            });
        }
        return { out, checked: 1 };
      }, path);
      misses.push(...found.out);
      checked += found.checked;
    });

    console.log(
      `[wayfinding ${size.width}] ${checked} scrolling views checked\n${misses.map((m) => `${m.path}  ${m.what}`).join("\n")}`,
    );
    expect(
      checked,
      `views that scroll at ${size.width}×${size.height}, so pinning was really tested`,
    ).toBeGreaterThanOrEqual(5);
    expect(misses, "titles and actions that scrolled out of sight").toEqual([]);
  });
