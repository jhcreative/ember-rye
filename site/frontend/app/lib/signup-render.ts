// Signup block render (ECOM-FRESH-M1b). Emits the CTA Stay panel composition (BACKLOG-0099,
// 2026-08-13): image beside a left-justified text column, the field+button living INSIDE
// that column rather than as a separate row after it. The workbench editor
// (SignupBlockEditor.tsx) was moved to this same composition earlier the same day; this
// brings the public render into agreement with its own preview. Supersedes the earlier
// PP-8 call to leave `.tlr-signup`'s float-wrap frame untouched (cta-frame.ts's header
// comment) — that call was right until John asked for exact CTA Stay parity, which this is.
//
// SECURITY — same posture as every other block renderer: every author value is `esc()`-escaped
// (there is no raw path; the block has no html-kind field), and `redirect_url` goes through the
// SAME edge allow-list mirror (`safeHref`) the Section and Blockquote renderers use (PQ-4 — one
// definition). `redirect_url` matters more than most: an unvalidated value there is an OPEN
// REDIRECT that would send a just-consented subscriber to an attacker's origin. It is validated at
// the WRITE edge too (backend `_safe_redirect`), so this is the second of two gates, not the only.
//
// PROGRESSIVE ENHANCEMENT (BP-3): this is a real <form> with a real action, so it works with
// JavaScript off — the browser posts and follows the response. The client enhancer (signup-enhance)
// upgrades it to an in-place confirmation when JS is on. A signup that only works with JS would
// silently lose subscribers on a slow phone.

import { ctaFrameParts } from "./cta-frame";
import type { components } from "./api/types.gen";
import { escapeHtml as esc } from "./html-escape";
import { safeHref } from "./section-render";

type SignupBlock = components["schemas"]["SignupBlock"];

/** The endpoint the block posts to. Same-origin: caddy routes /api to the backend. */
const SIGNUP_ACTION = "/api/modules/email/signup";

/** Which block a form came from (BACKLOG-0429). The server reads the destination list off THIS
 *  stored block; the form never carries a list id, so a visitor cannot choose one. Absent (the
 *  workbench preview, an older caller) → the form posts the address alone and the site's list
 *  applies. */
export interface SignupOrigin {
  pageId: string;
  blockIndex: number;
}

export function renderSignup(block: SignupBlock, origin?: SignupOrigin): string {
  // RENAMED from heading/body (ADR-0085) — one vocabulary for a CTA's framing copy, shared
  // with the CTA Stay block. `submit_label` keeps its own name: it submits, the other opens.
  const title = (block.title ?? "").trim();
  // Honest-empty (PQ-5): a signup with no title renders nothing. The editor prunes it at the
  // save boundary (PQ-21); this is the render-side backstop, matching every other block.
  if (title === "") return "";

  const description = (block.description ?? "").trim();
  const submitLabel = (block.submit_label ?? "").trim() || "Sign up";
  // Fails CLOSED: an unsafe redirect becomes no redirect (the block confirms in place) rather
  // than an emitted attacker URL.
  const redirect = block.redirect_url ? safeHref(block.redirect_url) : null;

  // The SAME frame pieces the CTA Stay panel uses, "tlr-cta" prefix and all — this is what
  // gets Signup the identical image-left/image-right, stretch-to-content-height, and
  // left-justified-title/body treatment for free, rather than a second copy of that CSS.
  // `title` is already guaranteed non-empty above, so `frame` is never null; the check
  // satisfies the type rather than guarding a real honest-empty case.
  const frame = ctaFrameParts(title, description, block.image ?? null, "tlr-cta");
  if (!frame) return "";

  const parts: string[] = [];
  // `tlr-signup` stays (page-view.tsx's useHtmlEnhancer keys off it to decide whether to
  // load the enhancer bundle at all) and `data-tlr-signup` stays (signup-enhance.ts's own
  // selectors) — `tlr-cta-panel` is additive, not a replacement, for exactly that reason.
  //
  // Deliberately NO `tlr-layout-wide` here (John, 2026-08-13) — that page-widening escape
  // is scoped to the core Section block's own `.tlr-section--has-image` only. Signup and
  // the CTA Stay panel always self-cap at `$tlr-measure` regardless of the page column's
  // own width (`.tlr-cta-panel`'s own `max-width`, app.scss) — the narrower column suits
  // them; they don't ask the page to open up around them.
  parts.push(
    `<section class="tlr-signup tlr-cta-panel" data-tlr-signup>${frame.img}` +
      `<div class="tlr-cta-panel-content">${frame.heading}${frame.body}`,
  );
  parts.push(
    `<form class="tlr-signup-form" method="post" action="${esc(SIGNUP_ACTION)}"` +
      (redirect ? ` data-redirect="${esc(redirect)}"` : "") +
      ">",
  );
  // The field and the button on one line (the .tlr-signup-form row). type="email" gives the
  // phone keyboard the right layout and the browser its own shape check for free.
  parts.push(
    '<label class="tlr-signup-label" for="tlr-signup-email">Email address</label>',
    '<input class="tlr-signup-input" id="tlr-signup-email" type="email" name="email" ' +
      'required autocomplete="email" placeholder="you@example.com" />',
    `<button class="tlr-signup-submit" type="submit">${esc(submitLabel)}</button>`,
  );
  if (origin) {
    parts.push(
      `<input type="hidden" name="page_id" value="${esc(origin.pageId)}" />`,
      `<input type="hidden" name="block" value="${esc(String(origin.blockIndex))}" />`,
      // The STORED title, untrimmed: the server compares it byte for byte (PR review, Medium-1).
      `<input type="hidden" name="form_title" value="${esc(block.title)}" />`,
    );
  }
  parts.push("</form>");
  // The live region the enhancer writes the outcome into. Present but empty at rest, so a
  // confirmation never reflows the page when it arrives (PQ-12). Inside the content column,
  // same reasoning as the form itself.
  parts.push('<p class="tlr-signup-status" role="status" aria-live="polite"></p>');
  parts.push("</div>"); // .tlr-cta-panel-content
  parts.push("</section>");
  return parts.join("");
}
