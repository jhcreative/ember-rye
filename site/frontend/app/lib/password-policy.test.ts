import { describe, expect, it } from "vitest";

import {
  MAX_PASSWORD_BYTES,
  PASSWORD_CLASSES,
  MAX_PASSWORD_CHARS,
  MIN_PASSWORD_LENGTH,
  PASSWORD_REJECTION_MESSAGES,
  evaluatePasswordRules,
  passwordByteLength,
  passwordRejectionMessage,
} from "./password-policy";

// The reset route's action used to answer every non-2xx with "This password reset
// link is invalid or has expired." That is right for the token failures and wrong
// for the password ones — it tells someone whose link is perfectly good to go get
// another one. The distinction lives in this pure function precisely so it can be
// tested here; inside the route component it would be reachable only through a
// browser (this package's vitest is node-only, no DOM).

describe("passwordRejectionMessage", () => {
  it("names the reason for a breached password", () => {
    const message = passwordRejectionMessage({
      error: { code: "PASSWORD_BREACHED", message: "…" },
    });
    expect(message).toBe(PASSWORD_REJECTION_MESSAGES.PASSWORD_BREACHED);
    expect(message).toContain("data breach");
  });

  it("names the real limit for an over-long password", () => {
    const message = passwordRejectionMessage({
      error: { code: "PASSWORD_TOO_LONG" },
    });
    // Bytes, not characters — the distinction that matters to anyone whose
    // passphrase is not pure ASCII.
    expect(message).toContain("72 bytes");
  });

  it("returns null for a token failure, so the uniform message stands", () => {
    // T-I5-family: unknown, expired and consumed tokens must stay
    // indistinguishable from one another. Nothing here may make them specific.
    expect(
      passwordRejectionMessage({ error: { code: "RESET_TOKEN_INVALID" } }),
    ).toBeNull();
    expect(
      passwordRejectionMessage({ error: { code: "RATE_LIMITED" } }),
    ).toBeNull();
  });

  it("returns null rather than throwing on a body it cannot read", () => {
    // The action calls this on `res.json().catch(() => null)`, so a proxy error
    // page or a truncated response arrives here as junk. Falling back to the
    // uniform message is correct; throwing would replace a wrong message with a
    // blank screen.
    for (const junk of [
      null,
      undefined,
      "",
      42,
      [],
      {},
      { error: null },
      { error: "nope" },
    ]) {
      expect(passwordRejectionMessage(junk)).toBeNull();
    }
  });
});

describe("MIN_PASSWORD_LENGTH", () => {
  it("is the NIST SP 800-63B floor", () => {
    // Agreement with the BACKEND constant is enforced by
    // scaffold/tests/password-policy.test.js, which can read both languages.
    // This only pins the value against an accidental edit here.
    expect(MIN_PASSWORD_LENGTH).toBe(8);
  });
});

// The rules a person is SHOWN while choosing a password, and the byte arithmetic behind
// them. Same reason as above for living in a pure function: node-only vitest cannot reach
// anything left inside the route component.

const rule = (value: string, id: string) =>
  evaluatePasswordRules(value).find((r) => r.id === id)!;

describe("passwordByteLength", () => {
  it("counts ASCII as one byte each", () => {
    expect(passwordByteLength("abcdefgh")).toBe(8);
  });

  // The reason a byte rule exists at all: three counts of the same string disagree, and
  // bcrypt uses the one nobody looks at.
  it("counts an accented character as two bytes and an emoji as four", () => {
    expect(passwordByteLength("é")).toBe(2);
    expect(passwordByteLength("🔒")).toBe(4);
    expect("🔒".length).toBe(2);
  });

  it("is zero for an empty password", () => {
    expect(passwordByteLength("")).toBe(0);
  });
});

