import type { ReactNode } from "react";
import { NavLink, useRouteLoaderData } from "react-router";

import type { loader as rootLoader } from "../../root";
import type { HeroPhoto } from "../../lib/hero-photo";
import { markSrc } from "../../lib/icon-mark";
import { SETTLE_VH } from "../../lib/hero-settle";
import { Pointer } from "../primitives/Pointer";
import { SiteNameLockup } from "../primitives/SiteNameLockup";
import { SiteNav } from "../SiteNav";
import "./hero-shell.scss";

// The hero CHROME, shared by both hero layouts (HERO-02).
//
// Everything here was ImageHero's, and every line of it is tuned: the scroll-linked
// settle, the compositor-only crossfade, the identity that flips to a row at the dock,
// the pointer-events gates, the reduced-motion static arrival. `text_hero` needs all of
// it — John's call, 2026-07-28: the Text Hero is a true sibling of the Image Hero, a
// full-viewport takeover that settles into the same glass band, differing only in WHAT
// is held in the centre.
//
// So the chrome is extracted rather than copied. A second copy of ~470 lines of tuned
// SCSS would not fail when it drifted from this one — it would simply stop being one
// rule, which is exactly the failure the D-12 post-mortem recorded (three call sites,
// one conditional, eleven days of two different behaviours). One shell, two centres.
//
// The centre is `children`, wrapped in a caller-classed positioned block, with the
// scroll cue hung off its bottom. Both parts matter: the cue must follow the centre's
// height (a two-line title once walked straight into the arrow at 1200×900), and each
// layout positions its own centre — the Image Hero centres a title, the Text Hero holds
// a left-aligned composition.
export function HeroShell({
  image,
  imageMobile,
  label,
  centreClassName,
  variant,
  photo = null,
  children,
}: {
  /** Widescreen hero background; null renders the brand-gradient ground. */
  image?: string | null;
  /** Art-directed 4:5 mobile crop (D-08); falls back to `image` when absent. */
  imageMobile?: string | null;
  /** The section's accessible name — the page title or the hero's headline. */
  label: string;
  /**
   * Class for the positioned centre block. The layout owns its own geometry here;
   * the shell only guarantees the block is positioned and that the cue hangs off it.
   */
  centreClassName: string;
  /**
   * Optional layout modifier on the hero root (`tlr-hero--{variant}`). Its ONLY job is to
   * give a layout a hook for the shell's custom-property knobs — the identity's rest
   * geometry, today. Omitted for the Image Hero so its class list is exactly `tlr-hero`,
   * unchanged from before the extraction.
   */
  variant?: string;
  /**
   * BACKLOG-0594 — the photo's preview and rungs (lib/hero-photo). Present → the root carries
   * `data-hero-photo` and the preview custom properties, and the photo is drawn by the rung rules
   * instead of `--hero-img`. Absent → this markup is byte for byte what it was.
   */
  photo?: HeroPhoto | null;
  children: ReactNode;
}) {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  // The lockup sets the two halves as a two-line unit, so it takes the TITLE half — not the
  // joined `siteName`, which would print the subtitle twice (ADR-0069).
  const siteTitle = root?.siteTitle ?? "";
  const siteSubtitle = root?.siteSubtitle ?? null;
  const iconMark = markSrc(root?.contact?.icon_mark) ?? null;
  const menu = root?.menu ?? [];
  const navSeamMotif = root?.navSeamMotif;

  // In hero mode the hero OWNS the header region, so the live site header is suppressed
  // (app.scss keys off html[data-hero-mode]). Since ADR-0093 that attribute is SERVER-
  // RENDERED on <html> by root.tsx (lib/hero-mode.ts reads the same loader fields page-view
  // uses to decide a hero renders) — an effect here could only set it after script ran,
  // which on a brochure document that loads no React is never, and on a hydrated one is a
  // flash of the header over the hero. The settle itself is `lib/hero-settle.ts`, applied by
  // the public bootstrap on every public document; this component renders markup only.

  // THE SPACER'S HEIGHT IS EMITTED HERE, not left to a fallback in the stylesheet
  // (HERO-03, 2026-09-10). `.tlr-hero__spacer` reads `--hero-settle-vh`; before this it fell
  // back to a hardcoded `95` while the hook set `120` on mount, so every hero page GREW its
  // spacer by 25dvh at hydration — a layout shift on every load, and the reason a fragment
  // deep link could not land: the browser positions the fragment against the 95 layout and
  // hydration then pushes everything below it down.
  //
  // That is the SECOND time this pair drifted. The spacer's own comment records the first
  // ("SETTLE_VH went 0.7 → 0.95 but this stayed 70dvh"), and the custom property was
  // introduced to stop it happening again — but a hardcoded FALLBACK is just the duplicate
  // wearing a different hat, and it drifted the moment SETTLE_VH moved 0.95 → 1.2. Emitting
  // the real value server-side removes the second copy instead of re-syncing it a third time.
  const settleStyle = {
    "--hero-settle-vh": String(SETTLE_VH * 100),
  } as React.CSSProperties;

  const imgStyle = photo
    ? ({ ...settleStyle, ...photo.vars } as React.CSSProperties)
    : image
    ? ({
        ...settleStyle,
        "--hero-img": `url("${image}")`,
        // D-08: the mobile 4:5 crop as a second layer; hero-shell.scss swaps it in
        // under 600px. Falls back to --hero-img when no crop URL was provided.
        ...(imageMobile
          ? { "--hero-img-mobile": `url("${imageMobile}")` }
          : {}),
      } as React.CSSProperties)
    : settleStyle;

  return (
    <section
      className={variant ? `tlr-hero tlr-hero--${variant}` : "tlr-hero"}
      aria-label={label}
      style={imgStyle}
      // "" until the reveal runs; it then holds "wait", "in" or "now" (lib/hero-photo), which a
      // hydrating React must leave alone.
      data-hero-photo={photo ? "" : undefined}
      suppressHydrationWarning={photo ? true : undefined}
    >
      {/* reserves the first viewport so content starts below the arrival and there is
          scroll distance to drive the settle */}
      <div className="tlr-hero__spacer" aria-hidden="true" />

      {/* full-bleed hero image — fades OUT on settle (opacity only; the image is NEVER
          resized per frame, so no repaint storm — smooth with any photo, BP-3) */}
      <div className="tlr-hero__image" aria-hidden="true" />
      {/* the settled glass band — a fixed 50px strip that fades IN. With a photo hero it is the
          precomputed preview (BACKLOG-0594), never a second download of the photo. */}
      <div className="tlr-hero__band" aria-hidden="true" />

      {/* THE IDENTITY IS A LINK HOME, at rest and docked alike (John, 2026-08-11). It was a
          plain <div> in both hero layouts, so the one element every visitor expects to return
          them to the front page did nothing — while the SAME lockup in the non-hero header
          (root.tsx) has always been an <a href="/">. A site whose wordmark is clickable on
          every page except the two that lead with a hero is the inconsistency, not the fix.

          NavLink rather than a bare <a>: it keeps the client-side navigation and the
          directional page transition that SiteNav's own links beside it already use, so the
          two interactive parts of the hero behave the same way.

          The mark stays alt="" — the lockup inside supplies the link's accessible name, which
          is the same reasoning root.tsx records for its own header. Naming both would read the
          site's name twice to a screen reader. */}
      <NavLink to="/" className="tlr-hero__identity" viewTransition>
        {iconMark ? (
          <img
            className="tlr-hero__logo"
            src={iconMark}
            alt=""
            width={32}
            height={32}
          />
        ) : (
          <span className="tlr-hero__dot" aria-hidden="true" />
        )}
        {/* The lockup sizes itself entirely from this element's font-size — which in the
            hero INTERPOLATES with the settle (`--hero-p`). Nothing here has to know that:
            the fit is held in `em`, so it survives every size the scroll passes through
            without a single re-measure. */}
        <SiteNameLockup
          className="tlr-hero__name"
          name={siteTitle}
          sub={siteSubtitle}
        />
      </NavLink>

      {/* The centre and the scroll cue are ONE positioned block. They used to be
          independent fixed elements — the title anchored to the top of the viewport, the
          cue to the bottom — so a title that wrapped to two lines walked straight into the
          arrow (John, 2026-07-27, at 1200×900). The cue hangs off the centre now, whatever
          height that centre turns out to be. */}
      <div className={centreClassName}>
        {children}

        {/* Scroll-down cue (D-10) — a Down-facing Pointer (ADR-0019: one signifier that
            rotates; the host owns semantics) inviting the reader past the arrival. It fades
            out as the hero settles (--hero-p, in scss). Clicking it runs the SAME arrival a
            scroll does — freeze, place on the first content element, hold, release — so the
            two routes into the content cannot land in different places. The inner span
            carries the one short drop (X7, John 2026-12-02); reduced-motion rests it pointing Down (scss).
            Decorative Pointer, labelled button. */}
        <button
          type="button"
          className="tlr-hero__scrollcue"
          aria-label="Scroll to content"
        >
          <span className="tlr-hero__compass" aria-hidden="true">
            <Pointer direction="down" />
          </span>
        </button>
      </div>

      {/* Primary nav, desktop AND mobile — the SAME SiteNav the live header uses (John,
          2026-08-15). The live header is suppressed in hero mode, so the hero hosts its
          own instance; hero-shell.scss repositions/re-colours its desktop pillar list to
          sit in the band (fading in with the settle, same as the old hero-only nav) and
          shows its hamburger below desktop. There used to be a second, hero-only nav here
          (top-level pillars, no dropdowns — "a follow-up" that never landed) — retired in
          favour of the one nav this file's own header comment already argues for: a second
          copy doesn't fail when it drifts from the first, it just quietly stops being one
          rule, which is exactly how its dropdowns went missing on wide screens. */}
      <SiteNav menu={menu} seamMotif={navSeamMotif} />
    </section>
  );
}
