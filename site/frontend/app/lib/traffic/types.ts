// BACKLOG-0265 — the Traffic Ledger's wire types.
//
// ALIASES OF THE GENERATED TYPES (DOD-2, the integration pass). S3 was built the same night as S2,
// so these started as hand copies of the contract's §3. S2 has since regenerated
// `app/lib/api/types.gen.ts` from the backend's openapi.json (`api-drift`), and every wire type
// here is now a one-line alias of it: a backend shape change fails `tsc`, not a reader. The names
// stay so the views keep their imports; the unions are read off the schemas, never retyped.
//
// Nothing here is a runtime value: this file compiles to zero bytes.

import type { components } from "../api/types.gen";

type S = components["schemas"];

export type TrafficResponse = S["TrafficResponse"];
export type ClassSeries = S["ClassSeries"];
/** `count` is `number | null` (C-21): null = no server record covers the bucket, 0 = covered, none. */
export type SeriesPoint = S["SeriesPoint"];
export type FamilyTotal = S["FamilyTotal"];
export type BeaconComparison = S["BeaconComparison"];
export type Uniques = S["Uniques"];
/** `behind_hours` (C-21) is the backend's count of finished hours not yet counted (D-21). */
export type IngestStatus = S["IngestStatus"];
export type AnalyticsError = S["AnalyticsErrorResponse"];

export type Period = TrafficResponse["period"];
export type TrafficClass = ClassSeries["class_id"];
export type Purpose = FamilyTotal["purpose"];
export type CrawlColumn = S["CrawlCell"]["column"];
