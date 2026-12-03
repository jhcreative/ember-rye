import { useEffect, useRef, useState, type ReactNode } from "react";

import { DragHandle } from "./DragHandle";
import "./seam-band.scss";
import { MQ_MOBILE } from "../../lib/breakpoints";

// SeamBand — a plane split into a MAIN surface and a secondary surface that rides in from
// the right as a RAISED STITCHED BAND (John, 2026-07-08 for Images/Galleries; generalised
// 2026-08-08 when Export took the same motif on the Site tab).
//
// The treatment is the block width-preview drag-handle panel's, verbatim
// (.tlr-sec-width-handle, section-editor.scss): a left-cast box-shadow, the saddle-stitch
// down its LEFT edge (inset 10px — whitespace), a solid ground, NO border, NO grip line
// (the stitch is the only mark — no hover line either), bleeding edge-to-edge past the
// gutter. CLOSED, the band collapses to just that stitched spine on the far right with its
// label set in rotated type along it; grab / tap / Enter and it draws open. Below the stack
// point the plane cannot hold both, so it stacks and drops the drag (PP-8 — both surfaces
// stay fully present).
//
// Geometry is px, not rem — container measurement (PQ-16). The stitch reuses the global
// --tlr-seam-* custom properties, identical to the width panel + the footer.

const SPINE = 30; // the closed band = just the stitched spine (drag target + rotated label)
const ASSUMED_ROOM = 1024; // SSR + first paint before the measure

// Matches $tlr-breakpoint-mobile (_layout.scss). A TRUE mobile viewport forces `stacked`
// outright (John, 2026-08-16) — it does not wait for the ResizeObserver's measurement.
// The room-based check below is a real, working mechanism for a resized DESKTOP window,
// but it is a RACE on first paint: `room` starts at ASSUMED_ROOM (1024, always "wide") and
// only becomes real once the observer fires. On a phone this meant the first paint — and
// sometimes the state that stuck — was the desktop drag/toggle apparatus rendered into a
// 375px viewport with its "main" pane pushed off to the side: a full-bleed band, no visible
// way back to the settings form, nothing to scroll to that would reveal it. Matching a media
// query is synchronous with the viewport, not with a container that has to be measured
// first — it cannot lose that race.
const MOBILE_BREAKPOINT_QUERY = MQ_MOBILE; // `tlr-mobile` (BACKLOG-0056)

