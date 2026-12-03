import { describe, expect, it } from "vitest";

import { displayName } from "./byline";

describe("displayName (AC-BLOG04.04 · Orly B-5)", () => {
  it("renders First Last when both name fields are set", () => {
    expect(displayName({ first_name: "Ada", last_name: "Lovelace" }, "Acme")).toBe("Ada Lovelace");
  });

  it("renders a single name when only one field is set", () => {
    expect(displayName({ first_name: "Ada", last_name: null }, "Acme")).toBe("Ada");
    expect(displayName({ first_name: "", last_name: "Lovelace" }, "Acme")).toBe("Lovelace");
  });

  it("falls back to the site/Organization name — NEVER an email — when no name exists", () => {
    expect(displayName({ first_name: null, last_name: null }, "Acme Studio")).toBe("Acme Studio");
    expect(displayName(null, "Acme Studio")).toBe("Acme Studio");
    expect(displayName(undefined, "Acme Studio")).toBe("Acme Studio");
  });

  it("trims whitespace so a blank name never masquerades as set", () => {
    expect(displayName({ first_name: "  ", last_name: "  " }, "Acme")).toBe("Acme");
  });

  it("the resolver has no email parameter — a byline cannot fall through to one", () => {
    // Structural guard: the only fallback path is fallbackName. There is no code
    // path (and no argument) that could surface Page.author's login email.
    expect(displayName.length).toBe(2);
  });
});
