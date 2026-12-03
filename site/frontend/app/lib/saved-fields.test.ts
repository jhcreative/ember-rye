// v1.1.3 cold review #2 — the byline (0209) and the Published date (0454) ride a save only when
// changed, and "changed" must mean changed from what the SERVER holds now, not from what the
// page loaded with (the editor never revalidates its loader after its own PUT). Each case is a
// sequence of saves in one editor session, threading what each save leaves on the server.

import { describe, expect, it } from "vitest";
import { reseedFrom, saveFieldPatches, savedFieldsOf, type SavedFields } from "./saved-fields";

const TODAY = "2026-10-22";
type Edit = { byline: string; published_on: string; status?: "draft" | "published" };

/** Run saves in order; return what each one sent for the two fields. */
function session(start: SavedFields, edits: Edit[]) {
  let saved = start;
  return edits.map((e) => {
    const r = saveFieldPatches(e, saved, e.status, TODAY);
    saved = r.after; // the save landed
    return { byline_initial: r.byline_initial, ...r.published };
  });
}

const draft = savedFieldsOf({ byline: "Heather", published_at: null, status: "draft" });

describe("the byline (0209)", () => {
  it("A→B then B→A sends A back (it used to send nothing, and the server kept B)", () => {
    const sent = session(draft, [
      { byline: "John", published_on: "" },
      { byline: "Heather", published_on: "" },
    ]);
    // The action's bylinePatch compares against byline_initial: John, then Heather is a change.
    expect(sent.map((s) => s.byline_initial)).toEqual(["Heather", "John"]);
  });
  it("an unchanged byline is compared against the latest saved one", () => {
    const sent = session(draft, [{ byline: "John", published_on: "" }, { byline: "John", published_on: "" }]);
    expect(sent[1].byline_initial).toBe("John"); // → bylinePatch sends nothing the second time
  });
});

describe("the Published date (0454)", () => {
  it("setting then clearing a draft's date sends the null", () => {
    const sent = session(draft, [
      { byline: "Heather", published_on: "2025-05-15" },
      { byline: "Heather", published_on: "" },
    ]);
    expect(sent[0]).toMatchObject({ published_at: "2025-05-15T12:00:00Z" });
    expect(sent[1]).toMatchObject({ published_at: null });
  });

  it("A→B then B→A sends A again", () => {
    const dated = savedFieldsOf({ byline: null, published_at: "2025-05-15T12:00:00Z", status: "draft" });
    const sent = session(dated, [
      { byline: "", published_on: "2025-06-01" },
      { byline: "", published_on: "2025-05-15" },
    ]);
    expect(sent[1]).toMatchObject({ published_at: "2025-05-15T12:00:00Z" });
  });

  it("a page published this session is published: clearing its date sends nothing (AC-6)", () => {
    const sent = session(draft, [
      { byline: "Heather", published_on: "2025-05-15", status: "published" },
      { byline: "Heather", published_on: "" },
    ]);
    expect("published_at" in sent[1]).toBe(false);
  });

  it("a dated draft published this session keeps its date when the field is cleared (AC-6)", () => {
    const dated = savedFieldsOf({ byline: null, published_at: "2025-05-15T12:00:00Z", status: "draft" });
    const sent = session(dated, [
      { byline: "", published_on: "2025-05-15", status: "published" },
      { byline: "", published_on: "" },
    ]);
    expect("published_at" in sent[1]).toBe(false); // the lane sent null: the loader said draft
  });

  it("a future day is not sent, so the server still holds the old one", () => {
    const sent = session(draft, [
      { byline: "Heather", published_on: "2030-01-01" },
      { byline: "Heather", published_on: "" },
    ]);
    expect("published_at" in sent[0]).toBe(false);
    expect("published_at" in sent[1]).toBe(false); // nothing to clear: the server never had it
  });
});

describe("savedFieldsOf", () => {
  it("reads the loader's page as the first saved state", () => {
    expect(savedFieldsOf({ byline: null, published_at: "2025-05-15T12:00:00Z", status: "published" })).toEqual({
      byline: "",
      publishedOn: "2025-05-15",
      status: "published",
    });
  });
});

// Second cold review #4 — the reseed must not take a stale loader answer. A→B lands; a
// revalidation that read before our save answers A afterwards; the base became A, so changing
// back to A sent nothing and the server kept B.
describe("reseedFrom — which loader answers may replace the saved state", () => {
  const T0 = "2026-10-22T21:27:31.204518Z";
  const T1 = "2026-10-22T21:33:13.881002Z";
  it("a revalidation OLDER than our last landed save is stale: keep the saved state", () => {
    expect(reseedFrom({ slug: "post", landed: T1 }, "post", T0)).toBe(false);
  });
  it("one at or after our last landed save is the server's word", () => {
    expect(reseedFrom({ slug: "post", landed: T1 }, "post", T1)).toBe(true);
    expect(reseedFrom({ slug: "post", landed: T0 }, "post", T1)).toBe(true);
  });
  it("a new address, or nothing landed yet, always reseeds", () => {
    expect(reseedFrom({ slug: "untitled-post-x", landed: T1 }, "post", T0)).toBe(true);
    expect(reseedFrom({ slug: "post", landed: null }, "post", T0)).toBe(true);
  });
  it("the A→B→(stale A)→A sequence sends A back", () => {
    let saved = savedFieldsOf({ byline: "A", published_at: null, status: "draft" });
    let r = saveFieldPatches({ byline: "B", published_on: "" }, saved, undefined, "2026-10-22");
    saved = r.after; // B landed at T1
    const stale = savedFieldsOf({ byline: "A", published_at: null, status: "draft" }); // read at T0
    if (reseedFrom({ slug: "post", landed: T1 }, "post", T0)) saved = stale;
    r = saveFieldPatches({ byline: "A", published_on: "" }, saved, undefined, "2026-10-22");
    expect(r.byline_initial).toBe("B"); // so the action's bylinePatch sends A
  });
});
