import { describe, expect, it } from "vitest";

import {
  addressLines,
  copyBlock,
  countryCode,
  formatPlaced,
  shipToCell,
  type ShipTo,
} from "./ship-address";

// BACKLOG-0323 AC-18: the parcel, as the list cell, the copied block and the Placed date.

const ann: ShipTo = {
  ship_name: "Ann Lee",
  ship_line1: "12 Elm St",
  ship_line2: "Apt 4",
  ship_city: "Dayton",
  ship_region: "oh",
  ship_postal_code: "45402",
  ship_country: "United States",
};
const none: ShipTo = {
  ship_name: null,
  ship_line1: null,
  ship_line2: null,
  ship_city: null,
  ship_region: null,
  ship_postal_code: null,
  ship_country: null,
};

describe("ship-address: the list cell", () => {
  it("reads name · city, ST", () => {
    expect(shipToCell(ann)).toBe("Ann Lee · Dayton, OH");
  });
  it("is empty for an order with nothing to ship", () => {
    expect(shipToCell(none)).toBe("");
  });
});

describe("ship-address: the copied block", () => {
  it("is name, lines, City, ST ZIP — no country when it is the shop's own", () => {
    expect(copyBlock(ann, "US")).toBe(
      "Ann Lee\n12 Elm St\nApt 4\nDayton, OH 45402",
    );
    expect(copyBlock({ ...ann, ship_line2: null }, "US")).toBe(
      "Ann Lee\n12 Elm St\nDayton, OH 45402",
    );
  });
  it("adds the country line when the parcel goes elsewhere, through the same alpha-2 map", () => {
    const claire: ShipTo = {
      ...ann,
      ship_name: "Claire Tremblay",
      ship_city: "Montréal",
      ship_region: "QC",
      ship_postal_code: "H2Y 1H3",
      ship_country: "Canada",
      ship_line2: null,
    };
    expect(copyBlock(claire, "US").split("\n").at(-1)).toBe("Canada");
    expect(copyBlock(claire, "CA").split("\n").at(-1)).toBe(
      "Montréal, QC H2Y 1H3",
    );
    expect(copyBlock({ ...ann, ship_country: " usa " }, "US")).not.toMatch(
      /usa/,
    );
  });
  it("the detail shows exactly the copied lines", () => {
    expect(addressLines(ann, "US").join("\n")).toBe(copyBlock(ann, "US"));
  });
  it("maps the known names and leaves the rest as typed", () => {
    expect(countryCode("United States of America")).toBe("US");
    expect(countryCode(" uk ")).toBe("GB");
    expect(countryCode("Narnia")).toBe("Narnia");
    expect(countryCode(null)).toBe("");
  });
});

describe("ship-address: Placed", () => {
  const now = new Date("2026-10-02T12:00:00Z");
  it("reads Sep 30, 6:50 PM in the shop's zone, with no year this year", () => {
    expect(
      formatPlaced("2026-09-30T22:50:00Z", {
        now,
        timeZone: "America/New_York",
      }),
    ).toBe("Sep 30, 6:50 PM");
  });
  it("adds the year when it is not this year", () => {
    expect(
      formatPlaced("2025-09-30T22:50:00Z", {
        now,
        timeZone: "America/New_York",
      }),
    ).toBe("Sep 30, 2025, 6:50 PM");
  });
  it("shows an unreadable value as it came, never Invalid Date", () => {
    expect(formatPlaced("not a date", { now, timeZone: "UTC" })).toBe(
      "not a date",
    );
  });
});
