import { describe, expect, it } from "vitest";

import { signupPayload, valueToRestore } from "./signup-enhance";

// BACKLOG-0023. The full behaviour — type during the pre-hydration window, then submit
// without touching the field again — is a BROWSER check and lives in the instance e2e;
// this package's vitest is node-only with no DOM, so the element work is unreachable here.
// What is testable is the decision the restore turns on, and it is the part with the edge
// cases: restoring over a field the visitor is already holding text in would be a worse
// bug than the one being repaired.
describe("valueToRestore", () => {
  it("restores a remembered address into the empty field the swap left behind", () => {
    expect(valueToRestore("", "reader@example.com")).toBe("reader@example.com");
  });

  it("never overwrites a field that already holds something", () => {
    // The common case AFTER hydration: the enhancer re-applies while the visitor is
    // mid-word. Their text wins, always.
    expect(valueToRestore("reader@ex", "older@example.com")).toBeNull();
    expect(valueToRestore("reader@ex", "")).toBeNull();
  });

  it("does nothing when there is nothing remembered", () => {
    expect(valueToRestore("", undefined)).toBeNull();
    expect(valueToRestore("", "")).toBeNull();
  });

  // After a successful submit the field is cleared deliberately and the memory dropped.
  // If an empty remembered value still counted, the next swap would re-arm the button for
  // a duplicate send of the address that just went out.
  it("treats a cleared memory as nothing to restore", () => {
    expect(valueToRestore("", "")).toBeNull();
  });
});

// BACKLOG-0429. The body names the block the form came from, never a list; the server reads the
// destination off the stored block and 422s a body that names one.
describe("signupPayload", () => {
  const PAGE = "6f1c2a9e-3b7d-4c55-9a0e-2f8b1d4c7e10";

  it("sends the address and the block reference when the render stamped one", () => {
    expect(signupPayload("a@example.com", PAGE, "2", "Get the catalog")).toEqual({
      email: "a@example.com",
      page_id: PAGE,
      block: 2,
      form_title: "Get the catalog",
    });
  });

  it("sends an empty title when the form has none, so the server answers reload, not re-route", () => {
    expect(signupPayload("a@example.com", PAGE, "2")).toEqual({
      email: "a@example.com",
      page_id: PAGE,
      block: 2,
      form_title: "",
    });
  });

  it("sends the address alone when there is no reference (the site's list applies)", () => {
    expect(signupPayload("a@example.com", undefined, undefined)).toEqual({ email: "a@example.com" });
    expect(signupPayload("a@example.com", "", "0")).toEqual({ email: "a@example.com" });
  });

  it("never sends half a reference, which the route would refuse", () => {
    expect(signupPayload("a@example.com", PAGE, undefined)).toEqual({ email: "a@example.com" });
    expect(signupPayload("a@example.com", PAGE, "")).toEqual({ email: "a@example.com" });
    expect(signupPayload("a@example.com", PAGE, "-1")).toEqual({ email: "a@example.com" });
    expect(signupPayload("a@example.com", PAGE, "1.5")).toEqual({ email: "a@example.com" });
  });

  // BACKLOG-0431: the route 422s a body carrying `notify_owner`; the payload has no way to hold it.
  it("carries no list key and no notify flag, whatever it is given", () => {
    expect(Object.keys(signupPayload("a@example.com", PAGE, "0", "Join")).sort()).toEqual([
      "block",
      "email",
      "form_title",
      "page_id",
    ]);
  });
});
