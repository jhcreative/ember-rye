// Canonical North-American region vocabulary for the shared States/Regions control
// (John, 2026-07-11): the 50 US states + DC + Puerto Rico + the 10 Canadian provinces.
// DELIBERATELY BOUNDED — no long US-territory names (Guam, American Samoa, the Northern
// Mariana Islands…), no Canadian territories, no international. This is the exact set the
// StatesSelect is width-sized for, and it MIRRORS the Providers module's seeded `region`
// vocab (modules/providers/backend/migrations 0023 + 0029) so the picker and the backend
// agree. Core has no region table, so the site-config Contact form reads this list
// directly; keep the two in lockstep if either changes.
//
// `code` is the stored value (compact, structured-data-friendly — schema.org
// addressRegion accepts it); `name` is what the author reads and types against.

export interface NaRegion {
  code: string;
  name: string;
}

// US states + DC + Puerto Rico, then the Canadian provinces — each block alphabetical.
export const NA_REGIONS: readonly NaRegion[] = [
  { code: "AL", name: "Alabama" },
  { code: "AK", name: "Alaska" },
  { code: "AZ", name: "Arizona" },
  { code: "AR", name: "Arkansas" },
  { code: "CA", name: "California" },
  { code: "CO", name: "Colorado" },
  { code: "CT", name: "Connecticut" },
  { code: "DE", name: "Delaware" },
  { code: "DC", name: "District of Columbia" },
  { code: "FL", name: "Florida" },
  { code: "GA", name: "Georgia" },
  { code: "HI", name: "Hawaii" },
  { code: "ID", name: "Idaho" },
  { code: "IL", name: "Illinois" },
  { code: "IN", name: "Indiana" },
  { code: "IA", name: "Iowa" },
  { code: "KS", name: "Kansas" },
  { code: "KY", name: "Kentucky" },
  { code: "LA", name: "Louisiana" },
  { code: "ME", name: "Maine" },
  { code: "MD", name: "Maryland" },
  { code: "MA", name: "Massachusetts" },
  { code: "MI", name: "Michigan" },
  { code: "MN", name: "Minnesota" },
  { code: "MS", name: "Mississippi" },
  { code: "MO", name: "Missouri" },
  { code: "MT", name: "Montana" },
  { code: "NE", name: "Nebraska" },
  { code: "NV", name: "Nevada" },
  { code: "NH", name: "New Hampshire" },
  { code: "NJ", name: "New Jersey" },
  { code: "NM", name: "New Mexico" },
  { code: "NY", name: "New York" },
  { code: "NC", name: "North Carolina" },
  { code: "ND", name: "North Dakota" },
  { code: "OH", name: "Ohio" },
  { code: "OK", name: "Oklahoma" },
  { code: "OR", name: "Oregon" },
  { code: "PA", name: "Pennsylvania" },
  { code: "PR", name: "Puerto Rico" },
  { code: "RI", name: "Rhode Island" },
  { code: "SC", name: "South Carolina" },
  { code: "SD", name: "South Dakota" },
  { code: "TN", name: "Tennessee" },
  { code: "TX", name: "Texas" },
  { code: "UT", name: "Utah" },
  { code: "VT", name: "Vermont" },
  { code: "VA", name: "Virginia" },
  { code: "WA", name: "Washington" },
  { code: "WV", name: "West Virginia" },
  { code: "WI", name: "Wisconsin" },
  { code: "WY", name: "Wyoming" },
  // Canadian provinces (territories deliberately excluded).
  { code: "AB", name: "Alberta" },
  { code: "BC", name: "British Columbia" },
  { code: "MB", name: "Manitoba" },
  { code: "NB", name: "New Brunswick" },
  { code: "NL", name: "Newfoundland and Labrador" },
  { code: "NS", name: "Nova Scotia" },
  { code: "ON", name: "Ontario" },
  { code: "PE", name: "Prince Edward Island" },
  { code: "QC", name: "Quebec" },
  { code: "SK", name: "Saskatchewan" },
];

/** The Select options for the region vocabulary (code → label). */
export const NA_REGION_OPTIONS = NA_REGIONS.map((r) => ({ value: r.code, label: r.name }));

/** Look up a region's display name from its stored code (falls back to the code). */
export function naRegionName(code: string): string {
  return NA_REGIONS.find((r) => r.code === code)?.name ?? code;
}
