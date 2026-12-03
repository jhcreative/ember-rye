// BACKLOG-0403 — does this page carry a FEATURE-LAYOUT tag?
//
// The one place core turns a page's tags into the boolean a module's template decision reads
// (`ModulePageView.featureLayout` on the public render, `ListenRowView.featureLayout` on both
// the public render and the editor). One function, so the post's fold (the article class) and
// its listen row can never disagree about what kind of post it is, and the editor's Content
// tab draws the same listen row the reader will see.
//
// Structural input (not the generated `TagBrief`): the editor's page shape and the renderer's
// PageRead both satisfy it, and a brief from an older backend without the key reads as off —
// the same NULL-is-off rule the column carries (ADR-0109).

/** The one tag field read here. */
export interface FeatureLayoutTag {
  feature_layout?: boolean | null;
  /** BACKLOG-0503 — on unless false (NULL, absent or an older backend: on, the default). */
  feature_lightbox?: boolean | null;
  /** BACKLOG-0505 — "image-led" or anything else (absent, null, "text-led"): today's fold. */
  feature_variant?: string | null;
}

export function carriesFeatureLayout(
  tags: readonly FeatureLayoutTag[] | null | undefined,
): boolean {
  return (tags ?? []).some((t) => t.feature_layout === true);
}

/**
 * BACKLOG-0503 — does this page's feature-layout cover open in the house lightbox? True when a
 * tag that gives the page its feature layout has its lightbox on (the default). A tag that is
 * not a feature tag says nothing about a cover it does not lay out, so its setting is not read.
 */
export function carriesFeatureLightbox(
  tags: readonly FeatureLayoutTag[] | null | undefined,
): boolean {
  return (tags ?? []).some((t) => t.feature_layout === true && t.feature_lightbox !== false);
}

/** BACKLOG-0505 — the feature layout's two compositions. */
export type FeatureVariant = "text-led" | "image-led";

/**
 * BACKLOG-0505 — which composition the page's feature layout takes: `image-led` when a tag that
 * gives the page its feature layout asks for it, else `text-led` (today's fold, the default).
 * Like the lightbox, only a feature tag's setting is read.
 */
export function featureVariantOf(
  tags: readonly FeatureLayoutTag[] | null | undefined,
): FeatureVariant {
  return (tags ?? []).some((t) => t.feature_layout === true && t.feature_variant === "image-led")
    ? "image-led"
    : "text-led";
}
