/**
 * BACKLOG-0129 — the postcss half must never become reachable from client code again.
 *
 * The split is the real guard (`scope.server.ts` cannot be imported into a client bundle),
 * but that only holds while the suffix holds. This test pins the two facts a future edit
 * would have to break on purpose: the client module carries no CSS-tooling import, and the
 * two exports the document shell actually uses come from it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HERO_CODE_SCOPE_ATTR, buildIife, buildSiteIife } from "./scope-client";

const read = (p: string) => readFileSync(join(import.meta.dirname, p), "utf8");

describe("scope-client is client-safe", () => {
  it("imports no CSS build tooling", () => {
    const src = read("scope-client.ts");
    expect(src).not.toMatch(/from ['"]postcss/);
    expect(src).not.toMatch(/from ['"]cssesc/);
  });

  it("is what root.tsx and HeroCopy.tsx import — not the server half", () => {
    expect(read("../root.tsx")).toContain('from "./lib/scope-client"');
    expect(read("../root.tsx")).not.toMatch(/from "\.\/lib\/scope\.server"/);
    // The code slot moved from TextHero into HeroCopy (BACKLOG-0148) — the constant is
    // imported where the slot renders.
    expect(read("../components/hero/HeroCopy.tsx")).toContain('from "../../lib/scope-client"');
  });

  it("still builds the two IIFE shapes the server and the page agree on", () => {
    expect(buildSiteIife("x")).toBe("(function(root){\nx\n})(document.documentElement);");
    expect(buildIife("x", "about")).toBe(
      "(function(root){\nx\n})(document.querySelector('[data-page=\"about\"]'));",
    );
    expect(HERO_CODE_SCOPE_ATTR).toBe("data-hero-code");
  });
});
