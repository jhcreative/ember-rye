// The Brand tab's look controls save their columns, and Standard saves NULL (0546 #10, 0549 #4,
// 0554 #4, 0559 #7, 0577). Each Segmented option's value, through the form's toPayload, is the body
// the PUT carries; templates/backend/tests/test_brand_controls_save.py sends the SAME bodies and reads
// the column back. A change here without its twin there fails one side.
import { describe, expect, it } from "vitest";

import { toForm, toPayload, type ContactForm } from "./site-settings-form";

type Case = [control: string, key: keyof ContactForm, option: string, sent: unknown];

// [the label on Brand, the form key, the option's value, what the PUT body carries]
const CASES: Case[] = [
  ["Hero overlay: Whole photo (Standard)", "hero_scrim_shape", "", ""],
  ["Hero overlay: Behind the words", "hero_scrim_shape", "gradient", "gradient"],
  ["Overlay Strength: Standard", "hero_scrim_strength", "", null],
  ["Overlay Strength: Light", "hero_scrim_strength", "50", 50],
  ["Overlay Strength: Heavy", "hero_scrim_strength", "80", 80],
  ["Title Under Hero: Shown (Standard)", "hero_column_title", "", null],
  ["Title Under Hero: Hidden", "hero_column_title", "hidden", false],
  ["Drop Cap: On (Standard)", "drop_cap", "", null],
  ["Drop Cap: Off", "drop_cap", "off", false],
  ["Headings: Centred (Standard)", "heading_align", "", ""],
  ["Headings: Left", "heading_align", "left", "left"],
  ["404 picture: none (Standard)", "not_found_media_id", "", ""],
  [
    "404 picture: chosen",
    "not_found_media_id",
    "0b6a2d34-1f0e-4a8b-9a51-7d2c3e4f5a6b",
    "0b6a2d34-1f0e-4a8b-9a51-7d2c3e4f5a6b",
  ],
  ["Links: Blue (Standard)", "link_color", "", ""],
  ["Links: Brand", "link_color", "brand", "brand"],
  ["Blog Lead Card: Off (Standard)", "blog_lead_card", "", null],
  ["Blog Lead Card: On", "blog_lead_card", "on", true],
];

describe("Brand's look controls put their column's value in the save", () => {
  it.each(CASES)("%s", (_label, key, option, sent) => {
    const body = toPayload({ ...toForm(null), [key]: option } as ContactForm);
    expect(body[key]).toStrictEqual(sent);
  });

  it("a stored value reads back as the option that saves it (the control shows what is saved)", () => {
    const form = toForm({
      hero_scrim_shape: "gradient",
      hero_scrim_strength: 80,
      hero_column_title: false,
      drop_cap: false,
      heading_align: "left",
      link_color: "brand",
      blog_lead_card: true,
    } as never);
    expect([
      form.hero_scrim_shape,
      form.hero_scrim_strength,
      form.hero_column_title,
      form.drop_cap,
      form.heading_align,
      form.link_color,
      form.blog_lead_card,
    ]).toStrictEqual(["gradient", "80", "hidden", "off", "left", "brand", "on"]);
  });
});
