// Disclosure primitive (BLOCKS-09) — the reusable collapsed-by-default wrapper for the
// composition blocks that hide detail until asked (TOC, FAQ, Citations).
//
// WHY native <details>: the hard requirement is "collapsed by default but FULLY in the
// server-rendered DOM" (legible to search / answer engines — PQ-1). A native <details>
// gives exactly that plus three things a button+region pattern only gets with extra work:
//   • it OPENS WITH NO JS (a hand-rolled aria-expanded region needs a CSS/checkbox hack
//     to be reachable when scripting is off — otherwise the collapsed content is a
//     WCAG-failing dead end);
//   • the browser reports its open/closed state to assistive tech natively (this SUPERSEDES
//     a manual aria-expanded — we do not add one);
//   • it is keyboard-operable out of the box.
// The branded smooth open/close is PROGRESSIVE ENHANCEMENT (disclosure-enhance.ts); if the
// script never runs the element still opens and closes correctly.
//
// The body HTML is TRUSTED here — every block renderer builds it through the same esc()/
// safeHref() primitives as section-render (there is no author-markup path). Only the
// summary `label` is escaped in this module (it is short author/label text).

import { POINTER_PATH } from "./pointer-svg";
import { escapeHtml as esc } from "./html-escape";

export interface DisclosureOptions {
  /** The visible summary label (short author/label text — escaped here). */
  label: string;
  /** The disclosure body — TRUSTED, already-escaped HTML built by a block renderer. */
  bodyHtml: string;
  /** Start open? Defaults to false (closed) — the BLOCKS-09 "closed by default" rule. */
  open?: boolean;
  /** Extra class on the <details> for per-block styling hooks (e.g. "tlr-toc"). A fixed
   *  literal chosen by the renderer, never author data. */
  className?: string;
}

/**
 * Render a collapsed-by-default disclosure to a trusted HTML string. The Pointer glyph is
 * the ONE shared mark (POINTER_PATH, ADR-0019) — decorative (aria-hidden); the native
 * <details> owns the open/close semantics. CSS rotates the pointer on `[open]` (down =
 * expand, up = collapse — the established dropdown usage) and snaps under reduced-motion.
 */
export function renderDisclosure({
  label,
  bodyHtml,
  open = false,
  className,
}: DisclosureOptions): string {
  const cls = ["tlr-disclosure", className].filter(Boolean).join(" ");
  const openAttr = open ? " open" : "";
  return (
    `<details class="${cls}" data-tlr-disclosure${openAttr}>` +
    `<summary class="tlr-disclosure-summary">` +
    `<span class="tlr-disclosure-label">${esc(label)}</span>` +
    // Bare SVG (no inline rotation) so CSS drives the [open] rotation + transition; the
    // path is the shared source of truth, not a second inlined copy (PQ-4).
    `<svg class="tlr-disclosure-pointer" viewBox="0 0 16 16" aria-hidden="true" focusable="false">` +
    `<path d="${POINTER_PATH}" fill="currentColor"/></svg>` +
    `</summary>` +
    `<div class="tlr-disclosure-body">${bodyHtml}</div>` +
    `</details>`
  );
}