function readPref(key: string): number {
  try {
    const raw = window.localStorage.getItem(key);
    const n = raw ? parseInt(raw, 10) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export interface SeamBandProps {
  /** The primary surface. Always open, on the left. */
  main: ReactNode;
  /** The secondary surface. Rides in from the right behind the seam. */
  band: ReactNode;
  /** Set in rotated type along the spine, and used in every accessible name. */
  label: string;
  /** Narrowest the MAIN surface may be squeezed while the band is open. */
  minMain: number;
  /** Narrowest USABLE band — a drag below half of this shuts it instead. */
  minBand: number;
  /** What a tap / Enter opens to, clamped to the room available. */
  fullBand: number;
  /**
   * localStorage key for the remembered width. Omit to make the band ALWAYS start closed:
   * Export does, because it is a rare, deliberate act rather than a working surface someone
   * returns to (John, 2026-08-08 — "entire UI hidden on load").
   */
  prefKey?: string;
  /** Extra modifier for each pane (`tlr-media-pane--${x}`) — identification, not styling. */
  mainVariant?: string;
  bandVariant?: string;
}

export function SeamBand({
  main,
  band,
  label,
  minMain,
  minBand,
  fullBand,
  prefKey,
  mainVariant,
  bandVariant,
}: SeamBandProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(ASSUMED_ROOM);
  // 0 = closed (only the spine shows). SSR + first client render start closed (no stored pref
  // read yet) → no hydration mismatch; the pref is restored after mount, like CodeColumns.
  const [bandW, setBandW] = useState(0);
  // Whether the NEXT width change should animate (a discrete open/close — the reveal) or snap
  // (a live drag/arrow, which must track the cursor with no transition lag).
  const [animate, setAnimate] = useState(false);
  const hydrated = useRef(false);
  // SSR + first paint assume NOT mobile (`false`), the same "correct after mount, no
  // hydration mismatch" shape `bandW` already uses above — matchMedia does not exist on
  // the server, so there is nothing more honest to render there.
  const [isMobileViewport, setIsMobileViewport] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia(MOBILE_BREAKPOINT_QUERY);
    setIsMobileViewport(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (prefKey) setBandW(readPref(prefKey));
    hydrated.current = true;
  }, [prefKey]);

  useEffect(() => {
    if (!hydrated.current || !prefKey) return;
    try {
      window.localStorage.setItem(prefKey, String(Math.round(bandW)));
    } catch {
      /* private-mode / disabled storage — the pref is a nicety, never load-bearing */
    }
  }, [bandW, prefKey]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0) setRoom(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Under this the plane can't hold the main surface + a usable band side by side, so it
  // stacks (John, 2026-07-10): the min-width behaviour holds down to here. `isMobileViewport`
  // forces the same outcome outright on a true mobile viewport (John, 2026-08-16) — see the
  // comment on MOBILE_BREAKPOINT_QUERY above for why this can't be left to `room` alone.
  const stacked = isMobileViewport || room < minMain + SPINE + minBand;
  const maxB = Math.max(minBand, room - minMain - SPINE);
  const openW = bandW > 0 ? Math.min(Math.max(bandW, minBand), maxB) : 0;
  const open = openW > 0;

  // The seam hands us a raw 0..maxB value (drag or arrows). Snap it MONOTONICALLY so a drag
  // never flickers: below the half-open midpoint → closed; otherwise → [MIN, maxB].
  function applyWidth(next: number) {
    setAnimate(false); // a live drag/arrow — the band must follow with no transition
    if (next < minBand / 2) setBandW(0);
    else setBandW(Math.min(Math.max(next, minBand), maxB));
  }
  function toggle() {
    setAnimate(true); // tap / Enter — reveal (or fold) the band along the seam
    setBandW(open ? 0 : Math.min(fullBand, maxB));
  }

  // Tap-vs-drag: a tap on the spine toggles it (PQ-10 pointer parity); a real drag resizes
  // (the DragHandle owns that). Track travel so we only toggle on a genuine tap.
  //
  // DECLARED ABOVE THE `stacked` EARLY RETURN, and that placement is load-bearing. These two
  // `useRef`s once sat below it, so the narrow branch rendered THREE hooks where the wide
  // branch rendered five — a Rules-of-Hooks violation React reports as minified error #300.
  //
  // Why it did not show up as an obviously broken screen: `room` starts at ASSUMED_ROOM and
  // only becomes real when the ResizeObserver fires, so the FIRST render is always the wide
  // branch and the crash lands on the re-render after the measurement — the tab mounts,
  // measures itself, discovers it is narrow, and dies. On a phone the whole tab is replaced
  // by "Something went wrong."
  //
  // A hook may never sit behind a branch. Two object allocations is the correct price.
  const downX = useRef<number | null>(null);
  const moved = useRef(false);

  if (stacked) {
    // Narrow plane: can't hold both open, so stack them with the brand seam between
    // (horizontal). No drag — the band is simply below the main surface (both present, PP-8).
    //
    // NO `<h3>{label}</h3>` here any more (John, 2026-08-16) — DOUBLE HEADER. Every current
    // `band` (SiteExport, the Compare form, GalleriesEditor) already renders its own heading
    // ("Export", "Compare with another instance", "Galleries") as the first thing inside
    // itself; this element used to print `label` immediately above that, so a stacked/mobile
    // reader saw the same title twice in a row ("Export" / "Export"). `label` still names
    // the seam for the WIDE branch below, where it is the ONLY heading (the rotated spine
    // text) — this is a stacked-view-only removal.
    return (
      <div ref={rootRef} className="tlr-media-split tlr-media-split--stacked">
        <section
          className={`tlr-media-pane tlr-media-pane--main${mainVariant ? ` tlr-media-pane--${mainVariant}` : ""}`}
        >
          {main}
        </section>
        <hr className="tlr-seam" aria-hidden="true" />
        <section
          className={`tlr-media-pane tlr-media-pane--band-stacked${bandVariant ? ` tlr-media-pane--${bandVariant}-stacked` : ""}`}
        >
          {band}
        </section>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className="tlr-media-split"
      data-open={open || undefined}
      data-animating={animate || undefined}
    >
      <section
        className={`tlr-media-pane tlr-media-pane--main${mainVariant ? ` tlr-media-pane--${mainVariant}` : ""}`}
      >
        {main}
      </section>

      {/* The raised stitched band — reuses the width-preview panel's treatment. Its basis is
          SPINE + content, so closed it's just the spine. The body is inset past the stitch. */}
      <section
        className={`tlr-media-pane tlr-media-pane--band${bandVariant ? ` tlr-media-pane--${bandVariant}` : ""}`}
        // THE BAND'S WIDTH IS PINNED — min, max and basis all the same number — so nothing
        // inside it can size it. This is not belt-and-braces; each one stops a different
        // mechanism, and the bug that produced this line got through the first two.
        //
        // Measured on the Export band, 2026-08-08. First: typing a mismatched passphrase grew
        // the band 397px → 422px, rewrapping the hint above the button and lifting the submit
        // 20px under the cursor. `max-width` fixed that, and the WARM instance went green.
        // On a COLD one it failed again — the band was rendering at 277px, well UNDER its own
        // 510px basis, and growing to 367px when the error appeared. A ceiling cannot hold up
        // a floor: the band was being sized from BELOW by its content's minimum width, which
        // `flex-basis` only suggests and `max-width` never touches. `min-width` is what pins it.
        //
        // Not the message's doing, which is worth stating because it was the obvious suspect
        // and it was innocent: FieldError is absolutely positioned and out of flow, correctly
        // (PQ-12). It was the BAND resizing around its content, and a panel whose width depends
        // on what has been typed into it is a panel that moves while you use it.
        //
        // The closed floor stays 60px — the SCSS value John set on 2026-07-09 — rather than
        // collapsing to the 30px spine, because that is a tuned number on a shipped surface
        // and this change has no business moving it.
        style={{
          flexBasis: `${SPINE + openW}px`,
          maxWidth: `${SPINE + openW}px`,
          minWidth: `${Math.max(SPINE + openW, 60)}px`,
        }}
        data-open={open || undefined}
        onTransitionEnd={() => setAnimate(false)}
      >
        {/* The stitched spine = the drag target (grip HIDDEN — the stitch is the only mark,
            no hover line) + the rotated label. Tap toggles, Enter toggles, arrow keys
            resize, drag draws it open/shut — pointer + keyboard parity (PQ-10). */}
        <div
          className="tlr-media-seam"
          onPointerDown={(e) => {
            downX.current = e.clientX;
            moved.current = false;
          }}
          onPointerMove={(e) => {
            if (downX.current !== null && Math.abs(e.clientX - downX.current) > 4) moved.current = true;
          }}
          onClick={() => {
            if (!moved.current) toggle();
            downX.current = null;
          }}
        >
          <DragHandle
            className="tlr-media-seam-handle"
            value={openW}
            min={0}
            max={maxB}
            gain={-1} // pull LEFT → the band grows from the right
            step={24}
            shiftStep={96}
            homeValue={0}
            endValue={maxB}
            onChange={applyWidth}
            onToggle={toggle}
            ariaLabel={
              open
                ? `${label} panel width — drag or arrow keys to resize, Enter to close`
                : `Open the ${label} panel — Enter, arrow keys, or drag it in from the right`
            }
            ariaValueText={(v) => (v <= 0 ? `${label} closed` : `${label} ${Math.round(v)} pixels wide`)}
          />
          <span className="tlr-media-seam-label" aria-hidden="true">
            <span className="tlr-media-seam-text">{label}</span>
          </span>
        </div>

        {/* Kept mounted (form + local editor state survive open/close); closed, it's `inert`
            (out of tab order + a11y) and clipped to 0 by the spine inset. */}
        <div className="tlr-media-band-body" inert={!open}>
          {band}
        </div>
      </section>
    </div>
  );
}
