import type { HeroTextView } from "../../lib/hero-text";
import { HeroCopy } from "./HeroCopy";
import type { HeroPhoto } from "../../lib/hero-photo";
import { HeroShell } from "./HeroShell";
import "./text-hero.scss";

// HERO-02 — the Text Hero. The same full-viewport arrival and settle the Image Hero
// owns (HeroShell), holding AUTHORED COPY where the Image Hero holds the page title.
// The composition itself is `HeroCopy` (BACKLOG-0148): this file is only the frame —
// the arrival — around it; `TextBanner` is the other frame, in flow.
//
// The background image is OPTIONAL here, unlike the Image Hero: with none, the shell's
// gradient ground and the --tlr-hero-overlay scrim carry the composition, and
// --tlr-hero-text is already the AA-validated partner for that exact pair.
export function TextHero({
  image,
  imageMobile,
  hero,
  code,
  slug,
  nonce,
  pageTitle,
  photo = null,
}: {
  photo?: HeroPhoto | null;
  image?: string | null;
  imageMobile?: string | null;
  hero: HeroTextView;
  code: { html: string; css: string; iife: string } | null;
  slug: string;
  nonce: string;
  /** Used only as the section's accessible name when the hero has no headline. */
  pageTitle: string;
}) {
  return (
    <HeroShell
      image={image}
      imageMobile={imageMobile}
      photo={photo}
      label={hero.headline || pageTitle}
      centreClassName="tlr-hero__composition"
      variant="text"
    >
      <HeroCopy hero={hero} code={code} slug={slug} nonce={nonce} />
    </HeroShell>
  );
}
