// The nav seam motif — the closed, curated theme knob for the front-of-house
// navigation seam (ADR-0032 §6). The seam's DRAWN appearance is themed per instance;
// the unfold MECHANIC is invariant (a brand chooses what the seam looks like, never
// that nav unfolds on a seam). All three are ink-based and WCAG-clean.
//
// Canonical definition (the 3-set + which is default): definitions/themes/nav-seam.json.
// Per-instance selection flows in as PUBLIC_NAV_SEAM_MOTIF (env.server.ts) and lands as
// `data-nav-motif` on the primary nav (SiteNav); app.scss resolves it to the seam draw.
// Shared here so the env parser and the component agree on the exact set (no drift).

export const NAV_SEAM_MOTIFS = ["saddle-stitch", "hairline", "flush"] as const;

export type NavSeamMotif = (typeof NAV_SEAM_MOTIFS)[number];

export const DEFAULT_NAV_SEAM_MOTIF: NavSeamMotif = "saddle-stitch";

// Coerce an untrusted value (env string) to a known motif; anything outside the
// closed set — including undefined/blank — falls back to the default. The knob can
// never paint an unknown/broken seam.
export function coerceNavSeamMotif(value: string | undefined | null): NavSeamMotif {
  const v = (value ?? "").trim();
  return (NAV_SEAM_MOTIFS as readonly string[]).includes(v) ? (v as NavSeamMotif) : DEFAULT_NAV_SEAM_MOTIF;
}
