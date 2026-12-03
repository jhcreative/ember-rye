import { describe, expect, it } from "vitest";

import { EchoGuard } from "./code-echo";

// A stand-in for Monaco's buffer and the controlled round-trip, without a browser: the editor
// types into `buffer` and emits; the parent's props arrive LATE, in order, as React delivers them.
function typist(guard: { emitted(v: string): void; shouldApply(i: string, c: string): boolean }) {
  let buffer = "";
  const props: string[] = [];
  return {
    type(ch: string) {
      buffer += ch;
      guard.emitted(buffer);
      props.push(buffer);
    },
    /** One parent render arrives with the oldest pending prop. */
    deliver() {
      const incoming = props.shift();
      if (incoming !== undefined && guard.shouldApply(incoming, buffer)) buffer = incoming; // setValue
    },
    external(value: string) {
      if (guard.shouldApply(value, buffer)) buffer = value;
    },
    get buffer() {
      return buffer;
    },
  };
}

// The rule CodeEditor used before 0437: apply the prop whenever it differs from the buffer.
const oldRule = { emitted() {}, shouldApply: (incoming: string, current: string) => incoming !== current };

describe("EchoGuard (0412 → 0437 AC-6)", () => {
  it("typing ahead of a lagging round-trip never loses a character or moves the caret", () => {
    const t = typist(new EchoGuard());
    const text = "const x = 1;";
    // The parent renders on every OTHER keystroke, so its props fall further behind as she types.
    [...text].forEach((ch, i) => {
      t.type(ch);
      if (i % 2) t.deliver();
      expect(t.buffer).toBe(text.slice(0, i + 1));
    });
    for (let i = 0; i < text.length; i++) {
      t.deliver(); // the lagging props drain, each one stale until the last
      expect(t.buffer).toBe(text);
    }
    expect(t.buffer).toBe(text);
  });

  it("the old rule (prop !== buffer → setValue) loses typing on the same run (what 0412 saw)", () => {
    const t = typist(oldRule);
    t.type("a");
    t.type("b");
    t.type("c");
    t.deliver(); // the stale "a" arrives while the buffer holds "abc"
    expect(t.buffer).toBe("a");
  });

  it("the same stale run under the guard keeps the buffer", () => {
    const t = typist(new EchoGuard());
    t.type("a");
    t.type("b");
    t.type("c");
    t.deliver();
    t.deliver();
    expect(t.buffer).toBe("abc");
    t.deliver();
    expect(t.buffer).toBe("abc");
  });

  it("a real external change (a reset, a draft restore) still applies", () => {
    const t = typist(new EchoGuard());
    t.type("x");
    t.deliver();
    t.external("restored draft");
    expect(t.buffer).toBe("restored draft");
  });

  it("a reset to a value typed on the way, once the parent has caught up, applies", () => {
    const guard = new EchoGuard();
    const t = typist(guard);
    t.type("a");
    t.type("b");
    t.deliver();
    t.deliver(); // caught up: "ab" === buffer clears the memory
    t.external("a");
    expect(t.buffer).toBe("a");
  });
});
