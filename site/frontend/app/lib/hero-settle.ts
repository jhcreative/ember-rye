// HERO-01 — drives the Image-Hero "settle". PLAIN DOM since ADR-0093 / PERF-04: this used to
// be the React hook `useHeroSettle`, run from HeroShell's effect; it is now an enhancer the
// public bootstrap applies on every public document (`enhancePage`, gated on `.tlr-hero`),
// so a brochure page that loads no React still settles. The body is the hook's effect,
// verbatim; `arriveRef` became a local, and the scroll cue is bound here by a delegated
// listener instead of an `onClick`. HeroShell renders the markup and nothing else.
//
// TWO INPUT MODES SINCE BACKLOG-0141 (John, 2026-09-12: "retire the gate on phones"):
//
//   • FINE POINTER (mouse/trackpad — `(pointer: coarse)` does not match). The gate below: the
//     first downward gesture is killed and replaced by ONE programmatic arrival. SINCE
//     BACKLOG-0475 IT IS NOT ONE-WAY. The floor is gone (John, 2026-10-29, on his trackpad; the
//     2026-08-15 ruling it replaces is kept in the history below): the reader climbs back with
//     any input, the settle follows the position back up as it does on a phone, a stop in the
//     in-between glides to the end they were heading toward, and at the top the hero is whole
//     again and the gate re-arms.
//   • COARSE POINTER (a finger). NO gesture is ever intercepted. The settle is plainly
//     scroll-linked — `--hero-p` follows `scrollY / distance` in both directions — with no
//     floor, no lock, no `preventDefault` on anything. Scrolling back to the top re-reveals
//     the hero, because that is what the reader's finger asked for.
//
// The file-level history under "The arrival" is why. Five mechanisms in four weeks, every one
// a fix for the previous one's failure on a real iPhone, and every one needing `preventDefault`
// on `touchmove`. The last of them (0141) deadlocked: it inferred touch direction from scroll
// events, and a touchmove it had prevented produced no scroll event to update the direction
// from — so after one refused upward swipe, every subsequent swipe in either direction was
// refused too, forever. Refusing the platform's own scroll gesture on a touch device is the
// defect class, not any one implementation of it. The fine-pointer gate is kept because it was
// designed, measured and signed off there (John, 2026-08-15) and has no touch to fight.
//
// prefers-reduced-motion: we never attach the listeners and mark the element
// data-hero-static — a calm full-bleed arrival with no transform (PQ-6: motion is
// character, never a barrier). The settle is enhancement over a working static page.

import { ABSORB_CAP_MS, createWheelJudge, eventTime } from "./hero-wheel-cadence";

// The fraction of a viewport the arrival travels — how far down `distance` (below) lands.
// The flow spacer derives from it, so content begins EXACTLY here: `distance` is both where
// the instant scrollTo lands and the top of the first content element. (Grown twice now,
// 0.7 → 0.95 → 1.2, D-11 then John 2026-08-15 — same knob, same direction, further each time.)
// EXPORTED since 2026-09-10 (HERO-03): HeroShell emits it as `--hero-settle-vh` at RENDER
// time, so the pre-hydration paint reserves the same distance the hook will drive. It used
// to be private, and hero-shell.scss carried a hardcoded fallback of its own — see the
// spacer rule there for what that cost.
export const SETTLE_VH = 1.2;

// `(pointer: coarse)` is "the PRIMARY pointing device is a finger" — a phone or a tablet in
// hand. A touchscreen laptop has a fine primary pointer and keeps the gate; its touch input
// goes through the coordinate-based direction below, which is the fix that made the gate
// safe to keep anywhere touch exists at all. Exported so the e2e suite asserts the mode an
// emulated device actually resolved to rather than assuming it.
export const COARSE_POINTER_QUERY = "(pointer: coarse)";

/**
 * Which way the page will scroll for a touch gesture, from the finger's own positions:
 * `+1` down the page (the finger moved UP the screen), `-1` up the page, `0` no movement.
 *
 * PURE, and the reason it is a function and not two lines inline (BACKLOG-0141): direction
 * used to be inferred from the scroll listener (`lastDir`), and a `touchmove` this module
 * prevents produces NO scroll event — so the inference could never recover from its own
 * refusal. A gesture's direction must come from the gesture, never from an effect the
 * gesture is being prevented from having. Tested in `hero-settle.test.ts`.
 */
export function touchScrollDirection(startY: number, currentY: number): 1 | -1 | 0 {
  const travel = startY - currentY;
  if (travel > 0) return 1;
  if (travel < 0) return -1;
  return 0;
}

// ---- The arrival — rebuilt as an absolute one-way gate (John, 2026-08-15) -------------
// History, for whoever touches this next: BACKLOG-0085 (2026-08-13) tried a freeze/hold/
// release lock — `overflow: hidden`, then `position: fixed` on <body>, six variants — to
// stop the arrival's glide from fighting live scroll momentum. Every one died on a real
// iPhone (iOS resets scrollY to 0 the instant `overflow: hidden` lands, or nested
// `position: fixed` drags/vanishes). That was replaced with a plain scroll-linked settle
// plus a late "catch" (SNAP_AT) — which itself then needed a ROUND of gesture-killing
// (preventDefault on the event that would cross the line) to stop fast gestures overswoot-
// ing the catch, and THAT round's re-armable quiet-timer hold was the direct cause of an
// intermittent full-page lock: a continuous gesture kept re-arming its own countdown and
// could hold `holding` true forever, since nothing bounded how long a determined scroll
// could keep resetting it.
//
// This replaces all of that with something with far fewer moving parts and no timers:
//   1. There is no partial/scroll-linked settle left to fight. The FIRST downward gesture
//      is killed outright and replaced by ONE INSTANT `scrollTo` — never `smooth`. Smooth
//      scrolling is exactly the async window the lock bug and the "bounce" both lived in;
//      instant `scrollTo` updates `window.scrollY` synchronously, so there is no gap for a
//      second gesture to race into and no animation duration to track.
//   2. RETIRED BY BACKLOG-0475 (the rest of this item is the 2026-08-15 record).
//      Once landed, the reader can never scroll back ABOVE the aligned position — not "an
//      upward gesture re-triggers the arrival," a hard floor. `onScroll` clamps scrollY
//      back to `distance` the instant it would go under, regardless of how it tried to
//      (wheel, touch, key, scrollbar drag, back/forward restoration — one rule, every input
//      method). The hero is a one-time reveal per page load; scrolling up is not a way back
//      into it.
//   3. Re-entrancy needs no flag or timer either: `scrollTo` without `smooth` is effectively
//      synchronous, so checking "am I already at the target" before moving is a sufficient,
//      race-free guard on its own.
//   4. The pause: landing is not the same as being settled there (John, 2026-08-15) — all
//      scroll input is refused for a FIXED 1.5s after the jump, then unconditionally let
//      through. Fixed, not re-armed: this is the direct fix for the intermittent lock above
//      — a continuous gesture extends nothing here, so 1.5s after the jump the page WILL
//      accept input again regardless of what is still happening at the input device. The
//      broken version re-armed on every event and had no such ceiling.
//
// And then it deadlocked anyway on a phone (BACKLOG-0141, 2026-09-12) — not through the
// timer, through the direction inference; see `touchScrollDirection`. The gate above is now
// FINE-POINTER ONLY. Everything in this section describes that mode.

