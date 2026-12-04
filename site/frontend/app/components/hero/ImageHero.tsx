import type { HeroPhoto } from "../../lib/hero-photo";
import { HeroShell } from "./HeroShell";
import "./image-hero.scss";

// HERO-01 — the Image-Hero composition. The selected image is THIS PAGE'S MATERIAL:
// full-bleed at rest with the site identity (logo + name) and the page title held in
// the centre, collapsing on scroll into a blurred-glass header band whose backdrop
// stays the (blurred) hero image (John's material call, 2026-06-26). The page title
// lives HERE, not in the content column — the canon's named Image-Hero exception.
//
// Since HERO-02 the chrome — the settle, the image layer, the band, the identity, the
// nav, the scroll cue — belongs to HeroShell, which the Text Hero shares. What remains
// here is the whole of what makes this hero the IMAGE hero: it holds a title, and the
// title is the page's. The extraction moved no values and changed no markup; the DOM
// this renders is the DOM it rendered before.
export function ImageHero({
  image,
  imageMobile,
  title,
  subtitle,
  photo = null,
}: {
  photo?: HeroPhoto | null;
  image?: string | null;
  imageMobile?: string | null;
  title: string;
  subtitle?: string | null;
}) {
  return (
    <HeroShell
      image={image}
      imageMobile={imageMobile}
      photo={photo}
      label={title}
      centreClassName="tlr-hero__titleblock"
    >
      {/* the page title — biggest at rest, settling into the header line */}
      <h1 className="tlr-hero__title">{title}</h1>
      {/* The deck, under the title it modifies. This is the SEMANTIC <h2> for an Image-Hero
          page: the h1 lives here rather than in the column (the canon's named exception), so
          its deck belongs beside it in document order. The content column renders the same
          string again on scroll, aria-hidden — the same one-string-two-presentations rule the
          mobile title already follows, so the two can never be read as separate headings. */}
      {subtitle ? <h2 className="tlr-hero__subtitle">{subtitle}</h2> : null}
    </HeroShell>
  );
}
