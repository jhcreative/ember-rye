// 0393 cold review I-5 — every placeholder YouTube id is PROVABLY unreal, not just unlikely.
//
// A real id is 11 characters of base64url carrying 64 bits, so its 11th character carries only 4
// and is always one of the 16 below. A placeholder must pass the 11-char shape (the edge, the
// renderer and the iframe builder all test it), so it can't be refused on shape; it ends instead
// in a character no real id can end in, and so can never name somebody's film. Film 04's id is
// `TLR-DEMO-4_` for this reason; the AC-7 spec's twelve are `TLR-DEMO-a1` … `TLR-DEMO-l1`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { YOUTUBE_ID_RE } from "./youtube";

const REAL_LAST_CHAR = /[AEIMQUYcgkosw048]$/;
const PLACEHOLDER = /TLR-(?:DEMO|SHRT|REEL)-[A-Za-z0-9_-]{2}/g;

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const E2E = join(APP, "..", "e2e");
// The seed lives in the Tailor repo, not in an instance; checked where it exists.
const SEED = join(APP, "..", "..", "..", "tools", "clienttest", "seed.sh");

function idsIn(path: string): string[] {
  return readFileSync(path, "utf8").match(PLACEHOLDER) ?? [];
}

describe("placeholder ids are provably not YouTube's (I-5)", () => {
  const files = readdirSync(E2E)
    .filter((f) => f.startsWith("video-gallery") && f.endsWith(".ts"))
    .map((f) => join(E2E, f));
  if (existsSync(SEED)) files.push(SEED);
  const ids = [...new Set(files.flatMap(idsIn).concat("TLR-DEMO-a1", "TLR-DEMO-l1"))];

  it("finds the placeholders it checks (a scan that finds none checks nothing)", () => {
    expect(ids.length).toBeGreaterThan(10);
  });

  it("each passes the 11-char shape and ends in a character no real id can", () => {
    const bad = ids.filter((id) => !YOUTUBE_ID_RE.test(id) || REAL_LAST_CHAR.test(id));
    expect(bad).toEqual([]);
  });

  it("the rule itself: a real id's last character is one of the sixteen", () => {
    expect(REAL_LAST_CHAR.test("dQw4w9WgXcQ")).toBe(true);
    expect(REAL_LAST_CHAR.test("TLR-DEMO-04")).toBe(true); // why film 04's placeholder moved
  });
});
