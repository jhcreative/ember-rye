/**
 * BACKLOG-0057 — the editor must name a binding the renderer cannot resolve.
 *
 * Strategy: docs/testing/2026-09-10-block-A-B-test-strategy.md is Jen's for 0118/0108; this
 * ticket's acceptance criteria are written into BACKLOG-0057 itself by Angela. The
 * load-bearing one is her #4: the message is driven by the SAME lookup the renderer performs,
 * never a parallel one. That is what the first describe block pins.
 */
import { describe, expect, it } from "vitest";

import {
  isUnresolvedBinding,
  unresolvedBindingMessage,
} from "./unresolved-binding";

describe("isUnresolvedBinding", () => {
  it("is quiet when the name resolves", () => {
    expect(isUnresolvedBinding("providers", ["providers", "events"])).toBe(false);
  });

  it("reports a name that is not in the registry", () => {
    expect(isUnresolvedBinding("providers", ["events"])).toBe(true);
  });

  it("reports against an empty registry", () => {
    expect(isUnresolvedBinding("providers", [])).toBe(true);
  });

  it("treats an unconfigured block as unconfigured, NOT unresolved", () => {
    // A freshly added block has no name yet. Warning "no feed named ''" would make the
    // notice noise, and a notice that cries wolf is one nobody reads.
    expect(isUnresolvedBinding("", ["events"])).toBe(false);
    expect(isUnresolvedBinding(null, ["events"])).toBe(false);
    expect(isUnresolvedBinding(undefined, ["events"])).toBe(false);
    expect(isUnresolvedBinding("   ", ["events"])).toBe(false);
  });

  it("ignores surrounding whitespace on the block's stored name", () => {
    expect(isUnresolvedBinding("  providers  ", ["providers"])).toBe(false);
  });

  /**
   * THE ONE THAT MATTERS. The workbench picker offers a merged site ∪ page list; the
   * renderer resolves the SITE registry only (BIND-01). A page-only binding is therefore
   * offerable and unresolvable, and it renders as nothing.
   *
   * This test pins the contract that callers pass the SITE names. If someone later "fixes"
   * a caller by passing the merged picker list, the editor goes quiet on exactly the blocks
   * that render empty — which is the fault this ticket exists to end, restored.
   */
  it("reports a page-only binding, because the renderer cannot resolve one", () => {
    const siteRegistry = ["events"];
    const pickerOffered = ["events", "providers"]; // site ∪ page — what the author can choose

    expect(isUnresolvedBinding("providers", siteRegistry)).toBe(true);
    expect(isUnresolvedBinding("providers", pickerOffered)).toBe(false);
  });
});

describe("unresolvedBindingMessage", () => {
  it("names the feed and points at the fix in the panel", () => {
    expect(unresolvedBindingMessage("feed", "providers", "panel")).toBe(
      "No feed named “providers” on this site. " +
        "Add it in the site-wide Feeds settings, or choose a different feed.",
    );
  });

  it("names the gallery and points at the fix in the panel", () => {
    expect(unresolvedBindingMessage("gallery", "team", "panel")).toBe(
      "No gallery named “team” on this site. " +
        "Add it in the site galleries, or choose a different gallery.",
    );
  });

  it("drops the pointer in the stack, where there is no room for one", () => {
    expect(unresolvedBindingMessage("feed", "providers", "stack")).toBe(
      "No feed named “providers” on this site.",
    );
    expect(unresolvedBindingMessage("gallery", "team", "stack")).toBe(
      "No gallery named “team” on this site.",
    );
  });

  it("says 'on this site' for feeds too", () => {
    // BACKLOG-0057's own copy spec said "on this page" for feeds, on the premise that feeds
    // live in `pages.feeds`. BIND-01 superseded that: render-page.server.ts resolves feeds
    // from siteBindings exactly as it does galleries. Sending an author to the page's Feeds
    // tab would send them somewhere that cannot fix it.
    expect(unresolvedBindingMessage("feed", "providers", "stack")).toContain("on this site");
  });

  it("quotes the name with curly quotes, matching the editor's other copy", () => {
    expect(unresolvedBindingMessage("feed", "providers", "stack")).toContain("“providers”");
  });
});