describe("evaluatePasswordRules", () => {
  it("leaves every rule unmet for an empty value rather than met by vacuity", () => {
    const states = evaluatePasswordRules("").map((r) => r.state);
    // Everything the client can decide is unmet; the one it cannot stays pending.
    expect(states.filter((s) => s === "unmet")).toHaveLength(states.length - 1);
    expect(states.at(-1)).toBe("pending");
  });

  it("meets the length rule exactly at the floor, not one short", () => {
    expect(rule("a".repeat(MIN_PASSWORD_LENGTH - 1), "length").state).toBe("unmet");
    expect(rule("a".repeat(MIN_PASSWORD_LENGTH), "length").state).toBe("met");
  });

  it("meets the size rule at exactly the byte ceiling and fails one byte over", () => {
    expect(rule("a".repeat(MAX_PASSWORD_BYTES), "size").state).toBe("met");
    expect(rule("a".repeat(MAX_PASSWORD_BYTES + 1), "size").state).toBe("unmet");
  });

  // The case a character count waves through: short to the eye, over the limit in bytes.
  it("fails the size rule on a short password made of long characters", () => {
    const emoji = "🔒".repeat(19); // 19 to read, 38 in .length, 76 bytes
    expect(emoji.length).toBeLessThan(MAX_PASSWORD_BYTES);
    expect(passwordByteLength(emoji)).toBeGreaterThan(MAX_PASSWORD_BYTES);
    expect(rule(emoji, "size").state).toBe("unmet");
  });

  it("fails the size rule on the schema character cap too", () => {
    expect(rule("a".repeat(MAX_PASSWORD_CHARS + 1), "size").state).toBe("unmet");
  });

  it("keeps the breach rule PENDING for every input, including an obviously breached one", () => {
    // The client does not hold the corpus and must not imply that it does — a tick here
    // would be a green mark for a check that has not run (PQ-5), contradicted moments
    // later by the 422. "password" is in every breach list ever published; the honest
    // answer on this side is still "ask the server".
    expect(rule("password", "breach").state).toBe("pending");
    expect(rule("a-long-and-unlikely-passphrase", "breach").state).toBe("pending");
    expect(rule("", "breach").state).toBe("pending");
  });

  it("states each rule identically whether or not it is met", () => {
    // A rule that rewords itself when satisfied is two strings to keep true, and it makes
    // the row change width as it is typed into.
    expect(rule("a", "length").label).toBe(rule("a".repeat(20), "length").label);
    expect(rule("a", "size").label).toBe(rule("a".repeat(200), "size").label);
  });

  it("returns the same rules, in the same order, for every input", () => {
    // The list's HEIGHT is a PQ-12 promise: only the marks may change, never the rows.
    const expected = ["length", "size", "upper", "lower", "digit", "symbol", "breach"];
    const ids = (v: string) => evaluatePasswordRules(v).map((r) => r.id);
    expect(ids("")).toEqual(expected);
    expect(ids("short")).toEqual(expected);
    expect(ids("A-perfectly-fine-1!")).toEqual(expected);
    expect(ids("a".repeat(500))).toEqual(expected);
  });

  it("marks each character class met only when that class is present", () => {
    // One class missing at a time — the case a single "is it complex enough" boolean
    // could never tell the user about.
    const stateOf = (value: string, id: string) => rule(value, id).state;
    expect(stateOf("lower-case-only-1!", "upper")).toBe("unmet");
    expect(stateOf("UPPER-CASE-ONLY-1!", "lower")).toBe("unmet");
    expect(stateOf("No-Digits-Here!", "digit")).toBe("unmet");
    expect(stateOf("NoSymbolsHere1", "symbol")).toBe("unmet");

    for (const id of ["upper", "lower", "digit", "symbol"]) {
      expect(stateOf("A-perfectly-fine-1!", id)).toBe("met");
    }
  });

  it("counts a space as neither a symbol nor a disqualification", () => {
    // A passphrase with spaces is a good password, and whitespace is deliberately outside
    // all four classes — it neither satisfies `symbol` nor breaks anything.
    expect(rule("Two words and a 1", "symbol").state).toBe("unmet");
    expect(rule("Two words and a 1!", "symbol").state).toBe("met");
  });

  it("mirrors the backend's four classes, by name and order", () => {
    // Cross-language agreement is enforced by scaffold/tests/password-policy.test.js;
    // this pins the shape on this side so a rename here fails close to home.
    expect(PASSWORD_CLASSES.map((c) => c.id)).toEqual(["upper", "lower", "digit", "symbol"]);
  });
});
