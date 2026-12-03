// HERO-02 — the Text Hero's view model.
//
// Lives here, not in render-page.server.ts, for two reasons:
//   1. `TextHero` (a client component) needs the TYPE, and a `.server` module must not be
//      imported from client code at all — type-only or otherwise.
//   2. The projection below is the composition's only real logic, and this repo has no
//      component-test tooling (vitest is node-only, no jsdom), so pure functions in
//      `app/lib/*` are the only layer that can be unit-tested at all. Logic left inside
//      the component would be testable exclusively through a Docker instance.

import type { components } from "./api/types.gen";

type HeroTextSchema = components["schemas"]["HeroText"];

/**
 * What the Text Hero renders: author copy, already reduced to what will actually appear.
 *
 * `paragraphs` is DERIVED — the author types blank lines and the renderer decides those
 * mean paragraphs. Keeping that decision here is what lets a hero carry more than one
 * paragraph while ADR-0023 §7 stays true of the composition: there is no HTML in the
 * author model, and no author-supplied string ever reaches a raw render path.
 */
export interface HeroTextView {
  eyebrow: string;
  headline: string;
  paragraphs: string[];
  cta: { label: string; href: string } | null;
}

/**
 * Project the stored composition into what the hero renders, dropping anything that would
 * render as nothing (PQ-5 honest-empty, matching the block renderers):
 *
 *   - blank slots vanish rather than emitting an empty element;
 *   - a CTA missing EITHER label or destination is dropped WHOLE — the same rule the
 *     Section CTA follows at render and the same one the publish gate counts by, so the
 *     three cannot disagree about what "a CTA" is.
 *
 * Returns null when nothing survives, so the caller renders no hero rather than a
 * full-viewport takeover holding nothing.
 */
export function heroTextViewOf(
  hero: HeroTextSchema | null | undefined,
): HeroTextView | null {
  if (!hero) return null;
  const eyebrow = (hero.eyebrow ?? "").trim();
  const headline = (hero.headline ?? "").trim();
  // One or more blank lines separate paragraphs; \r\n tolerated (a paste from a Windows
  // editor). Runs of blank lines collapse — an author leaning on the return key is not
  // asking for empty paragraphs.
  const paragraphs = (hero.body ?? "")
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const label = (hero.cta?.label ?? "").trim();
  const href = hero.cta?.href ?? "";
  const cta = label && href ? { label, href } : null;
  if (!eyebrow && !headline && paragraphs.length === 0 && !cta) return null;
  return { eyebrow, headline, paragraphs, cta };
}

/** The editor's flat hero fields — the master form is flat, so these are too. */
export interface HeroTextFields {
  hero_eyebrow: string;
  hero_headline: string;
  hero_body: string;
  hero_cta_label: string;
  hero_cta_href: string;
  hero_code_html: string;
  hero_code_scss: string;
  hero_code_js: string;
}

/**
 * Project the editor's flat fields into the nested `hero_text` the API takes, at the SAVE
 * boundary — the same shape and the same reasoning as `coverPatch` (ALBUM-04).
 *
 * Pruning here is not tidiness, it is two separate requirements:
 *
 *   1. PQ-21 — incomplete structured data never persists. An all-blank composition goes
 *      out as null, not as five empty strings that would read back as authored content.
 *
 *   2. The ROLE GATE. `hero_text.code`'s mere PRESENCE demands editor tier
 *      (core/content_privilege), because placing an empty raw-code surface is claiming a
 *      capability. If the editor always sent `code: {html:"",js:"",scss:""}`, every save
 *      by an `author` on a Text Hero page would 403 — the feature would silently become
 *      editor-only for no security reason. An empty code slot must go out as absent.
 *
 * The CTA follows the same rule for the first reason alone: a just-added, never-filled
 * CTA is not a CTA.
 */
export function heroTextPatch(f: HeroTextFields): {
  hero_text: HeroTextSchema | null;
} {
  const eyebrow = f.hero_eyebrow.trim();
  const headline = f.hero_headline.trim();
  const body = f.hero_body.trim();
  const label = f.hero_cta_label.trim();
  const href = f.hero_cta_href.trim();
  const html = f.hero_code_html;
  const scss = f.hero_code_scss;
  const js = f.hero_code_js;

  const cta =
    label || href ? { type: "cta" as const, label, href: href || null } : null;
  const code =
    html.trim() || scss.trim() || js.trim()
      ? { type: "code" as const, html, js, scss }
      : null;

  if (!eyebrow && !headline && !body && !cta && !code) return { hero_text: null };
  return { hero_text: { eyebrow, headline, body, cta, code } };
}

/** Seed the editor's flat fields from a stored composition (the inverse of the patch). */
export function heroTextFieldsOf(
  hero: HeroTextSchema | null | undefined,
): HeroTextFields {
  return {
    hero_eyebrow: hero?.eyebrow ?? "",
    hero_headline: hero?.headline ?? "",
    hero_body: hero?.body ?? "",
    hero_cta_label: hero?.cta?.label ?? "",
    hero_cta_href: hero?.cta?.href ?? "",
    hero_code_html: hero?.code?.html ?? "",
    hero_code_scss: hero?.code?.scss ?? "",
    hero_code_js: hero?.code?.js ?? "",
  };
}

/**
 * True when the composition carries a code slot with something in it.
 *
 * Mirrors the server's `hero_text_is_complete` treatment of the same slot: any of the
 * three buffers counts, because the question is "does this render as something", not
 * "is it well-formed code".
 */
export function heroHasCode(hero: HeroTextSchema | null | undefined): boolean {
  const code = hero?.code;
  if (!code) return false;
  return Boolean(
    (code.html ?? "").trim() || (code.js ?? "").trim() || (code.scss ?? "").trim(),
  );
}