/**
 * Enhance one hero root (`.tlr-hero`). Returns the teardown. Idempotent per element: a root
 * already carrying `data-hero-enhanced` is skipped, so a second `enhancePage` pass (the
 * hydrated trigger's D-15 re-application) never double-binds the window listeners.
 */
export function enhanceHeroSettle(el: HTMLElement): () => void {
  if (el.dataset.heroEnhanced !== undefined) return () => {};
  el.dataset.heroEnhanced = "";
  // The scroll-cue button drives the SAME arrival the scroll does (see `goToContent` below)
  // rather than its own scrollTo. Two code paths to the same moment would drift, and the
  // old one already had: it scrolled to a full viewport while the content actually begins
  // at SETTLE_VH, so clicking the cue landed 5vh past the alignment that scrolling lands on
  // exactly.
  let goToContent: (() => void) | null = null;
  const onCueClick = (e: Event) => {
    if ((e.target as Element | null)?.closest?.(".tlr-hero__scrollcue")) goToContent?.();
  };
  el.addEventListener("click", onCueClick);
  const offCue = () => {
    el.removeEventListener("click", onCueClick);
    delete el.dataset.heroEnhanced;
  };

  const off = ((): (() => void) | undefined => {

      // Hard refresh / back-forward must RE-ARM the hero, not skip it (John, 2026-08-15).
      // The browser's own scroll restoration (`history.scrollRestoration`, default "auto")
      // puts scrollY back where it was BEFORE this hook ever runs — so on reload it could
      // already read > 0, and the backstop below (`!pastHero && y > 0`) would read that as
      // "a gesture already crossed the line" and complete the arrival instantly, with no
      // hero ever shown. Force this page view to always start at the true top and take
      // restoration out of the browser's hands for as long as this hero is mounted; hand it
      // back on unmount so a non-hero page's own back/forward scroll position still works.
      // HERO-03 (John, 2026-09-10). The paragraph above is still true — a stale restored
      // offset WOULD make the backstop complete the arrival with no hero shown — but it was
      // acted on too broadly: the hook could not tell "the browser put scrollY back" from
      // "the visitor asked to be here", and answered both by discarding the position.
      //
      // A fragment that resolves to a real element, and a scroll position already on the
      // document at mount, are both INTENTIONAL. The story's own framing: the settle "is
      // right and stays; the defect is that it runs even when the visitor did not start at
      // the top". So the question this asks is exactly that, and nothing more.
      //
      // Measured before the fix, on /digital: the browser lands on the fragment (scrollY
      // 1913) and the old two lines returned it to 0 and held it there for as long as it was
      // sampled. `trail=1913,0,0,0,0,0,0,0,0,0` — the deep link was discarded, not deferred.
      const hashId = decodeURIComponent(window.location.hash.replace(/^#/, ""));
      const hashTarget = hashId ? document.getElementById(hashId) : null;

      // WHY NOT `window.scrollY > 0`, which is what this checked first and is the obvious
      // reading of "the visitor did not start at the top". It is too broad, and
      // `hero-text.spec.ts` caught it: a scroll position left over from the PREVIOUS page in
      // the same tab is not intent about THIS one. A client-side nav from halfway down one
      // page to a hero page would arrive with scrollY > 0 and skip the new hero entirely —
      // the exact case `pastHero`'s own comment reserves ("a client-side nav to a new hero
      // page gets a fresh false … the NEW page's hero should show").
      //
      // A BACK/FORWARD navigation is the honest signal for a restored position: the browser
      // is putting the reader back somewhere they had been on THIS page. `navigation.type`
      // says so directly, where a scroll offset can only be guessed at.
      const navEntry = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      const restored = navEntry?.type === "back_forward";

      // Read BEFORE anything here touches the scroll position.
      let honourIntent = Boolean(hashTarget) || restored;

      // RESTORE TO "auto", NOT TO WHAT WE FOUND (HERO-03). Capturing the previous value and
      // putting it back looks careful and latches the bug in: hero page A sets "manual", a nav
      // to hero page B captures "manual" as ITS previous value, and B's unmount dutifully
      // restores "manual". Nothing ever hands restoration back to the browser, so back/forward
      // stays broken on every page for the rest of the session — measured: a deep link that
      // never touches this line still reported `scrollRestoration: "manual"`.
      //
      // "auto" is the browser default and the only correct resting state for a page that is
      // not currently running a settle. `didSetManual` keeps this honest in the other
      // direction too: a hero that never took restoration away does not hand anything back.
      if (!honourIntent) {
        // A true top arrival still starts at 0, so the settle plays exactly as it always has.
        //
        // `history.scrollRestoration = "manual"` USED TO SIT HERE AND IS GONE (HERO-03). It was
        // the whole of AC-HERO3.02's failure, and no amount of restoring-it-later fixed it:
        //
        //   • It is a property of the SESSION HISTORY ENTRY, not of this document, so it
        //     survives a full navigation — and on a full navigation React's cleanup never runs
        //     to put it back, because the document is discarded rather than unmounted.
        //   • Chrome propagates the current value to newly created entries, so a page visited
        //     AFTER a hero page was born "manual" too. Handing it back on `pagehide` was tried
        //     and measured: it changes the old entry, never the new one, and the no-hero page
        //     still read "manual" with zero heroes mounted.
        //   • Capturing the previous value and restoring that latched the bug in permanently —
        //     hero A sets "manual", hero B captures "manual" as its own previous value.
        //
        // And it was never load-bearing. The browser restores scroll DURING the load, before
        // this effect runs; `scrollTo(0, 0)` on the next line is what actually undoes it. All
        // "manual" bought was suppressing FUTURE restores for this entry — which is exactly
        // Back and Forward, the thing this story exists to give back.
        //
        // ON A PHONE THIS IS A RACE, AND BOTH OUTCOMES ARE NOW FINE (BACKLOG-0141). WebKit
        // restores the pre-reload position on its own schedule, sometimes AFTER this line.
        // Coarse mode is scroll-linked, so a late restore simply lands the reader docked where
        // they were; an early one is undone here and the hero plays. Fine mode used to answer
        // a late restore with an UPWARD glide whose frames poisoned the direction inference —
        // that inference is gone, so the glide is just a glide.
        window.scrollTo(0, 0);
      }

      // When we ARE honouring intent, restoration stays the browser's ("auto"), which is what
      // makes Back and Forward work on a hero page — and it is not left mutated for the next
      // page either, the defect's second half.

      // Keep the flow spacer in lockstep with the settle distance: it must reserve EXACTLY
      // SETTLE_VH of scroll so the first content element sits at the top when the hero docks.
      // Publishing the constant as the custom property the spacer derives from makes drift
      // impossible — they went out of step once (SETTLE_VH moved 0.7 → 0.95, the CSS stayed
      // 70dvh) and buried the first section behind the band.
      el.style.setProperty("--hero-settle-vh", String(SETTLE_VH * 100));

      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        // The attribute RECORDS the mode; it no longer PRODUCES the layout (BACKLOG-0165).
        // The static geometry is keyed on the media query too (`tlr-hero-static-arrival`,
        // styles/mixins/_hero.scss), so it is already painted by the time this line runs —
        // setting it here moves nothing. Waiting for it was a 0.18 CLS for these readers.
        el.dataset.heroStatic = "";
        el.style.setProperty("--hero-p", "0");
        // The cue still works, it just does not perform: an instant jump to the foot of the
        // static banner. Measured off the element rather than assuming SETTLE_VH, because in
        // static mode the hero is an in-flow banner with no spacer to reserve it (its image
        // is 80dvh, hero-shell.scss; the settling hero itself is 100dvh — John, 2026-09-10).
        goToContent = () => {
          window.scrollTo({ top: el.offsetTop + el.offsetHeight });
        };
        return () => {
          goToContent = null;
        };
      }

      // Published on the root so a stylesheet or a test can see which mode this reader got,
      // instead of re-deriving the media query and hoping it agrees.
      const coarse = window.matchMedia(COARSE_POINTER_QUERY).matches;
      el.dataset.heroInput = coarse ? "coarse" : "fine";

      let raf = 0;

      // MEASURE the spacer, don't recompute it — BACKLOG-0099. `.tlr-hero__spacer` already
      // reserves exactly one settle's worth of scroll via `calc(var(--hero-settle-vh, 120) *
      // 1svh)` (hero-shell.scss), and `svh` is the browser's own, always-correct notion of
      // the SMALL viewport. The settle used to derive its OWN answer to "how big is one
      // viewport" via `window.innerHeight * SETTLE_VH` — a second, independent measurement
      // that can disagree with the CSS one. Two disagreements found the same week:
      // (1) Android's address bar fires a burst of `resize` events *while the reader is
      // mid-scroll* as it collapses, and recomputing `window.innerHeight` on every one raced
      // the fade to finish almost immediately; (2) reported again on the FIX for (1), in
      // Chrome's device-toolbar emulation — `window.innerHeight` there does not reliably
      // match what the spacer resolves to, so the fade would stall short of finishing and a
      // faint fixed-position ghost of the hero stayed visible over the entire page, however
      // far down the reader scrolled. Reading the spacer's own rendered height sidesteps the
      // question of which JS viewport number to trust: there is only one number, and CSS
      // already computed it correctly. (`svh` rather than `dvh` since BACKLOG-0141, so the
      // number also holds still while a phone's toolbar collapses — see the spacer rule.)
      const spacer = el.querySelector<HTMLElement>(".tlr-hero__spacer");
      const measureDistance = () =>
        spacer ? spacer.getBoundingClientRect().height : window.innerHeight * SETTLE_VH;
      // Computed once per "session" rather than on every scroll frame, and refreshed only on
      // a settled resize (debounced below, see `onResize`) — so an in-gesture toolbar
      // animation can't move the goalposts mid-scroll either.
      let distance = measureDistance();
      // Set by the arrival, unset when the reader climbs back to the top (BACKLOG-0475; until
      // then it was never unset, the 2026-08-15 "one-time reveal"). A fresh mount (real page
      // load, or a client-side nav to a new hero page) gets a fresh `false` here, which is
      // correct: the NEW page's hero should show.
      // Fine mode only; coarse mode derives everything from position (see `update`).
      let pastHero = false;
      // True from the arrival's start to its landing. The one case where "above the dock line"
      // means the page fell short (the 08-18 ghosting fix) and not that the reader climbed.
      let arriving = false;
      let seenBelowTop = false;
      // How long an honoured arrival at y = 0 waits for a late restore before it counts as the top. A
      // reader sent Back to a page they left at the top gets the hero whole once it passes (Cesar).
      const LATE_RESTORE_MS = 1_000;
      const mountedAt = performance.now();
      let lateRestoreTimer = 0;
      // The last scroll's direction: where a stop in the in-between glides to (BACKLOG-0475).
      let lastY = window.scrollY;
      let heading: 1 | -1 | 0 = 0;
      // A climb reaching the top is still a gesture: the engine settles a few pixels off the clamp
      // (measured: 0, 6, 0) and an upward tail keeps arriving. Read as position, that re-armed gate
      // called it a scroll down and threw the page to the dock line. Until this passes, the top is
      // held. An actual downward wheel, key or swipe doesn't wait: it arrives by its own handler.
      const TOP_HOLD_MS = 500;
      let topHoldUntil = 0;
      // HERO-03: arriving with an intended position means the hero's one-time reveal has
      // already been spent — the reader is past it before the first frame. Start docked, in
      // the state the settle would have ENDED in, and skip the animation entirely.
      //
      // THIS DOES NOT USE THE `heroStatic` PATH, deliberately, even though that path also
      // means "no settle". Static mode makes the hero an in-flow banner with no spacer, which
      // CHANGES DOCUMENT HEIGHT — and the browser has already computed the fragment's position
      // against the spacer'd layout. Switching would move the target out from under the reader
      // and add exactly the layout shift AC-HERO3.05 caps. The spacer reserves the settle's
      // scroll at every value of `--hero-p`, so jumping to the docked END state leaves geometry
      // untouched: same document height as mid-settle, and the same one a JS-off reader gets.
      if (honourIntent) {
        pastHero = true;
        el.style.setProperty("--hero-p", "1");
        el.dataset.heroDocked = "";
        el.dataset.heroIdentityDocked = "";
        el.dataset.heroCueSpent = "";
      }
      // The fallback minimum since 0378 (the real minimum is the glide landing — see `landed`):
      // one-shot, never re-armed — see the file-level comment (§4) for why this replaces the
      // earlier re-armable hold that could lock the page indefinitely under a continuous
      // gesture. The ceiling timer is set only by `arriveAtContent()` itself,
      // never by an intercepted event, so nothing after the jump can extend it.
      const SCROLL_LOCK_MS = 1500;
      let locked = false;

      // THE TAIL OF THE ARRIVAL GESTURE (John, 2026-09-14: "the initial hero scroll gesture
      // lands perfectly, then scrolls up a fraction more hiding the top part of the content
      // column"). A trackpad flick on macOS keeps emitting wheel events for two to three
      // seconds as its momentum decays, and those events would scroll the page past the
      // landing. So the lock outlives the glide — but only for WHEEL input, only for the tail
      // of the gesture that caused the arrival, and only for ABSORB_CAP_MS after the landing
      // (John, 2026-10-07: the page belongs to the reader at once for any NEW input). The
      // judge (`hero-wheel-cadence.ts`) says which wheel event is the reader's. Keys and touch
      // are never held after the landing: they carry no momentum, so there is no tail of
      // theirs to absorb. The 4s ceiling stays as the backstop for a glide that never lands.
      const SCROLL_LOCK_CEILING_MS = 4000;
      let lastWheelAt = 0;
      let lockedAt = 0;
      let ceilingTimer = 0;
      // The minimum is the arrival itself (0378): input is judged from the frame the glide
      // lands. The clock stays as the fallback for a glide that never reports landing.
      let landed = false;
      let landedAt = 0;
      const wheelJudge = createWheelJudge();
      // `?hero-trace` on the URL: every wheel decision to the console, so a tail that leaks
      // on a real trackpad can be read rather than guessed at (Jen, BACKLOG-0141 §4.4).
      const trace = /(?:^|[?&])hero-trace(?:=|&|$)/.test(window.location.search);
      // ms since the landing (or since the fallback minimum); null while the glide is in flight.
      const sinceLanding = (now: number): number | null =>
        landed ? now - landedAt : now - lockedAt >= SCROLL_LOCK_MS ? now - lockedAt - SCROLL_LOCK_MS : null;
      // WHEN THE TAIL LEAKS ANYWAY, CORRECT IT (John, 2026-09-14, on the desktop: "flick
      // settles then rolls up again hiding content"). A backstop the specs assert is never
      // needed: if the page stops past the content top by less than a quarter of a viewport
      // while the lock still holds and nothing of the reader's has moved it, snap back,
      // instantly — a wall, not a spring (John, 2026-08-15). ANY release disarms it, and so
      // does a key or a touch: what moves the page after that is the reader, and pulling the
      // reader's own scroll back is the bounce John rejected (and, until 2026-10-07, the
      // reason one ArrowDown after the landing was undone: it took three).
      const TAIL_CATCH_VH = 0.25;
      let tailArmed = false;
      const release = () => {
        window.clearTimeout(ceilingTimer);
        locked = false;
        tailArmed = false;
        arriving = false;
      };

      // `behavior: "smooth"` for the DOWNWARD arrival (John, 2026-08-15 — an instant jump
      // shipped first and read as "no hero experience," just a blink with nothing to watch).
      // Safe to animate now in a way it was not before this file's rewrite: the ONLY thing
      // that made smooth scrolling dangerous was the OLD re-armable hold, which a continuous
      // gesture could extend forever. The fixed, one-shot `locked` window below is not
      // extendable by anything — the animation has a hard ceiling to finish inside regardless
      // of what the input device is still doing.
      //
      // The hold at the top (`update`'s backstop, below) takes `instant: true` instead: animating
      // that correction smoothly reads as a bounce (John, 2026-08-15). A boundary should feel like
      // a wall, not a spring.
      // "Already there" is within a pixel, not `===`: the spacer is fractional on a phone
      // (796.797 on an iPhone 14) and every engine lands on an integer neighbour of it — WebKit
      // on 796 — so an exact comparison re-issues the scroll forever and a `< distance` test
      // reads the landing as "still in the in-between" (BACKLOG-0141's snap, generalised).
      const arrive = (top: number, opts?: { instant?: boolean }) => {
        if (Math.abs(window.scrollY - top) < 1) return;
        window.scrollTo({ top, behavior: opts?.instant ? "instant" : "smooth" });
      };

      const arriveAtContent = () => {
        arrive(distance);
        pastHero = true;
        arriving = true;
        tailArmed = true;
        locked = true;
        landed = false;
        lockedAt = performance.now();
        // Seeded from the stream, not Infinity (0378): nothing is judged before the glide
        // lands anyway, and by then the events refused during it have set the real envelope.
        wheelJudge.reset();
        window.clearTimeout(ceilingTimer);
        // The ceiling until the glide lands; from the landing, the absorb cap (`update`).
        ceilingTimer = window.setTimeout(release, SCROLL_LOCK_CEILING_MS);
      };

      const DOCK_SNAP = 0.995;
      // Where, on a coarse pointer, the identity becomes the header's mark — the stacked mark
      // has faded to nothing here (hero-shell.scss), and the horizontal one fades in from it.
      // The same number is baked into that stylesheet's two opacity curves; keep them together.
      const IDENTITY_DOCK_AT = 0.4;

      // THE IDENTITY HAS ITS OWN ATTRIBUTE (John, 2026-09-14, after v0.9.73 was rolled back:
      // "can we isolate the scroll down out of hero position? … make the vertical stacked
      // wordmark fade out earlier in sequence and the main content horizontal wordmark appear
      // earlier"). v0.9.73 moved `data-hero-docked` itself to the midpoint and took the Text
      // Hero's whole composition with it (`text-hero.scss` hides it on docked). `docked` still
      // means the settle is complete; `data-hero-identity-docked` means only "the identity is
      // the header's mark now". On a fine pointer they coincide; on a coarse pointer the
      // identity docks at IDENTITY_DOCK_AT of the pull, and hero-shell.scss fades the stacked
      // mark out into that moment and the horizontal one in out of it. Every other consumer
      // of `docked` — the composition, the cue, the site layer — is untouched.
      const setIdentityDocked = (on: boolean) => {
        if (on) el.dataset.heroIdentityDocked = "";
        else delete el.dataset.heroIdentityDocked;
      };
      const setDocked = (docked: boolean) => {
        if (docked) el.dataset.heroDocked = "";
        else delete el.dataset.heroDocked;
        if (docked) el.dataset.heroCueSpent = "";
        else delete el.dataset.heroCueSpent;
        if (!coarse) setIdentityDocked(docked);
      };

      const update = () => {
        raf = 0;
        const y = window.scrollY;
        const raw = distance > 0 ? Math.min(1, Math.max(0, y / distance)) : 1;
        // SNAP TO 1 INSIDE THE LAST HALF-PERCENT (John, 2026-09-12: "if it stops at 0.998 or
        // something I think we can just shove it to 1"). `distance` is the spacer's rendered
        // height and is fractional on a high-DPR phone (796.796875 on an iPhone 14, 1006.8 on a
        // Pixel 7) while a finger lands on whatever `scrollY` it lands on — so a reader resting
        // at the content top reads p = 0.9992, not 1, and "docked" (below) never flips: the
        // identity stays in its column layout with the page's content painting over its lower
        // half, which is the half-a-wordmark-in-the-band frame from BACKLOG-0141's review. A
        // position within 0.5% of the settle distance IS the dock; the geometry has nothing
        // left to interpolate at that scale.
        const p = raw >= DOCK_SNAP ? 1 : raw;
        el.style.setProperty("--hero-p", p.toFixed(4));

        if (coarse) {
          // COARSE: the position IS the state. Docked exactly when the reader has scrolled the
          // whole settle distance, un-docked again if they come back — no latch, because a
          // latch with the spacer still in flow is 120svh of empty page above the content
          // (frame 2 of BACKLOG-0141's evidence), and collapsing the spacer instead would be
          // the layout shift AC-HERO3.05 caps. `honourIntent` needs nothing extra here: a
          // fragment or a restored position simply computes as whatever `p` it sits at.
          setDocked(p >= 1);
          setIdentityDocked(p >= IDENTITY_DOCK_AT);
          return;
        }

        // THE TAIL ENDS WHERE THE CATCH ZONE ENDS (v0.9.96). A momentum tail only ever carries
        // the page further down, so once the page has been anywhere past the zone the tail
        // catch would snap back from, whatever brought it there was the reader: a scrollbar
        // drag, a key, a programmatic scroll. The wheel-stream gap only disarms on wheel input,
        // and without this a reader who docked, dragged on, and came back up into the zone
        // inside the 4s ceiling was pulled to the dock line. Found as hero-touch AC-01 failing
        // ~3 in 10 on v0.9.95 and v0.9.96 alike (its scrollTo past the zone, then back).
        if (tailArmed && y - distance >= window.innerHeight * TAIL_CATCH_VH) tailArmed = false;
        if (arriving && distance > 0 && y / distance >= DOCK_SNAP) arriving = false;
        if (locked && !landed && distance > 0 && y / distance >= DOCK_SNAP) {
          landed = true;
          landedAt = performance.now();
          // The cap is a clock, not only a check on the next wheel event: at ABSORB_CAP_MS
          // after the landing the lock is gone, whatever is or is not arriving.
          window.clearTimeout(ceilingTimer);
          // The trace's next wheel line then reads `open … landing+Nms`.
          ceilingTimer = window.setTimeout(release, ABSORB_CAP_MS);
        }

        // The backstop (§1/§2 above): whatever got scrollY here — a bypassed input, a hash
        // jump, a scrollbar drag, bfcache scroll restoration — this is what actually decides
        // where the page may rest, independent of which event handler (if any) saw it coming.
        //
        // THE TOP RE-ARMS THE GATE (BACKLOG-0475). There is no floor any more; a reader who
        // climbs all the way back has the hero whole, as on first load, and the next downward
        // gesture is an arrival again. `honourIntent` stops counting too: they've left the
        // place they were sent to.
        //
        // `seenBelowTop`: a reader who has never left y = 0 hasn't climbed anything. An honoured
        // arrival (Back, a fragment) can mount before its position lands: WebKit restores on its
        // own schedule, sometimes after this runs. Re-arming there threw the restore away (HERO-03).
        if (y >= 1 || performance.now() - mountedAt > LATE_RESTORE_MS) seenBelowTop = true;
        if (pastHero && !arriving && seenBelowTop && y < 1) {
          release();
          pastHero = false;
          honourIntent = false;
          topHoldUntil = performance.now() + TOP_HOLD_MS;
        } else if (!pastHero && y > 0) {
          if (performance.now() < topHoldUntil) arrive(0, { instant: true });
          else arriveAtContent();
        }

        // Binary now, not a threshold crossing mid-tween (John, 2026-08-15) — there is no
        // resting position between "hero" and "docked" left to cross through (§1/§2 above),
        // so the identity flips exactly when the rest of the page does.
        //
        // AFTER the backstop, not before it (BACKLOG-0141, found by `hero-text.spec.ts`'s
        // "rests full-bleed, then settles" — red on develop before this branch). A scroll that
        // lands EXACTLY on `distance` in one move — a `scrollTo`, a scrollbar drag — makes
        // `arrive()` a no-op (already there), so no further scroll event ever comes; if the
        // docked state was written before `arriveAtContent()` flipped `pastHero` in this same
        // frame, nothing re-runs this to write it afterwards, and the page sits at p = 1 with
        // the identity still in its column layout.
        // `arriving`: the glide docks at its first frame, as it always has (the page is on its
        // way). A climb isn't: the docked look lifts when the page leaves the dock line, and
        // the settle runs backward with the position, as on a phone. A reader sent to a
        // fragment above the dock line stays docked (HERO-03).
        setDocked(pastHero && (arriving || honourIntent || p >= 1));
      };

      // Stamped on every scroll event (not per frame): the coarse tap handler asks "is the
      // page still moving" against it.
      let lastScrollAt = 0;
      const onScroll = () => {
        lastScrollAt = performance.now();
        const y = window.scrollY;
        if (y !== lastY) heading = y > lastY ? 1 : -1;
        lastY = y;
        if (!raf) raf = requestAnimationFrame(update);
      };

      // Resize is handled SEPARATELY from scroll and debounced: a genuine size change
      // (rotation, window resize, pinch zoom) should recalibrate `distance`, but the burst
      // of `resize` events an address-bar animation fires while the reader is mid-scroll
      // must not — that burst landing on the SAME per-frame recompute `update()` used to do
      // was the bug (see `distance` above). Recalibrating a beat after resize activity
      // settles keeps the denominator stable through the gesture that matters and still
      // correct afterward.
      let resizeTimer = 0;
      const onResize = () => {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          distance = measureDistance();
          onScroll();
        }, 200);
      };

      // A page restored from the back-forward cache comes back with THIS CLOSURE INTACT — no
      // script re-runs, no `navigation.type` to read, every `let` above exactly as it was when
      // the reader tapped away (BACKLOG-0141: this is how Safari, and not Chrome, handed a
      // reader a page that was already frozen before its first frame). `persisted` is the
      // browser's own word for that case. Re-derive what can go stale from what is true now:
      // the viewport may have changed, a lock window may have been mid-flight, a touch may
      // have been mid-gesture. `pastHero` is left alone — it is a fact about this page view,
      // and the reader coming back to a docked page is still past the hero.
      // Declared here, above `onPageShow`, because that handler clears it in BOTH modes and
      // coarse mode returns before the touch handlers that use it are ever reached.
      let touchStartY: number | null = null;
      const onPageShow = (e: PageTransitionEvent) => {
        if (!e.persisted) return;
        window.clearTimeout(ceilingTimer);
        locked = false;
        arriving = false;
        touchStartY = null;
        distance = measureDistance();
        update();
      };

      // ---- COARSE POINTER: scroll-linked, nothing intercepted ------------------------------
      if (coarse) {
        // THE GLIDE IS OURS, NOT THE BROWSER'S (John, 2026-09-14: "gentle ones settle but the
        // animation is really slow"). `scrollTo({ behavior: "smooth" })` is paced by the engine
        // for reading — its duration grows with distance and on iOS runs well past a second —
        // which is right for a TOC link and wrong for a landing. A landing is ~260ms, eased
        // out, the same whether it is correcting 40px or 1400px: the reader let go, the page
        // takes its place, done.
        //
        // INTERRUPTIBLE BY CONSTRUCTION. Each frame sets the position and remembers what it
        // set; if the next frame finds the page somewhere else, a finger moved it and the
        // glide stops immediately — the reader's gesture wins, always, and the next
        // `scrollend` asks again. That is the same posture as everything else on this path:
        // we never argue with the gesture, we act between gestures.
        const GLIDE_MS = 260;
        let glideRaf = 0;
        // Where the page last came to rest by the reader's own hand or a completed glide; the
        // scrollend handler reads direction from it. Declared here because the glide sets it.
        let restY = window.scrollY;
        const glide = (top: number) => {
          if (glideRaf) cancelAnimationFrame(glideRaf);
          const from = window.scrollY;
          if (Math.abs(from - top) < 1) return;
          const t0 = performance.now();
          let expected = from;
          const step = (now: number) => {
            if (Math.abs(window.scrollY - expected) > 2) {
              glideRaf = 0;
              return; // a finger moved the page — the glide yields
            }
            // Clamped at BOTH ends: a rAF timestamp is the frame's start and can precede the
            // `performance.now()` taken when the glide was requested, so the first `k` can be
            // slightly negative — which pushed `expected` below 0, the browser clamped the
            // scroll to 0, and the "a finger moved the page" test above read the difference
            // as interference and aborted the glide on its own first frame.
            const k = Math.min(1, Math.max(0, (now - t0) / GLIDE_MS));
            const eased = 1 - Math.pow(1 - k, 3);
            expected = from + (top - from) * eased;
            window.scrollTo({ top: expected, behavior: "instant" });
            if (k < 1) {
              glideRaf = requestAnimationFrame(step);
            } else {
              glideRaf = 0;
              // The destination IS the new rest. The final frame often lands on a position the
              // previous frame already reached (integer rounding), so no scroll event and no
              // `scrollend` follow it — and the scrollend handler, which ignores the glide's
              // own events, would otherwise be left holding the rest from BEFORE the glide.
              restY = top;
            }
          };
          glideRaf = requestAnimationFrame(step);
        };

        // The cue — and since v0.9.71 the whole hero — drives the same glide the gesture
        // path lands with, so the two cannot drift.
        goToContent = () => {
          if (window.scrollY < distance) glide(distance);
        };

        // THE IN-BETWEEN IS NOT A PLACE TO REST (John, 2026-09-14: "scrolling doesn't put the
        // user smoothly at the top of content, only the arrow click does — and scrolling back
        // up on the phone you can get lost in the in-between stages; better for attention to
        // not allow that, without reintroducing the issues we started fixing").
        //
        // Every mechanism that froze a phone acted BEFORE the scroll — `preventDefault`, a
        // lock, a direction guessed from an event it had itself suppressed. This one acts
        // AFTER it. `scrollend` is the browser's own word that the finger and the momentum
        // are both finished; if the page came to rest between the hero and the content top,
        // glide to the end it was heading toward — down to the content top, up to the hero.
        //
        // Why it cannot deadlock: nothing is intercepted, so every gesture lands and every
        // gesture produces a real `scrollend`; direction is two REAL rest positions compared,
        // never an inference. A touch mid-glide stops the glide (the browser's rule, not
        // ours), and the next `scrollend` simply asks again. On an engine without
        // `scrollend` (iOS before 26.2) the in-between stays scroll-linked — today's
        // behaviour, no regression. `restY` starts at wherever the page mounted, which for a
        // restored position (HERO-03) is the honest "where were we" rather than 0.
        //
        // AND THE ARRIVAL GESTURE ALWAYS LANDS AT THE CONTENT TOP (John, 2026-09-14: "if I
        // scroll down I can still blow past the settle when the gesture ends"; then, on the
        // ¾-viewport catch that shipped as v0.9.71: "hard flicks still scroll past the settle
        // point"). A flick's momentum from the hero at rest does not care where the content
        // top is, and the reader's intent from the hero is one thing: in. So the rule is the
        // desktop's rule — the FIRST gesture is the arrival, whatever its strength — with the
        // phone's posture: after the scroll, never before it. If the gesture STARTED FROM THE
        // HERO AT REST (`restY === 0`) and ended anywhere past the content top, glide back to
        // it. A gesture from anywhere below the hero is never touched; going deep is the
        // second gesture, from the content top. The ¾-viewport "deliberate deep flick"
        // exception was a hedge, and John's thumb said it was wrong.
        const onScrollEndCoarse = () => {
          // THE GLIDE'S OWN SCROLLENDS ARE NOT THE READER'S (John, 2026-09-14, production
          // v0.9.72: "still fucked up on hero button click"). Every per-frame `scrollTo` the
          // glide issues fires a `scrollend` of its own; this handler read each one as "the
          // page stopped in the in-between, heading down" and called `glide(distance)` again —
          // restarting the ease-out from wherever the last frame left it. Half the remaining
          // distance every ~100ms: a cue tap traced 288 → 564 → 666 → 723 → 755 → 772 → 796
          // over 1.1s instead of landing in 260ms. While a glide is in flight, the only thing
          // that may stop it is a finger — and the glide's own interference check handles
          // that by clearing `glideRaf`, after which the next scrollend is heard again.
          if (glideRaf) return;
          const y = window.scrollY;
          // The same "within the last half-percent is the dock" that `update` applies to
          // --hero-p — a landing one integer short of a fractional spacer is AT the content
          // top, not in the in-between, or WebKit's 796 against 796.797 would be read as
          // "heading up" and sent back to the hero.
          const docked = distance > 0 && y / distance >= DOCK_SNAP;
          if (y > 0 && !docked) {
            glide(y > restY ? distance : 0);
          } else if (restY === 0 && docked) {
            glide(distance);
          }
          restY = y;
        };

        // THE WHOLE HERO IS THE BUTTON (John, 2026-09-14: "can we expand the hero button hit
        // area"). A tap is not a scroll gesture, so this intercepts nothing: a tap that lands
        // on the hero's own surface while the hero is showing — not on a link, a button or the
        // nav — goes to the content, the same `goToContent` the cue drives.
        //
        // POINTER EVENTS, NOT `click`: iOS WebKit does not synthesise a click for a tap on a
        // non-interactive element (the hero layer is `pointer-events: none`, so the tap lands
        // on whatever sits under the photograph — `<main>`), and a document-level click
        // listener never hears it. `pointerdown`/`pointerup` fire regardless; a tap is a pair
        // within 10px and 500ms of each other, which is also what keeps a drag from counting.
        //
        // A TOUCH THAT STOPS MOMENTUM IS NOT A TAP. John: "the tap in mid-gesture to realign up
        // or down is a win" — that touch must remain a stop, and the `scrollend` settle above
        // then realigns in the direction the reader was going. A pointer that lands while the
        // page is still moving (a scroll event within the last 150ms) is that stop, and is
        // ignored here.
        const TAP_MAX_PX = 10;
        const TAP_MAX_MS = 500;
        const STOP_TAP_WINDOW_MS = 150;
        const INTERACTIVE = "a, button, input, select, textarea, label, [role='button'], .tlr-primary-nav, .tlr-nav-toggle";
        let tapStart: { x: number; y: number; t: number } | null = null;
        const onPointerDown = (e: PointerEvent) => {
          if (performance.now() - lastScrollAt < STOP_TAP_WINDOW_MS) {
            tapStart = null;
            return;
          }
          tapStart = { x: e.clientX, y: e.clientY, t: performance.now() };
        };
        const onPointerUp = (e: PointerEvent) => {
          const start = tapStart;
          tapStart = null;
          if (!start) return;
          if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP_MAX_PX) return;
          if (performance.now() - start.t > TAP_MAX_MS) return;
          if (distance > 0 && window.scrollY / distance >= DOCK_SNAP) return;
          if ((e.target as Element | null)?.closest?.(INTERACTIVE)) return;
          goToContent?.();
        };

        update();
        window.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("scrollend", onScrollEndCoarse, { passive: true });
        window.addEventListener("resize", onResize, { passive: true });
        window.addEventListener("pageshow", onPageShow);
        document.addEventListener("pointerdown", onPointerDown, { passive: true });
        document.addEventListener("pointerup", onPointerUp, { passive: true });
        return () => {
          goToContent = null;
          if (glideRaf) cancelAnimationFrame(glideRaf);
          document.removeEventListener("pointerdown", onPointerDown);
          document.removeEventListener("pointerup", onPointerUp);
          window.removeEventListener("scroll", onScroll);
          window.removeEventListener("scrollend", onScrollEndCoarse);
          window.removeEventListener("resize", onResize);
          window.removeEventListener("pageshow", onPageShow);
          window.clearTimeout(resizeTimer);
          if (raf) cancelAnimationFrame(raf);
        };
      }

      // ---- FINE POINTER: the gate -----------------------------------------------------------

      // The gap the fixed 1.5s `locked` window can leave open (found live, 2026-08-18, on a
      // Text Hero with an unusually long headline — bih-25-1's /psychedelic-therapy): the
      // downward arrival's `scrollTo({behavior:"smooth"})` doesn't always finish reaching
      // `distance` before the reader's own gesture (real trackpad momentum, not the killed
      // wheel/touch/key events above) settles first. `pastHero`/`data-hero-docked` are
      // already true the instant the gesture fired, but `--hero-p` only reaches 1 once the
      // animation actually lands — and if the reader stops scrolling in that gap, NOTHING
      // else re-runs `update()`: no further scroll event ever fires, so the arrival is stuck
      // mid-transition (the headline still full-size, not yet faded) with the in-column
      // fallback copy already scrolled into view underneath it — the exact double-exposure
      // ghosting reported. A longer composition (more to read before scrolling again) makes
      // the reader more likely to stop inside the gap than a one-line headline that docks
      // almost instantly, which is why this reads as page-specific rather than universal.
      //
      // `scrollend` is the browser's own authoritative "nothing is moving anymore" signal —
      // fired once, whether the prior motion was the programmatic glide, momentum, or both —
      // so the correction below runs UNCONDITIONALLY, ignoring `locked` on purpose: there is
      // no animation left to avoid fighting once the browser itself confirms motion has
      // stopped. A no-op in the ordinary case (the glide already landed on `distance`).
      // Unsupported in a very old browser: the listener simply never fires there, which is
      // exactly today's behaviour — no regression, just no fix on that engine either.
      //
      // `< distance`, NOT `!== distance` (John, 2026-08-17 — caught live, same day, from a
      // page that would no longer scroll past the fold at all). `!==` matches BOTH the stuck-
      // short case this exists for AND the entirely ordinary case of the reader scrolling
      // FURTHER DOWN into the page after docking — `distance` is where the dock completes, not
      // a ceiling. Every scroll-then-stop anywhere below the fold was snapping the reader back
      // up to the dock line, over and over, because `scrollend` fires at the end of ANY
      // scroll, not just the arrival's own.
      const onScrollEnd = () => {
        const y = window.scrollY;
        // "Landed short" is judged with the dock's own half-percent, not `< distance` — the
        // glide lands on an integer (914) against a fractional spacer (914.4), and an exact
        // comparison called every landing short.
        //
        // AND IT NO LONGER RELEASES THE LOCK (John's trace, 2026-09-14: the lock opened at
        // t+512ms with no RELEASE line — this branch, the 08-18 ghosting fix, called
        // `release()` the instant the glide landed, because back then the lock's only job was
        // the glide. Its job is the tail now, and the next 700ms of Δ3…Δ1 walked straight in.)
        // The correction and the `update()` are what the ghosting fix needed; the release was
        // only ever incidental.
        if (arriving && distance > 0 && y / distance < DOCK_SNAP) {
          // console: opt-in trace, only with ?hero-trace in the URL
          if (trace) console.log(`[hero] scrollend y=${Math.round(y)} — landed short, correcting (lock kept)`);
          arrive(distance, { instant: true });
          update();
        } else if (pastHero && !honourIntent && distance > 0 && y >= 1 && y / distance < DOCK_SNAP) {
          // THE IN-BETWEEN IS NOT A PLACE TO REST, on a trackpad either (BACKLOG-0475, the
          // phone's rule from 2026-09-14). The reader stopped on the way somewhere: finish it.
          // console: opt-in trace, only with ?hero-trace in the URL
          if (trace) console.log(`[hero] scrollend y=${Math.round(y)} — in-between, heading ${heading}`);
          arrive(heading > 0 ? distance : 0);
        } else if (
          pastHero &&
          tailArmed &&
          y > distance &&
          y - distance < window.innerHeight * TAIL_CATCH_VH &&
          locked
        ) {
          // console: opt-in trace, only with ?hero-trace in the URL
          if (trace) console.log(`[hero] scrollend y=${Math.round(y)} — tail LEAKED by ${Math.round(y - distance)}px, correcting`);
          arrive(distance, { instant: true });
        }
      };

      // Every wheel/touchmove/keydown handler below shares this shape: refuse what the lock
      // holds (the glide; for wheel, also its own tail); otherwise kill the ONE input that would
      // move the page from where it may rest, and let `arriveAtContent`/the backstop move it.
      // `{ passive: false }` is required for preventDefault to have any effect on wheel/
      // touchmove — modern browsers default touch/wheel listeners to passive for scroll perf,
      // and a passive listener's preventDefault call is silently ignored.
      // The event's clock, not the handler's (`eventTime`, BACKLOG-0380 N2).
      const onWheel = (e: WheelEvent) => {
        const now = eventTime(e);
        const delta = Math.abs(e.deltaY);
        if (locked) {
          const fresh = wheelJudge.isNewHand(e.deltaY, now - lastWheelAt, sinceLanding(now));
          // console: opt-in trace, only with ?hero-trace in the URL
          if (trace)
            console.log(
              `[hero] wheel Δ${delta.toFixed(1)} +${(now - lastWheelAt).toFixed(0)}ms t+${(now - lockedAt).toFixed(0)}ms ${wheelJudge.note} ${fresh ? `RELEASE(${wheelJudge.rule})` : "refused"}`,
            );
          if (fresh) {
            // And fall through: this event is the reader's, handle it normally. `release`
            // disarms the tail catch too — where the reader takes the page is theirs (F3).
            release();
          } else {
            lastWheelAt = now;
            e.preventDefault();
            return;
          }
        } else if (trace) {
          // console: opt-in trace, only with ?hero-trace in the URL
          console.log(`[hero] wheel Δ${delta.toFixed(1)} +${(now - lastWheelAt).toFixed(0)}ms open y=${Math.round(window.scrollY)}${landed ? ` landing+${(now - landedAt).toFixed(0)}ms` : ""}`);
        }
        lastWheelAt = now;
        if (e.deltaY < 0 && !pastHero) topHoldUntil = performance.now() + TOP_HOLD_MS;
        if (e.deltaY > 0 && !pastHero) {
          e.preventDefault();
          arriveAtContent();
        }
      };

      // Touch on a FINE-pointer device (a touchscreen laptop, a tablet with a trackpad):
      // direction comes from the finger's own travel since `touchstart`, never from the scroll
      // listener — see `touchScrollDirection` for the deadlock that rule closes.
      const onTouchStart = (e: TouchEvent) => {
        touchStartY = e.touches[0]?.clientY ?? null;
      };
      // Keys and touch have no momentum: refused only while the glide is in flight, the
      // reader's from the landing on, and what they move the tail catch leaves alone. The
      // wheel lock stays for the wheel's own tail (John, 2026-10-07: "the arrow down click
      // needs three clicks to release the page scroll" — the 600ms hand lift held keys for
      // the whole of a flick's tail, and the catch pulled the first presses back).
      const heldForGlide = () => locked && sinceLanding(performance.now()) === null;
      const onTouchMove = (e: TouchEvent) => {
        if (heldForGlide()) {
          e.preventDefault();
          return;
        }
        tailArmed = false;
        const finger = e.touches[0];
        if (touchStartY === null || !finger) return;
        const dir = touchScrollDirection(touchStartY, finger.clientY);
        if (dir > 0 && !pastHero) {
          e.preventDefault();
          arriveAtContent();
        }
      };

      // The keyboard-equivalent gestures (PQ-6 — this has to work for a keyboard reader too,
      // not only pointer/touch). Home/End are deliberately NOT included: those are "jump to
      // the very top/bottom," a different intent than "advance one screen."
      const DOWN_KEYS = new Set(["PageDown", " ", "ArrowDown"]);
      const UP_KEYS = new Set(["PageUp", "ArrowUp"]);
      const onKeyDown = (e: KeyboardEvent) => {
        // Shift+Space pages UP.
        const key = e.key === " " && e.shiftKey ? "PageUp" : e.key;
        if (!DOWN_KEYS.has(key) && !UP_KEYS.has(key)) return;
        if (heldForGlide()) {
          e.preventDefault();
          return;
        }
        tailArmed = false;
        if (DOWN_KEYS.has(key) && !pastHero) {
          e.preventDefault();
          arriveAtContent();
        }
      };

      // The scroll-cue button drives the exact same path scroll/touch/keyboard do (req: "all
      // gestures, taps, clicks use the same programmatic scroll into place", John, 2026-08-15)
      // — not a separate scrollTo of its own. Guarded by `pastHero` for the same reason the
      // gesture handlers are: once landed, nothing should re-trigger the jump.
      goToContent = () => {
        if (!pastHero) arriveAtContent();
      };

      update();
      // Nothing scrolls on a page left at the top, so the clock runs the check once.
      if (pastHero) lateRestoreTimer = window.setTimeout(update, LATE_RESTORE_MS + 50);
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("scrollend", onScrollEnd, { passive: true });
      window.addEventListener("resize", onResize, { passive: true });
      window.addEventListener("pageshow", onPageShow);
      window.addEventListener("wheel", onWheel, { passive: false });
      window.addEventListener("touchstart", onTouchStart, { passive: true });
      window.addEventListener("touchmove", onTouchMove, { passive: false });
      window.addEventListener("keydown", onKeyDown);
      return () => {
        goToContent = null;
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("scrollend", onScrollEnd);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("pageshow", onPageShow);
        window.removeEventListener("wheel", onWheel);
        window.removeEventListener("touchstart", onTouchStart);
        window.removeEventListener("touchmove", onTouchMove);
        window.removeEventListener("keydown", onKeyDown);
        window.clearTimeout(resizeTimer);
        window.clearTimeout(ceilingTimer);
        window.clearTimeout(lateRestoreTimer);
        if (raf) cancelAnimationFrame(raf);
      };
  })();

  return () => {
    off?.();
    offCue();
  };
}

/** Enhance every hero in `root`. One per page in practice; written for any number. */
export function enhanceHeroes(root: ParentNode = document): () => void {
  const offs = Array.from(root.querySelectorAll<HTMLElement>(".tlr-hero")).map(enhanceHeroSettle);
  return () => {
    for (const off of offs) off();
  };
}
