// BACKLOG-0310 — the LISTEN ROW seam, kept beside the module contract (types.ts) rather than
// inside it: that file is past the source-length review limit (BACKLOG-0233) and may not grow,
// so a new seam lands in its own file and `ModuleEntry` extends it. Same contract, same owner.
import type { ReviewTargetView } from "./types";

/**
 * What a `leadListenRow` predicate may read: the four fields both page views carry
 * (`ReviewTargetView`) plus ONE core fact, `featureLayout`.
 *
 * BACKLOG-0403 — the listen row is part of the blog's FEATURE template, and which posts get
 * that template is a flag on the site-level tag (John, 2026-10-08: podcast and botanicals "get
 * the one template, the rest get core template with no overrides"; the flag on the site tag
 * "cascades to blog module tag"). Tags are core's, so core answers "does this page carry a
 * feature-layout tag?" once (`carriesFeatureLayout`, lib/feature-layout) on both surfaces and
 * hands the module the boolean — not the tag list, which no predicate needs. Widened HERE and
 * not on `ReviewTargetView`, which the review seam shares and which widens only with a reason
 * on both sides.
 */
export interface ListenRowView extends ReviewTargetView {
  /** BACKLOG-0501 — the module the parent pillar mounts, or null: the claim signal that
   *  survives a pillar rename (a `parentSlug` claim does not). */
  parentModuleKey: string | null;
  /** True when any of the page's tags has `feature_layout` set (NULL/absent → false). */
  featureLayout: boolean;
}

export interface ModuleListenRowSeam {
  /**
   * Does this child page's LEAD Section carry a LISTEN ROW? When an installed module answers
   * true, core draws that section's platform CTAs (Spotify, Apple Podcasts, Audible/Amazon,
   * YouTube — by href HOST, lib/listen-platforms) as icon pills in one wrapping row, and marks
   * the section `tlr-listen-row`. The SAME predicate is asked by the public render
   * (render-page-module.server `hasLeadListenRow`) and by the page editor (module-editor-tab
   * `hasLeadListenRow`), so the author sees what the reader will — one predicate, two
   * surfaces, the `reviewTarget` posture. Pure: no I/O. The look ships with the declaring
   * module's stylesheet (Blog: blog-post.scss). Absent = never.
   */
  leadListenRow?: (view: ListenRowView) => boolean;
}
