import { describe, expect, it } from "vitest";

import { safeHrefClient, isHrefSafe } from "./href-client";

// AC-6 — href hygiene AT AUTHORING. The link field refuses an unsafe href IN the
// editor (not only at the server edge), with the SAME rule as core/href.py (the
// §2.2 shared corpus). The refused set surfaces a verbatim own-UI message
// (FORMS-02); the accepted set returns the trimmed value. This is the client
// mirror that Orly verifies alongside the sanitizer.

describe("AC-6 safeHrefClient — accepted set (§2.2)", () => {
  it.each([
    "https://ok.example/p",
    "https://x",
    "/services/web",
    "/",
    "#section",
    "#",
  ])("accepts %s", (href) => {
    const res = safeHrefClient(href);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toBe(href);
    expect(isHrefSafe(href)).toBe(true);
  });

  it("trims surrounding whitespace on an accepted value", () => {
    const res = safeHrefClient("  https://ok/p  ");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toBe("https://ok/p");
  });

  it("normalizes empty / null / blank to a no-link (ok, value null) — clears mark", () => {
    for (const v of [null, undefined, "", "   "]) {
      const res = safeHrefClient(v);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value).toBeNull();
    }
  });
});

describe("AC-6 safeHrefClient — refused set (§2.2) surfaces own-UI message", () => {
  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://example.com",
    "vbscript:msgbox(1)",
    "ftp://x",
    "mailto:a@b.co", // not in the allow-list → refused (default-deny)
  ])("refuses %s with a verbatim message, not a silent drop", (href) => {
    const res = safeHrefClient(href);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.message).toMatch(/href must be https:\/\/ or a site-relative path/);
    }
    expect(isHrefSafe(href)).toBe(false);
  });

  it("refuses protocol-relative //host with the protocol-relative message (order matters)", () => {
    const res = safeHrefClient("//evil.example");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/protocol-relative/);
  });
});

// AC-4 — the DISGUISED protocol-relative off-site bypass (Orly Low). A value that LOOKS
// site-relative (leading `/`) but the browser normalises to off-site `//host`:
// `/\host` (`\`→`/`) and `/<tab|LF|CR>/host` (URL-stripped whitespace). Refused on BOTH
// sides with the SAME verbatim message as core/href.py — one rule, no client/server drift.
describe("AC-4 safeHrefClient — disguised protocol-relative (/\\ + whitespace) refused", () => {
  it("refuses /\\host (backslash → off-site) with the protocol-relative message", () => {
    const res = safeHrefClient("/\\evil.example");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/protocol-relative/);
    expect(isHrefSafe("/\\evil.example")).toBe(false);
  });

  it("refuses /<tab>/host (URL-stripped whitespace collapses to //host)", () => {
    for (const ws of ["\t", "\n", "\r"]) {
      const res = safeHrefClient(`/${ws}/evil.example`);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.message).toMatch(/protocol-relative/);
    }
  });

  it("refuses /<tab>\\host (whitespace + backslash, both disguises at once)", () => {
    const res = safeHrefClient("/\t\\evil.example");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/protocol-relative/);
  });

  it("still accepts a genuine site-relative path with NO 2nd-char disguise", () => {
    // `/` (root), `/services/web`, `#frag` are unaffected by the /\ probe.
    for (const ok of ["/", "/services/web", "/a/b/c", "#section"]) {
      expect(isHrefSafe(ok)).toBe(true);
    }
  });
});
