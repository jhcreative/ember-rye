import { describe, expect, it } from "vitest";

import { creditDraft, MEDIA_CREDIT_MAX } from "./media-credit";

const NONE = { caption: null, credit: null, credit_url: null };
const blank = { caption: "", credit: "", credit_url: "" };

describe("creditDraft (BACKLOG-0342)", () => {
  it("sends nothing when nothing changed", () => {
    expect(creditDraft(blank, NONE)).toEqual({ send: false, reason: "unchanged" });
    expect(
      creditDraft({ ...blank, credit: "  Jane  " }, { ...NONE, credit: "Jane" }),
    ).toEqual({ send: false, reason: "unchanged" });
  });

  it("sends only the changed fields, trimmed; blank clears to null", () => {
    expect(creditDraft({ ...blank, credit: " Photo: Jane " }, NONE)).toEqual({
      send: true,
      body: { credit: "Photo: Jane" },
    });
    expect(creditDraft(blank, { ...NONE, caption: "old" })).toEqual({
      send: true,
      body: { caption: null },
    });
  });

  it("refuses an unsafe link here, before Save, with the server's words", () => {
    const plan = creditDraft({ ...blank, credit_url: "javascript:alert(1)" }, NONE);
    expect(plan.send).toBe(false);
    expect(plan.send === false && plan.reason).toBe("bad-link");
    expect(
      creditDraft({ ...blank, credit: "Jane", credit_url: "https://a.example/" }, NONE).send,
    ).toBe(true);
  });

  it("refuses a link with no credit to hang it on", () => {
    expect(creditDraft({ ...blank, credit_url: "https://a.example/" }, NONE)).toMatchObject({
      send: false,
      reason: "link-without-credit",
      field: "credit",
    });
  });

  it("refuses an over-long field and names it", () => {
    const plan = creditDraft({ ...blank, credit: "x".repeat(MEDIA_CREDIT_MAX.credit + 1) }, NONE);
    expect(plan).toMatchObject({ send: false, reason: "too-long", field: "credit" });
  });
});
