/**
 * BACKLOG-0403 — the Tags tab writes the feature-layout flag the way the API expects it.
 *
 * Create sends the flag only when ticked (unticked is the column's NULL); an edit ALWAYS sends it,
 * because the form always shows its current value — an untick must reach the API as `false`,
 * where an omitted key would leave the podcast tag flagged.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { action } from "./workbench.content.tags";

const API = "http://backend:8000";

/** Runs the action with these form fields; returns the JSON body the backend received. */
async function bodySent(fields: Record<string, string>): Promise<Record<string, unknown>> {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 200 });
    }),
  );
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const request = new Request("https://example.com/workbench/content/tags", {
    method: "POST",
    body: form,
  });
  await (action as (a: never) => Promise<unknown>)({
    request,
    context: { apiUrl: API },
    params: {},
  } as never);
  expect(sent).toHaveLength(1);
  return sent[0];
}

afterEach(() => vi.unstubAllGlobals());

describe("Tags tab — feature layout (BACKLOG-0403)", () => {
  it("create: ticked sends true; unticked omits the key (NULL = off)", async () => {
    const on = await bodySent({ intent: "create", slug: "podcast", name: "Podcast", feature_layout: "on" });
    expect(on.feature_layout).toBe(true);
    const off = await bodySent({ intent: "create", slug: "events", name: "Events" });
    expect("feature_layout" in off).toBe(false);
  });

  it("update: always sends the flag — ticked true, unticked false", async () => {
    const on = await bodySent({ intent: "update", slug: "podcast", name: "Podcast", feature_layout: "on" });
    expect(on.feature_layout).toBe(true);
    const off = await bodySent({ intent: "update", slug: "podcast", name: "Podcast" });
    expect(off.feature_layout).toBe(false);
  });
});

describe("Tags tab — the cover lightbox (BACKLOG-0503)", () => {
  it("create: on is the default, so only an untick under the feature layout is sent", async () => {
    const on = await bodySent({ intent: "create", slug: "pieces", name: "Pieces", feature_layout: "on", feature_lightbox: "on" });
    expect("feature_lightbox" in on).toBe(false);
    const off = await bodySent({ intent: "create", slug: "notes", name: "Notes", feature_layout: "on" });
    expect(off.feature_lightbox).toBe(false);
    const noLayout = await bodySent({ intent: "create", slug: "events", name: "Events" });
    expect("feature_lightbox" in noLayout).toBe(false);
  });

  it("update: sent with the feature layout on; left alone (omitted) while the layout is off", async () => {
    const on = await bodySent({ intent: "update", slug: "pieces", name: "Pieces", feature_layout: "on", feature_lightbox: "on" });
    expect(on.feature_lightbox).toBe(true);
    const off = await bodySent({ intent: "update", slug: "pieces", name: "Pieces", feature_layout: "on" });
    expect(off.feature_lightbox).toBe(false);
    const hidden = await bodySent({ intent: "update", slug: "pieces", name: "Pieces" });
    expect("feature_lightbox" in hidden).toBe(false);
  });
});

describe("Tags tab — the composition (BACKLOG-0505)", () => {
  it("create: text-led is the default, so only image-led under the feature layout is sent", async () => {
    const led = await bodySent({ intent: "create", slug: "pieces", name: "Pieces", feature_layout: "on", feature_lightbox: "on", feature_variant: "image-led" });
    expect(led.feature_variant).toBe("image-led");
    const text = await bodySent({ intent: "create", slug: "notes", name: "Notes", feature_layout: "on", feature_lightbox: "on", feature_variant: "text-led" });
    expect("feature_variant" in text).toBe(false);
  });

  it("update: sent with the layout on (text-led or image-led); left alone while it is off", async () => {
    const led = await bodySent({ intent: "update", slug: "pieces", name: "Pieces", feature_layout: "on", feature_variant: "image-led" });
    expect(led.feature_variant).toBe("image-led");
    const text = await bodySent({ intent: "update", slug: "pieces", name: "Pieces", feature_layout: "on", feature_variant: "text-led" });
    expect(text.feature_variant).toBe("text-led");
    const hidden = await bodySent({ intent: "update", slug: "pieces", name: "Pieces", feature_variant: "image-led" });
    expect("feature_variant" in hidden).toBe(false);
  });
});
