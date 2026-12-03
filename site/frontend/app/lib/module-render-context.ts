// The ADR-0046 module page-render context — the trust boundary for the `pageBody`
// seam (ADR-0046 §4, Orly signs).
//
// ─────────────────────────────────────────────────────────────────────────────
// SECURITY — why this file is the whole control (pedagogical, per the security-domain
// comment override: this is a multi-tenant raw-HTML render surface).
//
// `pageJsonLd` returns OBJECTS and core serializes them, so a module could never
// inject markup. `pageBody` returns a STRING that core hands to
// dangerouslySetInnerHTML — a raw-HTML surface modules did not have before. The rule
// that keeps it safe, and keeps the SAFE path the DEFAULT path:
//
//   `ctx.html` is a tagged template whose every `${}` interpolation is escaped by
//   `escapeHtml` — the SAME single primitive `renderSection` uses (lib/html-escape).
//   ONE escaper, not two: if the module escaper and the block escaper ever drifted,
//   the trust boundary would drift with them (ADR-0046 Risks/follow-ups). That is why
//   this file imports the shared helper and defines nothing of its own.
//
// A module therefore CANNOT accidentally emit an unescaped extension value: the escape
// is automatic, not remembered. `raw(s)` is the ONE deliberate opt-out, and it is
// branded — a module cannot mint a ModuleRawHtml from a plain string, so every raw
// insert is a visible, reviewable `ctx.raw(...)` call site. The single legitimate use
// is `ctx.renderedBlocks`, which core already escaped.
//
// A `pageBody` string built WITHOUT `ctx.html` is a review-blocking finding (DOD-3).
// ─────────────────────────────────────────────────────────────────────────────

import type {
  ModulePageRenderContext,
  ModuleRawHtml,
  ModuleReviewData,
  ModuleServerContext,
} from "../modules/types";
import { renderReviewCard } from "./feed-reviews";
import { renderSectionContent, type SectionContentNode } from "./section-render";
import { escapeHtml } from "./html-escape";
import { sliderShell } from "./slider";
import type { GalleryRenderOptions } from "./gallery-render";
import { stripPageHeadSlot } from "./page-head-slot";

/** Mark an already-escaped, CORE-produced string as safe to insert verbatim. */
export function rawHtml(s: string): ModuleRawHtml {
  return { __tlrRaw: s };
}

function isRawHtml(v: unknown): v is ModuleRawHtml {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as ModuleRawHtml).__tlrRaw === "string"
  );
}

/**
 * Interpolate ONE value. The branch order is the contract:
 *   - a `raw()` value → verbatim (the one trusted insert)
 *   - null/undefined  → "" (honest empty, never the string "null")
 *   - an array        → each member through this same rule, joined (a list of escaped
 *                       rows composes without the caller reaching for .join, which is
 *                       where a hand-rolled string would skip the escape)
 *   - anything else   → String(v) escaped
 * There is no path from a plain module value to raw markup.
 */
function interpolate(v: unknown): string {
  if (isRawHtml(v)) return v.__tlrRaw;
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(interpolate).join("");
  return escapeHtml(String(v));
}

/**
 * The auto-escaping HTML tagged template handed to a module on `ctx.html`. The STATIC
 * template parts are the module's own markup — trusted the same way its JSX is (agency
 * code under review, DOD-3). Every interpolated value is escaped.
 */
export function htmlTag(
  strings: TemplateStringsArray,
  ...values: unknown[]
): string {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) {
    out += interpolate(values[i]) + strings[i + 1];
  }
  return out;
}

/**
 * Build the ADR-0046 render context for one page render. `base` carries the site
 * identity + apiUrl/apiFetch core already resolves for `pageJsonLd`; `renderedBlocks` is
 * the body core assembled (pre-escaped) for the module to place; `renderGallery` resolves
 * ONE of the page's gallery bindings by name through core's shipped gallery emitter.
 *
 * The gallery resolver is normalised HERE so the honest-empty rule lives in one place:
 * core's emitter returns "" for an unknown or item-less binding, and the seam turns that
 * into `null` — a module tests one thing (`if (!g) skip the slot`) and never has to know
 * that "" means "nothing". The non-empty result is marked raw by CORE, so the module
 * places core-escaped markup without ever calling `ctx.raw` itself (AC-E2.13: `raw` stays
 * the single, reviewable opt-out).
 */
export function moduleRenderContext(
  base: ModuleServerContext,
  renderedBlocks: string,
  renderGallery: (name: string, opts?: GalleryRenderOptions) => string = () => "",
  // Defaulted so every existing caller keeps compiling and gets today's behaviour: the whole
  // body as the remainder, and no lead to place.
  leadBlockHtml = "",
  bodyWithoutLeadHtml = renderedBlocks,
): ModulePageRenderContext {
  // The authored body loses the page-head marker here (m-3): the module places these strings
  // whole, so a marker an author pasted into a Code block would otherwise read as the module's.
  return {
    ...base,
    renderedBlocks: stripPageHeadSlot(renderedBlocks),
    leadBlockHtml: stripPageHeadSlot(leadBlockHtml),
    bodyWithoutLeadHtml: stripPageHeadSlot(bodyWithoutLeadHtml),
    html: htmlTag,
    raw: rawHtml,
    // v0.9.83 item 2 — module-owned prose (the pitch) through core's Section content
    // emitter. No heading ids (nothing anchors to a pitch) and a fresh cite set (a pitch
    // carries no citations block to back-link to). Marked raw by CORE, as renderGallery is.
    renderProse: (nodes) => {
      if (!nodes || nodes.length === 0) return null;
      const markup = renderSectionContent(nodes as SectionContentNode[]).join("");
      return markup ? rawHtml(markup) : null;
    },
    renderGallery: (name, opts) => {
      const markup = renderGallery(name, opts);
      return markup ? rawHtml(markup) : null;
    },
    // ECOM-E4 slot 7 — the review cards, rendered by CORE from module-supplied plain
    // data through the SAME emitters a reviews feed uses (renderReviewCard escapes
    // every value; sliderShell is the shared scroller the slider enhancer upgrades).
    // The module never hand-builds review markup — review text/author names are
    // untrusted import data, and one card emitter means one escape path (the same
    // one-escaper argument as ctx.html itself). Empty list → null (honest-empty:
    // the module skips the slot entirely).
    renderReviews: (reviews: ModuleReviewData[]) => {
      if (!reviews.length) return null;
      const cards = reviews
        .map((r, i) =>
          renderReviewCard(
            {
              author_name: r.authorName,
              text: r.body,
              rating: r.rating,
            },
            `module-review-${i}`,
          ),
        )
        .join("");
      return rawHtml(
        sliderShell(
          "tlr-reviews-scroll",
          cards,
          "Scroll to previous reviews",
          "Scroll to more reviews",
        ),
      );
    },
  };
}
