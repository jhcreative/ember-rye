// Ecom module — an order's parcel, as the Orders list and a label tool read it (BACKLOG-0323).
// Pure: the list cell, the address block the detail shows and Copy address writes, and the Placed
// date. The detail renders `addressLines`, so what the owner sees is exactly what they copy.
//
// The country map mirrors `backend/shipping_csv.py` `_COUNTRIES`: the CSV and the copied block
// must agree on whether a parcel leaves the shop's own country.

import type { Order } from "./orders-api";

export type ShipTo = Pick<
  Order,
  | "ship_name"
  | "ship_line1"
  | "ship_line2"
  | "ship_city"
  | "ship_region"
  | "ship_postal_code"
  | "ship_country"
>;

const COUNTRIES: Record<string, string> = {
  us: "US",
  usa: "US",
  "united states": "US",
  "united states of america": "US",
  ca: "CA",
  canada: "CA",
  gb: "GB",
  uk: "GB",
  "united kingdom": "GB",
  "great britain": "GB",
  au: "AU",
  australia: "AU",
  mx: "MX",
  mexico: "MX",
};

export function countryCode(typed: string | null): string {
  const text = (typed ?? "").trim().split(/\s+/).join(" ");
  return COUNTRIES[text.toLowerCase()] ?? text;
}

function region(value: string | null): string {
  const text = (value ?? "").trim();
  return text.length === 2 ? text.toUpperCase() : text;
}

/** `Ann Lee · Dayton, OH`, or "" for an order with nothing to ship. */
export function shipToCell(o: ShipTo): string {
  if (!o.ship_line1) return "";
  const place = [o.ship_city, region(o.ship_region)].filter(Boolean).join(", ");
  return [o.ship_name, place].filter(Boolean).join(" · ");
}

/** Name, street lines, `City, ST ZIP`, and the country only when it is not the shop's own. */
export function addressLines(
  o: ShipTo,
  shipsToCountry: string | null,
): string[] {
  if (!o.ship_line1) return [];
  const tail = [region(o.ship_region), o.ship_postal_code?.trim()]
    .filter(Boolean)
    .join(" ");
  const last = [o.ship_city, tail].filter(Boolean).join(", ");
  const country = countryCode(o.ship_country);
  const abroad =
    country !== "" &&
    (!shipsToCountry || country !== countryCode(shipsToCountry));
  return [
    o.ship_name,
    o.ship_line1,
    o.ship_line2,
    last,
    abroad ? o.ship_country?.trim() : null,
  ].filter((p): p is string => Boolean(p));
}

/** The plain-text block Copy address writes: `\n`-separated, no email, no phone. */
export function copyBlock(o: ShipTo, shipsToCountry: string | null): string {
  return addressLines(o, shipsToCountry).join("\n");
}

/** `Sep 30, 6:50 PM`; the year only when it is not this year (in the same zone). No seconds. */
export function formatPlaced(
  iso: string,
  opts: { now?: Date; timeZone?: string } = {},
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const timeZone = opts.timeZone || undefined;
  const year = (d: Date) =>
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(d);
  const sameYear = year(at) === year(opts.now ?? new Date());
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
    .format(at)
    .replace(/[  ]/g, " ");
}
