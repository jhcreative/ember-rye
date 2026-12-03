// The small multiples' rows: which class, what an owner calls it, which group, which ink.
// The ONE place these labels live (Jony §2.1), so a label changes here or nowhere.
//
// ORDER IS FIXED AND NEVER BY VOLUME (D-7). The order is what lets this week's page be read
// against last week's by eye; sorting by size would move rows every time the numbers moved.
//
// TWELVE ROWS, NOT ELEVEN. Jony's table has eleven, taken from the ticket's taxonomy. The
// contract (§2.3, §2.8) adds a twelfth class, `unclassified`, "the explicit remainder", and
// promises `total_requests == Σ classes[].total`. Leaving it out would make the rows stop
// adding up to the server's count and hide exactly the requests the taxonomy failed on —
// the misreading Jony's own argument for eleven-not-nine rules out. It sits last, in
// Background noise, in the subtle ink. Recorded as a deviation in the S3 sign-off.

import type { ClassSeries, TrafficClass } from "./types";

export type GroupKey = "people" | "finding" | "worth" | "noise";
export type Ink = "primary" | "subtle";

export interface ClassRowDef {
  key: string;
  label: string;
  group: GroupKey;
  ink: Ink;
}

export const GROUPS: ReadonlyArray<{ key: GroupKey; label: string }> = [
  { key: "people", label: "People" },
  { key: "finding", label: "Finding you" },
  { key: "worth", label: "Worth a look" },
  { key: "noise", label: "Background noise" },
];

export const CLASS_ROWS: ReadonlyArray<ClassRowDef & { key: TrafficClass }> = [
  { key: "people_pages", label: "Pages people read", group: "people", ink: "primary" },
  { key: "people_assets", label: "Images & files people loaded", group: "people", ink: "primary" },
  { key: "search", label: "Search engines", group: "finding", ink: "primary" },
  // D-55: "fetched for an answer", never "cited". A log proves a fetch, not a citation.
  { key: "ai_answer", label: "AI fetching for an answer", group: "finding", ink: "primary" },
  { key: "ai_training", label: "AI reading to learn", group: "finding", ink: "primary" },
  { key: "commerce", label: "Cart & checkout", group: "worth", ink: "primary" },
  { key: "broken", label: "Broken links people hit", group: "worth", ink: "primary" },
  { key: "scanners", label: "Attack probes, all held", group: "noise", ink: "subtle" },
  { key: "seo_tools", label: "SEO tools", group: "noise", ink: "subtle" },
  { key: "other_automation", label: "Other automated visitors", group: "noise", ink: "subtle" },
  { key: "ops_checks", label: "Our own checks", group: "noise", ink: "subtle" },
  { key: "unclassified", label: "Couldn't be sorted", group: "noise", ink: "subtle" },
];

const KNOWN = new Set<string>(CLASS_ROWS.map((d) => d.key));

export function isKnownClass(key: string): key is TrafficClass {
  return KNOWN.has(key);
}

export function classLabel(key: string): string {
  return CLASS_ROWS.find((d) => d.key === key)?.label ?? key;
}

export interface ClassRow extends ClassRowDef {
  /** This class's own series from the API, or null when the response didn't carry it. */
  series: ClassSeries | null;
}

/**
 * One row per class, in the fixed order, each holding exactly that class's own series.
 *
 * NEVER A SUMMED SERIES (ticket: "classes are never stacked into one total"). A class the API
 * omitted still gets its row (labels and baseline only, §2.9), and a class this file doesn't
 * know yet is appended with the API's own label rather than dropped: a new taxonomy class must
 * never vanish from the page because the frontend shipped first.
 */
export function seriesByClass(classes: readonly ClassSeries[]): ClassRow[] {
  const byKey = new Map(classes.map((c) => [c.class_id as string, c]));
  const rows: ClassRow[] = CLASS_ROWS.map((d) => ({ ...d, series: byKey.get(d.key) ?? null }));
  for (const c of classes) {
    if (!KNOWN.has(c.class_id)) {
      rows.push({ key: c.class_id, label: c.label, group: "noise", ink: "subtle", series: c });
    }
  }
  return rows;
}
