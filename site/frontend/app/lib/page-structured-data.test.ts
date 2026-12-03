// BACKLOG-0149 — a page's own schema.org entity, emitted beside WebPage.
//
//   SD-1  a Person emits name + jobTitle + sameAs + image (absolute when origin known)
//   SD-2  optional members are ABSENT when unset — never null, never ""
//   SD-3  null / unknown type → null (nothing improvised)
//   SD-4  author text cannot close the <script> element (the shared `<` escape)

import { describe, expect, it } from "vitest";

import { pageStructuredDataJsonLd } from "./page-structured-data";

const MEDIA = "0b3c4d5e-6f70-4a1b-8c2d-3e4f5a6b7c8d";

describe("pageStructuredDataJsonLd", () => {
  it("SD-1 emits the Person with every field the page declared", () => {
    const out = pageStructuredDataJsonLd(
      {
        type: "Person",
        name: "Heather Reilly Hiemstra",
        job_title: "Founder, Rockstar Blends",
        same_as: ["https://www.instagram.com/rockstarblends"],
        image_media_id: MEDIA,
      },
      "https://rockstarblends.com",
    );
    expect(out).not.toBeNull();
    expect(JSON.parse(out!)).toEqual({
      "@context": "https://schema.org",
      "@type": "Person",
      name: "Heather Reilly Hiemstra",
      jobTitle: "Founder, Rockstar Blends",
      sameAs: ["https://www.instagram.com/rockstarblends"],
      image: `https://rockstarblends.com/api/media/${MEDIA}`,
    });
  });

  it("SD-2 omits unset members and falls back to a relative image path without an origin", () => {
    const out = pageStructuredDataJsonLd(
      {
        type: "Person",
        name: "H",
        job_title: null,
        same_as: [],
        image_media_id: MEDIA,
      },
      null,
    );
    const doc = JSON.parse(out!);
    expect(doc).toEqual({
      "@context": "https://schema.org",
      "@type": "Person",
      name: "H",
      image: `/api/media/${MEDIA}`,
    });
    expect("jobTitle" in doc).toBe(false);
    expect("sameAs" in doc).toBe(false);
  });

  it("SD-3 emits nothing for null, a blank name, or a type it does not know", () => {
    expect(pageStructuredDataJsonLd(null, null)).toBeNull();
    expect(pageStructuredDataJsonLd(undefined, null)).toBeNull();
    expect(
      pageStructuredDataJsonLd(
        { type: "Person", name: "   ", same_as: [] },
        null,
      ),
    ).toBeNull();
    expect(
      pageStructuredDataJsonLd(
        { type: "Event" as unknown as "Person", name: "Talk", same_as: [] },
        null,
      ),
    ).toBeNull();
  });

  it("SD-4 escapes `<` so a name cannot close the script element", () => {
    const out = pageStructuredDataJsonLd(
      {
        type: "Person",
        name: "</script><img src=x onerror=alert(1)>",
        same_as: [],
      },
      null,
    )!;
    expect(out).not.toContain("</script>");
    expect(out).toContain("\\u003c/script>");
    expect(JSON.parse(out).name).toBe("</script><img src=x onerror=alert(1)>");
  });
});
