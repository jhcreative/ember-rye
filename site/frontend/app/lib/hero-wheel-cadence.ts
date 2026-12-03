// The desktop hero's wheel judge: while the arrival's lock holds, is THIS wheel event the
// momentum tail of the gesture that triggered it, or the reader's next gesture? Moved out of
// `hero-settle.ts` (BACKLOG-0233) so the rule can be read, and tested, without a browser.
//
// HISTORY, SHORT. A quiet-gap rule (v0.9.70) could not tell a tail from a new hand: a real
// trackpad's late momentum gaps grow past any window that still releases promptly. Magnitude
// against a decaying envelope could (09-14), but its release rules were dead code until 0378
// (the envelope was seeded with Infinity), and 0378/0380 then grew five of them — rate, steady,
// notch, slow, plus a 600ms hand lift in hero-settle — each a patch for a shape the last missed.
//
// WHY THEY STILL HELD THE READER (John, 2026-10-07, v1.0.6 on a Mac: "trackpad and arrow key
// down still keep user from scrolling main content after arriving from hero"; v1.0.5 "is better
// on flick"). A real new trackpad gesture RAMPS: its speed climbs over several events, 1.2–1.6×
// each. The rate rule wanted 2× in ONE event against an envelope that every rising event had
// just raised, so a ramp never passed it — and that envelope was the FLICK's peak decaying at
// 400ms, slower than the flick itself, so it sat above any gentle new hand for the whole tail;
// steady and notch measure against the flick's peak,
// which a gentle second gesture never reaches; slow wants sparse events; and the hand lift can
// never come while the fingers are moving. Only the 4s ceiling was left. v1.0.5 measured gaps
// on the handler's clock, whose jitter now and then read a 2× by accident and let the reader
// through; 0380 N2's `e.timeStamp` made the clock honest, and the blind spot became certain.
//
// THE RULE NOW (Jony's intent: after the landing the page belongs to the reader at once; only
// the momentum tail of the SAME gesture may be absorbed). A tail only ever FALLS: it keeps its
// direction, its speed decays, and it drifts away from its peak. So a wheel event is the reader
// when it does what a tail cannot —
//   • turns round (`reversal`);
//   • CLIMBS over the tail's own level — the fastest of its last three events, which follows
//     the tail down as it decays and still spans Chrome's 3, 2, 4 jitter: twice it at once,
//     or 1.25× it on the second rising event in a row — the ramp (`climb`). A sparse jitter
//     (16 after 8, F8) rises once and falls again, and a coalesced late event carries its
//     gap's travel at the tail's own speed, which is why this is a RATE, px/ms on the
//     event's clock (F1, N2);
//   • HOLDS the stream's peak twice in a row — a mouse rolling at a constant notch (`steady`);
// and, whatever the cadence, once the absorb CAP after the landing has passed (`cap`).
//
// THE CAP, 400ms (the backstop that makes "once and for all" true). The traces: John's 09-14
// paste had the tail at Δ3 at the landing (t+512ms) falling to Δ1 over the next 700ms, so 400ms
// in it is Δ1–2 a frame — what passes the cap is a ~20px drift, not a scroll. 0378 measured the
// slowest honest release at 178ms (one notch after landing); 400ms is twice that, and under the
// half second a reader feels as "frozen". A long, hard flick's last momentum now drifts on past
// the content top after the cap — momentum, never a bounce — where 0378 held the page 4s for it.

const NEW_HAND_MIN_PX = 4;
const TAIL_LEVEL_EVENTS = 3;
const CLIMB_AT_ONCE = 2;
const CLIMB_ON_A_RAMP = 1.25;
const HOLD_AT_PEAK = 0.9;
/** Absorb at most this long after the landing; see THE CAP above. */
export const ABSORB_CAP_MS = 400;
// A frame is the shortest gap a rate is measured over, so two events in one frame do
// not divide by ~0.
const MIN_GAP_MS = 16;

/** Which rule released the lock ("" = none): for the `?hero-trace` line. */
export type HandRule = "" | "reversal" | "climb" | "steady" | "cap";

export interface WheelJudge {
  /** Feed one wheel event: its SIGNED deltaY, the ms since the previous wheel event, and the
   *  ms since the arrival landed (null while the glide is still in flight: nothing is judged
   *  then, the arrival owns it). True = the reader's. Every event joins the stream's state. */
  isNewHand(deltaY: number, gap: number, sinceLanding: number | null): boolean;
  /** A new arrival: the stream starts over. Seeded from the stream, not Infinity (0378). */
  reset(): void;
  /** What the last `isNewHand` decided, and the numbers it decided on. */
  readonly rule: HandRule;
  readonly note: string;
}

export function createWheelJudge(): WheelJudge {
  let recent: number[] = []; // px/ms, the last TAIL_LEVEL_EVENTS rates: the tail's own level
  let peak = 0; // px, the stream's largest delta
  let lastRate = 0;
  let rising = 0; // events in a row each faster than the one before
  let holding = 0; // events in a row at the stream's peak, after the landing
  let rule: HandRule = "";
  let note = "";
  return {
    isNewHand(deltaY, gap, sinceLanding) {
      const landed = sinceLanding !== null;
      const delta = Math.abs(deltaY);
      const rate = delta / Math.max(gap, MIN_GAP_MS);
      const before = recent.length ? Math.max(...recent) : 0;
      // Against the level BEFORE this event joins it (0378): a rising event raises it.
      const climb = before > 0 ? rate / before : Infinity;
      rising = rate > lastRate ? rising + 1 : 0;
      lastRate = rate;
      recent = [...recent, rate].slice(-TAIL_LEVEL_EVENTS);
      peak = Math.max(peak, delta);
      holding = landed && delta >= peak * HOLD_AT_PEAK ? holding + 1 : 0;
      note = `rate=${rate.toFixed(3)} tail=${before.toFixed(3)} climb=${climb.toFixed(2)} rising=${rising} peak=${peak.toFixed(0)} hold=${holding} landed=${landed ? `+${sinceLanding.toFixed(0)}ms` : "no"}`;
      rule = "";
      if (!landed) return false;
      if (sinceLanding >= ABSORB_CAP_MS) rule = "cap";
      else if (deltaY < 0) rule = "reversal";
      else if (delta <= NEW_HAND_MIN_PX) rule = "";
      else if (climb >= CLIMB_AT_ONCE || (rising >= 2 && climb >= CLIMB_ON_A_RAMP)) rule = "climb";
      else if (holding >= 2) rule = "steady";
      return rule !== "";
    },
    reset() {
      recent = [];
      peak = 0;
      lastRate = 0;
      rising = 0;
      holding = 0;
    },
    get rule() {
      return rule;
    },
    get note() {
      return note;
    },
  };
}

/** THE EVENT'S CLOCK, NOT THE HANDLER'S (BACKLOG-0380 N2). Two wheel events the device made
 *  100ms apart, delivered back to back after main-thread work and not coalesced, are handled
 *  ~0ms apart: on `performance.now()` the second sat on the 16ms floor and its rate read
 *  several times too high, enough to release the lock mid-tail as a "new hand". `e.timeStamp`
 *  is when the event was made, on the same clock as `performance.now()`. An engine that
 *  reports 0 or an epoch time (old WebKit) falls back to the handler's clock. */
export function eventTime(e: { timeStamp: number }, handled: number = performance.now()): number {
  return e.timeStamp > 0 && e.timeStamp <= handled ? e.timeStamp : handled;
}
