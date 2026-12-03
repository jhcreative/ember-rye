// BACKLOG-0191 — the editor's master-form rule mirrors the backend: one link per URL, a
// platform may repeat, and every row of a repeated platform needs a name.
import { describe, expect, it } from "vitest";

import { validateSocialLinks } from "./SocialLinksEditor";

const ig = (url: string, label = "") => ({ platform: "instagram" as const, url, label });

describe("validateSocialLinks", () => {
  it("accepts two Instagram profiles when each carries a name", () => {
    expect(validateSocialLinks([ig("https://instagram.com/a", "@a"), ig("https://instagram.com/b", "B")])).toBeUndefined();
  });
  it("refuses two rows on one platform when one has no name", () => {
    expect(validateSocialLinks([ig("https://instagram.com/a", "@a"), ig("https://instagram.com/b")])).toMatch(/give each a name/);
  });
  it("refuses the same URL twice", () => {
    expect(validateSocialLinks([ig("https://instagram.com/a", "@a"), ig("https://instagram.com/a", "B")])).toMatch(/linked once/);
  });
  it("a single link per platform needs no name", () => {
    expect(validateSocialLinks([ig("https://instagram.com/a")])).toBeUndefined();
  });
});

// BACKLOG-0522 — YouTube joins the set; a platform carries at most two profiles.
import { SOCIAL_PLATFORMS, platformOptionsFor, canAddSocial } from "./SocialLinksEditor";

const row = (platform: "facebook" | "instagram" | "linkedin" | "youtube", n: string) => ({
  platform,
  url: `https://example.com/${platform}/${n}`,
  label: n,
});

describe("BACKLOG-0522", () => {
  it("offers the platforms alphabetically, YouTube last", () => {
    expect(SOCIAL_PLATFORMS.map((p) => p.label)).toEqual(["Facebook", "Instagram", "LinkedIn", "YouTube"]);
  });
  it("refuses a third row of one platform", () => {
    expect(validateSocialLinks([ig("https://instagram.com/a", "a"), ig("https://instagram.com/b", "b"), ig("https://instagram.com/c", "c")])).toMatch(/two/);
  });
  it("leaves out a platform two other rows hold, but keeps a row's own", () => {
    const list = [row("instagram", "a"), row("instagram", "b"), row("facebook", "c")];
    expect(platformOptionsFor(list, 2).map((o) => o.value)).toEqual(["facebook", "linkedin", "youtube"]);
    expect(platformOptionsFor(list, 0).map((o) => o.value)).toEqual(["facebook", "instagram", "linkedin", "youtube"]);
  });
  it("disables +Social once every platform holds two", () => {
    const full = SOCIAL_PLATFORMS.flatMap((p) => [row(p.value, "1"), row(p.value, "2")]);
    expect(canAddSocial(full)).toBe(false);
    expect(canAddSocial(full.slice(1))).toBe(true);
  });
});
