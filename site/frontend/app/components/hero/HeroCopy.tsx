import type { HeroTextView } from "../../lib/hero-text";
import { tieTail } from "../../lib/no-runts";
import { HERO_CODE_SCOPE_ATTR } from "../../lib/scope-client";

// The Text Hero's COMPOSITION — eyebrow, headline, standfirst, one CTA, and the raw-code
// slot beside the copy — with no frame of its own (BACKLOG-0148, Jony's read). `TextHero`
// frames it in `HeroShell` (the arrival: spacer, band, dock, cue); `TextBanner` frames it
// in flow under the site header. One centre, two frames: the composition cannot drift
// between them because there is one of it — the D-12 lesson.
//
// Five optional slots, at least one of which is filled (the publish gate enforces that
// server-side for BOTH layouts, so this never renders an empty band):
//
//     eyebrow  ─ a kicker line, above the headline, in body ink/font/size (2026-08-16)
//     headline ─ the display line; the page's <h1>
//     body     ─ one or more paragraphs of standfirst copy
//     cta      ─ one button, brand fill, through the shared href allow-list
//     code     ─ a raw-code slot, beside the text at desktop, stacked on mobile
//
// The page title is NOT rendered (John, req 2): it keeps every other job it has — the
// <title>, the nav label, the card, the JSON-LD WebPage name — but the composition features
// the author's headline instead. So the headline is the h1, and there is still exactly one.
//
// EVERY author value below is a React CHILD, never dangerouslySetInnerHTML. The one
// exception is the code slot, which is the page's Code mode per hero and carries the
// identical trust posture, gated per field by core/content_privilege (html/scss →
// editor, js → AGENCY). Do not add a raw path to any of the others (ADR-0023 §7).
export function HeroCopy({
  hero,
  code,
  slug,
  nonce,
}: {
  hero: HeroTextView;
  code: { html: string; css: string; iife: string } | null;
  slug: string;
  nonce: string;
}) {
  return (
    <>
      <div className="tlr-hero__copy">
        {/* The kicker. A <p>, deliberately NOT a heading — it sits above the h1 and a
            heading there would invert the document hierarchy for no visual gain (AEO). */}
        {hero.eyebrow ? <p className="tlr-hero__eyebrow">{hero.eyebrow}</p> : null}

        {/* The page's single h1 — in the hero, the slot that survives the settle into the band. */}
        {hero.headline ? <h1 className="tlr-hero__headline">{hero.headline}</h1> : null}

        {hero.paragraphs.length > 0 ? (
          <div className="tlr-hero__body">
            {hero.paragraphs.map((p, i) => (
              // BACKLOG-0512: the last words tied (no-break spaces, no markup); the same on server and client.
              <p key={i}>{tieTail(p)}</p>
            ))}
          </div>
        ) : null}

        {/* The CTA reaches here only with BOTH a label and a destination — the loader
            drops a half-filled one (PQ-5 honest-empty), the same rule the Section CTA
            and the publish gate use. The href already passed safe_href at the edge. */}
        {hero.cta ? (
          <a className="tlr-hero__cta" href={hero.cta.href}>
            {hero.cta.label}
          </a>
        ) : null}
      </div>

      {/* The raw-code slot — beside the copy at desktop, stacked beneath it on mobile.
          `data-hero-code` is its scope anchor, matching what the server scoped the css
          and IIFE against (HERO_CODE_SCOPE_ATTR, one constant for both sides). It is NOT
          `data-page`: that would collide with the page body's own anchor, which
          buildIife resolves by first-match and slider-enhance queries bare. */}
      {code ? (
        <div className="tlr-hero__code" {...{ [HERO_CODE_SCOPE_ATTR]: slug }}>
          {code.css ? <style dangerouslySetInnerHTML={{ __html: code.css }} /> : null}
          <div dangerouslySetInnerHTML={{ __html: code.html }} />
          {code.iife ? (
            // suppressHydrationWarning: the browser blanks the nonce attribute after
            // parse (HYDRATE-01) — the same note page-view.tsx carries. The nonce is
            // still the XSS control for this author-supplied script.
            <script
              nonce={nonce}
              suppressHydrationWarning
              dangerouslySetInnerHTML={{ __html: code.iife }}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
