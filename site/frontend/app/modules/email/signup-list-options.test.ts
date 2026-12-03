import { describe, expect, it } from "vitest";

import { signupListOptions } from "./signup-list-options";

// BACKLOG-0429 — the Signup block's destination picker.
describe("signupListOptions", () => {
  const lists = [
    { id: "9741938", name: "Newsletter" },
    { id: "8123456", name: "Wholesale catalog" },
  ];

  it("offers the provider's forms by name", () => {
    expect(signupListOptions(lists, null)).toEqual([
      { value: "9741938", label: "Newsletter" },
      { value: "8123456", label: "Wholesale catalog" },
    ]);
  });

  it("does not repeat a stored id the provider lists", () => {
    expect(signupListOptions(lists, "8123456")).toHaveLength(2);
  });

  it("keeps a stored id the provider no longer lists, marked as missing", () => {
    const options = signupListOptions(lists, "5550000");
    expect(options).toHaveLength(3);
    expect(options[2]).toEqual({
      value: "5550000",
      label: "5550000",
      hint: "not found in the provider",
    });
  });
});
