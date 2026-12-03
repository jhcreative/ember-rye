// BACKLOG-0441 / BACKLOG-0454 — the page editor offers the editor-tier fields (a Signup block's
// list, a post's Published date) to editors and above, and shows them read-only to an author.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { mayEditEditorFields } from "./viewer-role";

const APP = fileURLToPath(new URL("..", import.meta.url));

describe("mayEditEditorFields", () => {
  it.each([
    ["agency", true],
    ["admin", true],
    ["editor", true],
    ["author", false],
    // The role read failed: show the control, the backend still refuses an author.
    [null, true],
  ] as const)("%s → %s", (role, expected) => {
    expect(mayEditEditorFields(role)).toBe(expected);
  });
});

describe("the page editor reads the role once, in its loader", () => {
  it("workbench.$slug.tsx returns viewerRole and viewerEmail from one read", () => {
    const src = readFileSync(join(APP, "routes/workbench.$slug.tsx"), "utf8");
    expect(src.match(/fetchViewerFields\(context\.apiUrl, request\)/g)).toHaveLength(1);
    // 0462: the editor's guard claims the tab's kept drafts for the viewer.
    expect(src).toMatch(/owner: loaderData\.viewerEmail/);
  });

  it("the Signup block's list is read-only for an author (BACKLOG-0441)", () => {
    const src = readFileSync(join(APP, "components/section/SignupBlockEditor.tsx"), "utf8");
    expect(src).toMatch(/!mayEditEditorFields\(role\) \?/);
    expect(src).toMatch(/<Value variant="readonly">\{block\.list_ref/);
  });
});
