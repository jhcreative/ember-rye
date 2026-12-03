import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { countSubChars, fitSubline } from "../../lib/site-name-lockup";

// SiteNameLockup (John, 2026-08-01) — the site's name as a two-line typographic unit.
//
// The name in the display face, and beneath it a smaller, lighter sub-line tracked to span
// EXACTLY the name's width, so both edges align and the pair reads as one mark rather than
// as a heading with a caption under it. One component serves all three places the site
// identifies itself — the site header, the Image Hero and the Text Hero — because it is one
// piece of typography, and three copies would drift the moment one of them was tuned.
//
// SIZED BY ITS HOST, ENTIRELY. Every dimension inside is relative to the lockup's own
// font-size: the name is `1em` and the sub is a fraction of it. So a host sets ONE
// font-size and the whole unit follows — which is what lets the hero hand it a size that
// INTERPOLATES as the reader scrolls, with nothing here needing to know that is happening.
//
// WHY THE MEASUREMENT SURVIVES THAT INTERPOLATION. The fit is returned as ratios (`em`
// tracking, a scale factor), never pixels — both lines' widths scale linearly with
// font-size, so the ratio between them is constant. A fit measured once at any size is
// correct at every size, so scrolling the hero does not re-measure anything.
//
// It re-measures only when something that changes the SHAPE of the line changes: the text
// itself, the box it lives in (a viewport resize can rewrap or resize the host), and — the
// one that is easy to miss — WEB FONT LOAD. Measuring before the display face arrives reads
// the fallback's metrics, and the resulting tracking is visibly wrong for the face that
// eventually paints. `document.fonts.ready` is the fix, and without it this would be a
// defect that only ever appeared on a cold cache.

// The sub-line's size relative to the name (`--tlr-lockup-ratio`) and its legibility floor
// (`--tlr-lockup-sub-min`) are declared ONCE, in app.scss's :root — not here. The Image Hero
// reads the same two values to derive its identity block's height, and a copy in this file
// would be a second source of a number two places depend on.

// useLayoutEffect on the client, useEffect on the server — the effect is a no-op during SSR
// either way, and this silences React's server warning without changing behaviour. Chosen
// at module scope so the hook COUNT is identical on both sides (swapping hooks per render
// would be a hooks-order violation, which is a different and much worse bug).
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface SiteNameLockupProps {
  /** The site's name — the display line. Always rendered. */
  name: string;
  /** The optional second line. Blank/absent → the lockup is exactly one line. */
  sub?: string | null;
  /** Extra class on the root, for host-specific sizing/colour. */
  className?: string;
}

export function SiteNameLockup({ name, sub, className }: SiteNameLockupProps) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const subRef = useRef<HTMLSpanElement>(null);

  const subText = (sub ?? "").trim();
  const hasSub = subText.length > 0;

  const measure = useCallback(() => {
    const root = rootRef.current;
    const nameEl = nameRef.current;
    const subEl = subRef.current;
    if (!root || !nameEl || !subEl) return;

    // Measure the sub at its NATURAL width — with no tracking and no scale — by clearing
    // both first. Reading while the previous fit is still applied would feed the fit its
    // own output and it would creep on every re-measure.
    root.style.setProperty("--tlr-lockup-track", "0em");
    root.style.setProperty("--tlr-lockup-scale", "1");

    const nameWidth = nameEl.getBoundingClientRect().width;
    const subWidth = subEl.getBoundingClientRect().width;
    const subFontSize = parseFloat(getComputedStyle(subEl).fontSize);

    const fit = fitSubline({
      nameWidth,
      subWidth,
      subFontSize,
      subChars: countSubChars(subText),
    });

    root.style.setProperty("--tlr-lockup-track", `${fit.trackingEm}em`);
    root.style.setProperty("--tlr-lockup-scale", `${fit.sizeScale}`);
  }, [subText]);

  useIsomorphicLayoutEffect(() => {
    if (!hasSub) return;
    measure();

    // The web font changes the metrics under us. Until it resolves we are measuring the
    // fallback face, and the tracking computed from it is wrong for what finally paints —
    // a defect that would only ever show on a cold cache, which is to say on a first
    // visitor and never on us.
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });

    // A VIEWPORT resize can change the room the mark has, so re-measure on that.
    //
    // NOT a ResizeObserver on the lockup, which is what this was first written as. The
    // hero's settle drives the name's font-size continuously — measured, the lockup's box
    // goes 181.6px → 112.4px across it — so observing its own size means firing on EVERY
    // frame of the settle. Each fire writes two custom properties and then reads
    // getBoundingClientRect, which forces a synchronous layout: a per-frame layout in the
    // middle of the one animation the hero was deliberately built not to make expensive.
    //
    // And every one of those recomputations would return the SAME answer, because the fit is
    // scale-invariant. Re-measuring because the type got smaller is work to learn something
    // already known.
    const onResize = () => measure();
    window.addEventListener("resize", onResize);

    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
    };
  }, [hasSub, measure]);

  // One line: render exactly what shipped before this component existed — a single span
  // with the name in it. No wrapper behaviour, no sub-line element, no measurement. A site
  // that never set a subtitle must be byte-for-byte the composition it already had (PP-8).
  if (!hasSub) {
    return <span className={className}>{name}</span>;
  }

  return (
    <span ref={rootRef} className={className ? `tlr-lockup ${className}` : "tlr-lockup"}>
      <span ref={nameRef} className="tlr-lockup__name">
        {name}
      </span>
      {/* The sub-line is real text, not decoration: it is read aloud after the name, and it
          is selectable and searchable like any other words on the page. The tracking is
          presentation applied over it, never a rewrite of it — no injected per-character
          spans, so what a screen reader and a copy-paste get is the authored string. */}
      <span ref={subRef} className="tlr-lockup__sub">
        {subText}
      </span>
    </span>
  );
}
