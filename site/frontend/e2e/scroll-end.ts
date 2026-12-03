// BACKLOG-0449 — the scroll-end measure, shared by the core walk (workbench-scroll-end.spec.ts)
// and the blog module's console spec (blog-console-scroll-end.spec.ts, vendored beside it).
//
// Per scroll frame (the tab panel, and each Table's own scroller): the distance it can scroll is at
// most how far its CONTENT reaches past it, plus its own bottom padding, ±1px. Content is every
// rendered box bigger than 1×1, so a visually hidden span (the escape 0449 found) is not content.
import { expect, type Page } from "@playwright/test";

interface FrameReport {
  frame: string;
  scrollable: number;
  allowed: number;
}

/** Every scroll frame on the screen, scrolled to its end: how far it scrolls vs how far its content reaches. */
export async function frames(page: Page): Promise<FrameReport[]> {
  return page.evaluate(() => {
    const list = [
      ...document.querySelectorAll<HTMLElement>(".tlr-admin-tabpanel"),
      ...[...document.querySelectorAll<HTMLElement>("[data-tlr-table]")].map(
        (t) => t.parentElement!,
      ),
    ];
    return list.map((frame) => {
      frame.scrollTop = 0;
      const top = frame.getBoundingClientRect().top + frame.clientTop;
      let reach = 0;
      for (const el of frame.querySelectorAll<HTMLElement>("*")) {
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) continue; // not content: hidden text, a zero box
        if (getComputedStyle(el).visibility === "hidden") continue;
        // A box inside a nested scroll frame only reaches as far as that frame shows.
        const inner = el.parentElement?.closest<HTMLElement>(
          ".tlr-admin-tabpanel, div:has(> [data-tlr-table])",
        );
        const bottom =
          inner && inner !== frame && frame.contains(inner)
            ? Math.min(r.bottom, inner.getBoundingClientRect().bottom)
            : r.bottom;
        reach = Math.max(reach, bottom - top);
      }
      const pad = parseFloat(getComputedStyle(frame).paddingBottom) || 0;
      return {
        frame: frame.className.toString().slice(0, 40) || frame.tagName,
        scrollable: frame.scrollHeight - frame.clientHeight,
        allowed: Math.max(0, Math.ceil(reach + pad - frame.clientHeight)),
      };
    });
  });
}

export async function expectStopsAtContent(page: Page, where: string) {
  await page.waitForLoadState("networkidle");
  await expect(
    page.locator("[aria-busy='true']"),
    `${where}: loaded`,
  ).toHaveCount(0); // not the skeleton (0451)
  await page.waitForTimeout(300); // a console's rows land after its fetch
  for (const f of await frames(page)) {
    expect(
      f.scrollable,
      `${where}: ${f.frame} scrolls ${f.scrollable}px; its content reaches ${f.allowed}px past it`,
    ).toBeLessThanOrEqual(f.allowed + 1);
  }
}
