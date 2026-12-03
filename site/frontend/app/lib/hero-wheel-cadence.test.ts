import { describe, expect, it } from "vitest";

import { ABSORB_CAP_MS, createWheelJudge, eventTime } from "./hero-wheel-cadence";

// The desktop hero's wheel judge, in node (BACKLOG-0233 moved it out of hero-settle.ts). The
// browser specs (hero-touch) prove the lock end to end; these pin the rule's arithmetic, so a
// change to it is read here before it is felt on a trackpad.
//
// THE RULE (2026-10-07): a tail only ever falls. The reader is a wheel event that turns round,
// climbs over the tail's envelope (2× at once, or 1.25× on the second rise in a row), or holds
// the stream's peak twice; and everything is the reader once the absorb cap has passed.

type Judge = ReturnType<typeof createWheelJudge>;

/** Feed [deltaY, gap] pairs, `since` ms after the landing (null = still gliding), advancing
 *  `since` by each gap; return the rule each event decided. */
function run(judge: Judge, events: [number, number][], since: number | null) {
  let t = since;
  return events.map(([deltaY, gap]) => {
    if (t !== null) t += gap;
    return judge.isNewHand(deltaY, gap, t) ? judge.rule : "";
  });
}

/** A flick that triggered the arrival: dense, decaying, all before the landing. */
function flick(judge: Judge) {
  run(judge, [[60, 16], [52, 16], [44, 16], [36, 16], [30, 16], [24, 16]], null);
}

describe("createWheelJudge", () => {
  it("nothing is judged while the glide is in flight: the arrival owns it", () => {
    const judge = createWheelJudge();
    expect(run(judge, [[10, 16], [80, 16], [-40, 16], [80, 16]], null)).toEqual(["", "", "", ""]);
  });

  it("the tail of the landing flick, decaying, is absorbed", () => {
    const judge = createWheelJudge();
    flick(judge);
    const tail: [number, number][] = [[20, 16], [16, 16], [13, 16], [10, 16], [8, 16], [6, 16]];
    expect(run(judge, tail, 0)).toEqual(["", "", "", "", "", ""]);
  });

  it("a slowly decaying tail (each event 97% of the last) stays the tail", () => {
    const judge = createWheelJudge();
    flick(judge);
    const tail: [number, number][] = Array.from({ length: 12 }, (_, i) => [Math.round(24 * 0.97 ** (i + 1)), 16]);
    expect(run(judge, tail, 0).every((r) => r === "")).toBe(true);
  });

  it("a late, sparse, jittering tail (12, 8, 16 … at 130–200ms, F8) stays the tail", () => {
    const judge = createWheelJudge();
    flick(judge);
    expect(run(judge, [[12, 130], [8, 160], [16, 100]], 0)).toEqual(["", "", ""]);
  });

  it("Chrome's coalescing jitter (3, 2, 4, 2, 1 at a frame) never reads as a hand", () => {
    const judge = createWheelJudge();
    flick(judge);
    run(judge, [[8, 16], [6, 16], [5, 16]], 0);
    expect(run(judge, [[3, 16], [2, 16], [4, 16], [2, 16], [1, 16]], 60)).toEqual(["", "", "", "", ""]);
  });

  it("CLIMB, the ramp: a new trackpad gesture rising 1.3–1.6× an event after a short gap", () => {
    // The shape the rate rule (2× in one event) never passed: John's 2026-10-07 symptom.
    const judge = createWheelJudge();
    flick(judge);
    run(judge, [[12, 16], [9, 16], [7, 16]], 0);
    expect(run(judge, [[2, 80], [3, 16], [5, 16], [8, 16], [12, 16]], 48)).toContain("climb");
    expect(judge.rule).not.toBe("cap");
  });

  it("CLIMB, at once: a delta at twice the tail's decayed envelope", () => {
    const judge = createWheelJudge();
    flick(judge);
    run(judge, [[12, 16], [8, 16], [6, 16]], 0);
    expect(judge.isNewHand(60, 16, 64)).toBe(true);
    expect(judge.rule).toBe("climb");
  });

  it("a first wheel event after a landing with no wheel at all (the cue) is the reader", () => {
    const judge = createWheelJudge();
    expect(judge.isNewHand(6, 5000, 50)).toBe(true);
    expect(judge.rule).toBe("climb");
  });

  it("REVERSAL: a tail never turns round", () => {
    const judge = createWheelJudge();
    flick(judge);
    run(judge, [[12, 16]], 0);
    expect(judge.isNewHand(-3, 16, 32)).toBe(true);
    expect(judge.rule).toBe("reversal");
  });

  it("STEADY: a mouse rolling at its notch holds the stream's peak twice after the landing", () => {
    const judge = createWheelJudge();
    run(judge, [[50, 40], [50, 40], [50, 40]], null);
    expect(run(judge, [[50, 40], [50, 40]], 0)).toEqual(["", "steady"]);
  });

  it("the CAP: from ABSORB_CAP_MS after the landing everything is the reader, whatever the cadence", () => {
    const judge = createWheelJudge();
    flick(judge);
    expect(judge.isNewHand(3, 40, ABSORB_CAP_MS - 1)).toBe(false);
    expect(judge.isNewHand(3, 40, ABSORB_CAP_MS)).toBe(true);
    expect(judge.rule).toBe("cap");
  });

  it("a delta of 4px or less is never a hand by its shape (only the cap or a reversal)", () => {
    const judge = createWheelJudge();
    flick(judge);
    expect(run(judge, [[1, 200], [2, 16], [4, 16], [4, 16]], 0)).toEqual(["", "", "", ""]);
  });

  it("reset starts the stream over", () => {
    const judge = createWheelJudge();
    flick(judge);
    expect(judge.isNewHand(20, 200, 10)).toBe(false);
    judge.reset();
    expect(judge.isNewHand(20, 200, 10)).toBe(true);
  });

  it("the note carries the numbers the trace prints", () => {
    const judge = createWheelJudge();
    judge.isNewHand(32, 16, 12);
    expect(judge.note).toBe("rate=2.000 tail=0.000 climb=Infinity rising=1 peak=32 hold=1 landed=+12ms");
  });
});

describe("eventTime (0380 N2)", () => {
  it("uses the event's own timestamp when it is on the performance clock", () => {
    expect(eventTime({ timeStamp: 900 }, 1000)).toBe(900);
  });

  it("falls back to the handler's clock for 0 or an epoch time (old WebKit)", () => {
    expect(eventTime({ timeStamp: 0 }, 1000)).toBe(1000);
    expect(eventTime({ timeStamp: 1_759_000_000_000 }, 1000)).toBe(1000);
  });
});
