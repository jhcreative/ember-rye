import { expect, test } from "@playwright/test";

import { CHART_OFF, TRAFFIC_TABLE_ONLY } from "./traffic-view";
import { settle } from "./workbench-walk";

// BACKLOG-0284 AC-2: the house chart keeps its shape. At a phone, a laptop and a desktop width,
// every `block` Trend on Audience → Traffic draws at the same height:width as its 360×84
// viewBox (±1px) and never wider than 360px: the same slope on every screen. The old sparkline
// stretched to the column and was 32px tall whatever the width.
//
// It holds on an empty ledger: a row with no series still draws its frame (the axis and the
// baseline), so this is a default-suite spec.

for (const width of [390, 1024, 1440]) {
  test(`at ${width}px every Audience chart keeps the 360×84 shape and never stretches`, async ({
    page,
  }) => {
    test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
    await page.setViewportSize({ width, height: 900 });
    await settle(page, "/workbench/audience");
    const boxes = await page
      .locator('svg[viewBox="0 0 360 84"]')
      .evaluateAll((els) =>
        els
          .map((el) => el.getBoundingClientRect())
          .map((r) => ({ w: r.width, h: r.height })),
      );
    expect(boxes.length, "charts measured").toBeGreaterThanOrEqual(10);
    for (const b of boxes) {
      expect(b.w, "never wider than its viewBox").toBeLessThanOrEqual(360.5);
      expect(
        Math.abs(b.h - (b.w * 84) / 360),
        `height follows width (${b.w}×${b.h})`,
      ).toBeLessThanOrEqual(1);
    }
  });
}
