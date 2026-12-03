// BACKLOG-0454 AC-3 — the day is the day. The Workbench stores a chosen Published date at
// 12:00 UTC, so the post's card on the blog index and its row in the Posts console both read the
// same calendar day for a reader anywhere from UTC−11 to UTC+11.
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatIndexDate } from "./blog-index";
import { fetchPostRows } from "./blog-api";

const ZONES = ["Pacific/Pago_Pago", "UTC", "Pacific/Noumea"] as const; // UTC−11, UTC, UTC+11
const ORIGINAL_TZ = process.env.TZ;

afterEach(() => {
  process.env.TZ = ORIGINAL_TZ;
  vi.unstubAllGlobals();
});

describe.each(ZONES)("2025-05-15 at 12:00 UTC, read in %s", (zone) => {
  it('is "May 15, 2025" on the blog index card', () => {
    process.env.TZ = zone;
    expect(formatIndexDate("2025-05-15T12:00:00Z")).toBe("May 15, 2025");
  });

  it('is "May 15, 2025" in the Posts console', async () => {
    process.env.TZ = zone;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              items: [
                {
                  page_id: "p1",
                  slug: "ep6",
                  title: "Episode 6",
                  status: "published",
                  published_at: "2025-05-15T12:00:00Z",
                  created_at: "2026-10-22T09:00:00Z",
                  card_media_id: null,
                  card_focal_x: null,
                  card_focal_y: null,
                  tags: [],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );
    const [row] = await fetchPostRows();
    expect(row.dateLabel).toBe("May 15, 2025");
    expect(row.dateSort).toBe("2025-05-15T12:00:00.000Z");
  });
});
