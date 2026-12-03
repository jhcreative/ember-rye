import { describe, expect, it } from "vitest";

import { notifyAddressLine } from "./signup-notify-address";

describe("notifyAddressLine (BACKLOG-0431)", () => {
  it("names the address the notice will go to", () => {
    expect(notifyAddressLine("heather@example.test")).toBe(
      "Notices go to heather@example.test",
    );
  });

  it("says plainly when neither setting is set", () => {
    expect(notifyAddressLine(null)).toBe("No notification address set");
    expect(notifyAddressLine("")).toBe("No notification address set");
    expect(notifyAddressLine("   ")).toBe("No notification address set");
  });
});
