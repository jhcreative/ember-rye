import { describe, expect, it } from "vitest";

import { compose, email, gaMeasurementId, maxLength, minLength, required } from "./validators";

// Pure client-mirror validators — node environment, zero deps. The useForm HOOK
// (state, touched, submit-gating, fieldArray) needs a React renderer + jsdom;
// that environment is Jen's test-strategy call (RTS-4) and is tracked separately.
describe("required", () => {
  it("flags empty, whitespace, and null", () => {
    const v = required<unknown>();
    expect(v("", {})).toBe("Required");
    expect(v("   ", {})).toBe("Required");
    expect(v(null as unknown as string, {})).toBe("Required");
  });
  it("passes a non-empty value", () => {
    expect(required<unknown>()("a", {})).toBeUndefined();
  });
  it("uses a custom message", () => {
    expect(required<unknown>("Email needed")("", {})).toBe("Email needed");
  });
});

describe("email", () => {
  it("passes a well-shaped address", () => {
    expect(email<unknown>()("a@b.co", {})).toBeUndefined();
  });
  it("flags a malformed address", () => {
    expect(email<unknown>()("nope", {})).toBe("Enter a valid email");
  });
  it("is silent on empty (let `required` own presence)", () => {
    expect(email<unknown>()("", {})).toBeUndefined();
  });
});

describe("gaMeasurementId", () => {
  it("passes a well-shaped measurement ID", () => {
    expect(gaMeasurementId<unknown>()("G-ABC1234DEF", {})).toBeUndefined();
  });
  it("flags a malformed value (missing G-, wrong length, lowercase)", () => {
    const v = gaMeasurementId<unknown>();
    expect(v("ABC1234DEF", {})).toBe("Enter a valid GA4 measurement ID, e.g. G-ABC1234DEF");
    expect(v("G-ABC123", {})).toBe("Enter a valid GA4 measurement ID, e.g. G-ABC1234DEF");
    expect(v("G-abc1234def", {})).toBe("Enter a valid GA4 measurement ID, e.g. G-ABC1234DEF");
  });
  it("is silent on empty (clearing the field is valid — saves as null)", () => {
    expect(gaMeasurementId<unknown>()("", {})).toBeUndefined();
    expect(gaMeasurementId<unknown>()("   ", {})).toBeUndefined();
  });
});

describe("maxLength", () => {
  it("passes at and under the limit, flags over", () => {
    expect(maxLength<unknown>(3)("abc", {})).toBeUndefined();
    expect(maxLength<unknown>(3)("abcd", {})).toBe("Must be 3 characters or fewer");
  });
});

describe("minLength", () => {
  it("passes at and over the floor, flags under", () => {
    expect(minLength<unknown>(8)("12345678", {})).toBeUndefined();
    expect(minLength<unknown>(8)("1234567", {})).toBe("Must be at least 8 characters");
  });
  it("is silent on empty (let `required` own presence)", () => {
    expect(minLength<unknown>(8)("", {})).toBeUndefined();
  });
});

describe("compose", () => {
  it("returns the first error in order", () => {
    const v = compose(required<unknown>("need it"), email<unknown>("bad shape"));
    expect(v("", {})).toBe("need it"); // required fires first
    expect(v("nope", {})).toBe("bad shape"); // present but malformed
    expect(v("a@b.co", {})).toBeUndefined(); // both pass
  });
});
