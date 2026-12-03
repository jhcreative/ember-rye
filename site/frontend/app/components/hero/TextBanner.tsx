import type { HeroTextView } from "../../lib/hero-text";
import { HeroCopy } from "./HeroCopy";
import "./text-hero.scss";
import "./text-banner.scss";

// BACKLOG-0148 — the Text Hero's composition WITHOUT the arrival: the page's opening band,
// in flow, under the site header the reader already has. No settle spacer, no docked
// lockup, no scroll cue, no `data-hero-mode` (the header stays); the h1 stays the h1 and
// the page title is not rendered, exactly as for the Text Hero.
//
// The first custom-code client page (rockstarblends /speaker) could not use Tailor's hero
// at all because the composition always came with the behaviour; it fell back to
// `simple_text` with the site layer painting the h1 as a masthead — a different composition
// (the name above the grid rather than beside the portrait). This is the composition, kept.
//
// It is the composition at p = 0. The band sets `--hero-p: 0` on its root, so every rule in
// text-hero.scss that interpolates on the settle (the headline's font-size, the slots'
// opacity) resolves to its REST value with no script and no second stylesheet for the
// type — text-banner.scss only replaces the frame (fixed → in flow) and draws the ground.
export function TextBanner({
  image,
  imageMobile,
  hero,
  code,
  slug,
  nonce,
  pageTitle,
}: {
  /** The optional ground (hero_media_id) — the same overlay scrim and AA text pair as the hero. */
  image?: string | null;
  imageMobile?: string | null;
  hero: HeroTextView;
  code: { html: string; css: string; iife: string } | null;
  slug: string;
  nonce: string;
  /** Used only as the section's accessible name when the banner has no headline. */
  pageTitle: string;
}) {
  const style = {
    "--hero-p": "0",
    ...(image ? { "--hero-img": `url("${image}")` } : {}),
    ...(imageMobile ? { "--hero-img-mobile": `url("${imageMobile}")` } : {}),
  } as React.CSSProperties;
  return (
    <section
      className="tlr-banner tlr-hero--text"
      aria-label={hero.headline || pageTitle}
      style={style}
    >
      <div className="tlr-banner__ground" aria-hidden="true" />
      <div className="tlr-hero__composition tlr-banner__composition">
        <HeroCopy hero={hero} code={code} slug={slug} nonce={nonce} />
      </div>
    </section>
  );
}
