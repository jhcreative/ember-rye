import { describe, expect, it } from "vitest";

import { skipEditorRevalidation, skipTabNavigation } from "./editor-revalidate";

describe("the editor's revalidation rule", () => {
  it("skips after its own autosave PUT on the same page (the mid-edit protection)", () => {
    expect(skipEditorRevalidation("PUT", "about", "about")).toBe(true);
    expect(skipEditorRevalidation("put", "about", "about")).toBe(true);
  });

  it("BACKLOG-0253 — reloads when the PUT moved the page to a new slug", () => {
    expect(skipEditorRevalidation("PUT", "untitled-post-abc123", "private-event")).toBe(false);
  });

  it("reloads on every other navigation or mutation", () => {
    expect(skipEditorRevalidation(undefined, "about", "about")).toBe(false);
    expect(skipEditorRevalidation("POST", "about", "about")).toBe(false);
  });
});

describe("fourth review #2 — a tab change keeps the editor's loader", () => {
  // A tab click during the Publish PUT forced a layout reload (React Router's interrupted loads);
  // if the server had already renamed the post, the loader found no row and threw the author to
  // /workbench, dropping the save-on-leave edit.
  it("skips a GET navigation that keeps the slug and changes the tab", () => {
    expect(skipTabNavigation(undefined, "p", "p", "/workbench/p", "/workbench/p/content")).toBe(true);
    expect(skipTabNavigation(undefined, "p", "p", "/workbench/p/content", "/workbench/p/media")).toBe(true);
  });
  it("still reloads a slug change, an explicit reload of the same address, and any submission", () => {
    expect(skipTabNavigation(undefined, "p", "q", "/workbench/p", "/workbench/q")).toBe(false);
    expect(skipTabNavigation(undefined, "p", "p", "/workbench/p/media", "/workbench/p/media")).toBe(false);
    expect(skipTabNavigation("POST", "p", "p", "/workbench/p/media", "/workbench/p/media")).toBe(false); // media attach/detach
    expect(skipTabNavigation("POST", "p", "p", "/workbench/p", "/workbench/p/media")).toBe(false); // upload → redirect to Images
  });
});
