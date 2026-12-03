// BACKLOG-0500 done-when 3 (the Workbench half): the flat form fields project into the
// `structured_data` union at the save boundary, and an incomplete one never persists (PQ-21).

import { describe, expect, it } from "vitest";

import {
  badProfileLines,
  pageFormExtrasOf,
  pageFormExtrasPatch,
} from "./page-form-extras";

const seed = (
  structured_data: Parameters<typeof pageFormExtrasOf>[0]["structured_data"],
) => pageFormExtrasOf({ card_aspect: null, structured_data });

describe("page form extras · structured data", () => {
  it("None sends an explicit null, which clears it", () => {
    expect(pageFormExtrasPatch(seed(null))).toEqual({
      card_aspect: "4:3",
      structured_data: null,
    });
  });

  it("a ProfilePage round-trips through the form", () => {
    const stored = {
      type: "ProfilePage" as const,
      name: "Heather Reilly Hiemstra",
      job_title: "Metalsmith",
      same_as: [
        "https://www.instagram.com/heatherreilly",
        "https://heather-reilly.com/about",
      ],
      image_media_id: "0b3c4d5e-6f70-4a1b-8c2d-3e4f5a6b7c8d",
    };
    expect(pageFormExtrasPatch(seed(stored)).structured_data).toEqual(stored);
  });

  it("a Service round-trips, blanks as nulls", () => {
    const form = {
      ...seed(null),
      sd_type: "Service" as const,
      sd_name: " Custom jewelry ",
    };
    expect(
      pageFormExtrasPatch({ ...form, sd_area_served: "Worldwide" })
        .structured_data,
    ).toEqual({
      type: "Service",
      name: "Custom jewelry",
      description: null,
      area_served: "Worldwide",
      provider: "Organization",
    });
  });

  it("PQ-21: no name sends nothing, so the stored value stays", () => {
    const form = { ...seed(null), sd_type: "Service" as const, sd_name: "  " };
    expect(pageFormExtrasPatch(form)).not.toHaveProperty("structured_data");
  });

  it("a profile line that is not an https:// link is flagged and dropped, not sent to 422", () => {
    const form = {
      ...seed(null),
      sd_type: "Person" as const,
      sd_name: "H",
      sd_same_as: "https://a.example\nhttp://b.example\n\n instagram.com/x ",
    };
    expect(badProfileLines(form.sd_same_as)).toEqual([
      "http://b.example",
      "instagram.com/x",
    ]);
    const sd = pageFormExtrasPatch(form).structured_data;
    expect(sd && "same_as" in sd ? sd.same_as : null).toEqual([
      "https://a.example",
    ]);
  });
});
