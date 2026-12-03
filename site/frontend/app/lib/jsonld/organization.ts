// The site's schema.org Organization node (name, address, phone, sameAs, areaServed) and the one-line
// address the footer prints, both from the structured contact fields in site settings. Serialized
// by `serializeJsonLd` (./serialize) in root.tsx, which is the only caller.
//
// Moved verbatim out of root.tsx (v0.9.98, the Workbench IA's source-length ratchet payment;
// BACKLOG-0233). The only change to the moved text is `export` on the two functions.

import type { SiteSettingsRead } from "../api.server";
import { siteShareImageOf } from "../social-meta";

// Human-readable one-line address from the structured fields (blank parts drop).
export function formatAddress(c: SiteSettingsRead): string {
  const street = [c.address_line1, c.address_line2].filter(Boolean).join(", ");
  const locality = [
    c.address_city,
    [c.address_region, c.address_postal_code].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(", ");
  return [street, locality, c.address_country].filter(Boolean).join(" · ");
}

// schema.org Organization with NAP (name/address/phone) — the structured-data
// surface for search engines + assistants (AEO). Only the set fields are emitted.
export function orgJsonLd(
  siteName: string,
  siteDomain: string,
  c: SiteSettingsRead,
): Record<string, unknown> | null {
  const address: Record<string, string> = {};
  const street = [c.address_line1, c.address_line2].filter(Boolean).join(", ");
  if (street) address.streetAddress = street;
  if (c.address_city) address.addressLocality = c.address_city;
  if (c.address_region) address.addressRegion = c.address_region;
  if (c.address_postal_code) address.postalCode = c.address_postal_code;
  if (c.address_country) address.addressCountry = c.address_country;

  const org: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: siteName,
  };
  // GA-04 (Madi's SEO audit) — the site's own URL. Same bare-domain source as every other
  // absolute-URL builder in this file (env.PUBLIC_SITE_DOMAIN via the root loader); empty
  // when unset so a dev/preview render never claims a URL it doesn't have.
  if (siteDomain) org.url = `https://${siteDomain}`;
  // BACKLOG-0581 (Madi) — the brand mark as `logo`, which search engines read for the
  // knowledge panel. The icon set's header mark is the site's one logo setting (the legacy
  // `logo_*` columns are dormant, not exposed); the backend serves it as a same-origin path,
  // so it needs the domain to be absolute. No domain or no mark → no `logo`, as before. The
  // raster choice is the share card's (`siteShareImageOf`, BACKLOG-0206): a PNG/JPEG/WebP mark
  // as it is, else the icon set's 180px apple-touch PNG made from it. With neither, the mark
  // itself (an SVG with no PNG) stands.
  const raw = (c.icon_mark ?? "").trim();
  const mark = raw ? (siteShareImageOf(c) ?? raw).trim() : "";
  if (mark.startsWith("https://")) org.logo = mark;
  else if (mark.startsWith("/") && siteDomain)
    org.logo = `https://${siteDomain}${mark}`;
  if (c.contact_email) org.email = c.contact_email;
  if (c.contact_phone) org.telephone = c.contact_phone;
  if (Object.keys(address).length)
    org.address = { "@type": "PostalAddress", ...address };
  // GA-04 — social profile URLs as schema.org's standard cross-reference. Reads the raw
  // `social_links` (not the footer's icon-filtered subset two-doors down): sameAs cares
  // about the URL, not whether we ship a glyph for the platform, and the backend already
  // validates every entry as an absolute https:// link (types.gen.ts SocialLink). Omitted
  // entirely when empty — an empty array is worse than an absent field.
  const sameAs = (c.social_links ?? []).map((l) => l.url);
  if (sameAs.length) org.sameAs = sameAs;
  // BACKLOG-0500 — where the business serves, as a place name. The answer for a business with
  // no public address (address and telephone above are already left out when empty).
  const areaServed = (c.area_served ?? "").trim();
  if (areaServed) org.areaServed = areaServed;
  // Only worth emitting if there's at least one contact detail beyond the name.
  return Object.keys(org).length > 3 ? org : null;
}
