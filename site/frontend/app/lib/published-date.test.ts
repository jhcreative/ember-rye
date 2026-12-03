// BACKLOG-0454 — a post's Published date, set in the Workbench (editor and above).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  PUBLISHED_IN_FUTURE,
  localToday,
  publishedAtPatch,
  publishedOnError,
  publishedOnOf,
} from "./published-date";

describe("publishedOnOf — the stored timestamp as the field's day", () => {
  it.each([
    ["2025-05-15T12:00:00Z", "2025-05-15"],
    // SQLite and some reads return no zone; the column is UTC.
    ["2025-05-15T12:00:00", "2025-05-15"],
    // An imported timestamp keeps its UTC day.
    ["2024-03-01T09:00:00Z", "2024-03-01"],
    [null, ""],
    ["not a date", ""],
  ] as const)("%s → %j", (stored, day) => {
    expect(publishedOnOf(stored)).toBe(day);
  });
});

describe("publishedAtPatch — the PUT fragment (AC-3, AC-6)", () => {
  it("is empty when the day is unchanged, so an author's save never carries the field", () => {
    expect(publishedAtPatch("2025-05-15", "2025-05-15", "published")).toStrictEqual({});
    expect(publishedAtPatch("", "", "draft")).toStrictEqual({});
  });

  it("stores the chosen day at 12:00 UTC, so it reads as that day from UTC−11 to UTC+11 (AC-3)", () => {
    expect(publishedAtPatch("2025-05-15", "2026-10-22", "published", "2026-10-22")).toStrictEqual({
      published_at: "2025-05-15T12:00:00Z",
    });
  });

  it("clears a draft's date, and never a published post's (AC-6)", () => {
    expect(publishedAtPatch("", "2025-05-15", "draft")).toStrictEqual({ published_at: null });
    expect(publishedAtPatch("", "2025-05-15", "published")).toStrictEqual({});
  });

  it("never sends a day after today: it stays on the field with its error (AC-4)", () => {
    expect(publishedAtPatch("2026-10-23", "", "draft", "2026-10-22")).toStrictEqual({});
    expect(publishedAtPatch("2026-10-22", "", "draft", "2026-10-22")).toStrictEqual({
      published_at: "2026-10-22T12:00:00Z",
    });
  });

  it("never sends a value that is not a calendar day", () => {
    expect(publishedAtPatch("2025-13-40", "", "draft")).toStrictEqual({});
    expect(publishedAtPatch("15/05/2025", "", "draft")).toStrictEqual({});
  });
});

describe("publishedOnError — no future dates at the field (AC-4)", () => {
  it.each([
    ["2026-10-23", "2026-10-22", PUBLISHED_IN_FUTURE],
    ["2026-10-22", "2026-10-22", undefined],
    ["2025-05-15", "2026-10-22", undefined],
    ["", "2026-10-22", undefined],
  ] as const)("%s on %s → %s", (value, today, error) => {
    expect(publishedOnError(value, today)).toBe(error);
  });

  // Second cold review #6: the API refuses an editor's OWN today in its first hours at UTC+12..+14
  // (noon UTC of that day is still more than 14 h ahead, and it is not yet that day at UTC+11).
  // The field now refuses in exactly that window, in the API's words, so the two agree.
  it.each([
    ["UTC+12, 00:30 local", "2026-10-22T12:30:00Z", PUBLISHED_IN_FUTURE],
    ["UTC+12, 01:00 local", "2026-10-22T13:00:00Z", undefined],
    ["UTC+13, 01:59 local", "2026-10-22T12:59:00Z", PUBLISHED_IN_FUTURE],
    ["UTC+13, 02:00 local", "2026-10-22T13:00:00Z", undefined],
    ["UTC+14, 02:59 local", "2026-10-22T12:59:00Z", PUBLISHED_IN_FUTURE],
    ["UTC+14, 03:00 local", "2026-10-22T13:00:00Z", undefined],
  ] as const)("their own today (2026-10-23) at %s (%s UTC) → %s", (_where, now, error) => {
    expect(publishedOnError("2026-10-23", "2026-10-23", new Date(now))).toBe(error);
  });

  it("from UTC−11 to UTC+11 their own today is never refused", () => {
    expect(publishedOnError("2026-10-22", "2026-10-22", new Date("2026-10-22T11:00:00Z"))).toBeUndefined(); // −11, 00:00
    expect(publishedOnError("2026-10-22", "2026-10-22", new Date("2026-10-21T13:00:00Z"))).toBeUndefined(); // +11, 00:00
  });

  it("a day the API would refuse is not sent either", () => {
    expect(publishedAtPatch("2026-10-23", "", "draft", "2026-10-23", new Date("2026-10-22T12:30:00Z"))).toStrictEqual({});
  });

  it("says it in the words the API uses", () => {
    expect(PUBLISHED_IN_FUTURE).toBe("A post can't be dated after today.");
  });

  it("today is the reader's own calendar day", () => {
    expect(localToday(new Date(2026, 9, 22, 23, 30))).toBe("2026-10-22");
    expect(localToday(new Date(2026, 0, 5, 0, 1))).toBe("2026-01-05");
  });
});

// The wiring, read from the sources (no DOM test tooling in this tree, by design).

const APP = fileURLToPath(new URL("..", import.meta.url));
const read = (f: string) => readFileSync(join(APP, f), "utf8");

describe("BACKLOG-0454 — the field is wired where a post's metadata is edited", () => {
  it("the Content tab places it beside Address, for a dated item only (AC-1)", () => {
    const src = read("routes/workbench.$slug.content.tsx");
    expect(src).toMatch(/\{addressBlock\}\s*\{itemEditor\?\.dated \? <PublishedDateField/);
  });

  it("an author sees it read-only, with no control (AC-1)", () => {
    const src = read("components/PublishedDateField.tsx");
    expect(src).toMatch(/if \(!mayEditEditorFields\(role\)\) \{\s*return \(/);
    expect(src).toContain('<Value variant="readonly">');
  });

  it("the save sends it only through publishedAtPatch, via lib/saved-fields", () => {
    const src = read("routes/workbench.$slug.tsx");
    // Against the SAVED state, not the loader's page (v1.1.3 cold review #2, lib/saved-fields).
    expect(src).toContain("...fields.patch(values, status)");
    expect(src).not.toContain("publishedAtPatch(");
    expect(src).toContain('published_on: publishedOnOf(page.published_at)');
  });

  it("the blog module dates its posts; nothing else does", () => {
    const blog = readFileSync(join(APP, "../../../modules/blog/frontend-react/index.ts"), "utf8");
    expect(blog).toMatch(/itemEditor: \{[^}]*dated: true/);
    const ecom = readFileSync(join(APP, "../../../modules/ecom/frontend-react/index.ts"), "utf8");
    expect(ecom).not.toMatch(/dated: true/);
  });
});
