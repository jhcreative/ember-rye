import { describe, expect, it, vi } from "vitest";

import {
  EMPTY_POST_CHROME,
  featuredAlt,
  fetchPostChrome,
  normalizePostChrome,
  featuredCoverSize,
  reservableCoverSize,
  type ApiFetch,
} from "./blog-post-chrome";

// The wire body (backend snake_case, incl. the ALBUM-02 card cover fields).
const FULL_WIRE = {
  tags: [{ slug: "t1", name: "Tag One" }],
  newer: { slug: "n", title: "Newer" },
  older: { slug: "o", title: "Older" },
  related: [{ slug: "r", title: "Related" }],
  card_media_id: "11111111-1111-4111-8111-111111111111",
  card_focal_x: 0.25,
  card_focal_y: 0.75,
  card_width: 1613,
  card_height: 900,
  card_alt: "Hemp in flower",
  card_caption: "Cannabis sativa in flower",
  card_credit: "Photo: Jane Doe, CC BY 4.0",
  card_credit_url: "https://creativecommons.org/licenses/by/4.0/",
};
// The normalized (camelCase) result the template consumes.
const FULL_OUT = {
  tags: [{ slug: "t1", name: "Tag One" }],
  newer: { slug: "n", title: "Newer" },
  older: { slug: "o", title: "Older" },
  related: [{ slug: "r", title: "Related" }],
  cardMediaId: "11111111-1111-4111-8111-111111111111",
  cardFocalX: 0.25,
  cardFocalY: 0.75,
  cardWidth: 1613,
  cardHeight: 900,
  cardAlt: "Hemp in flower",
  cardCaption: "Cannabis sativa in flower",
  cardCredit: "Photo: Jane Doe, CC BY 4.0",
  cardCreditUrl: "https://creativecommons.org/licenses/by/4.0/",
};

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

describe("normalizePostChrome (shape guard — a 200 is not proof of shape)", () => {
  it("passes a well-formed payload through (snake→camel, incl. card cover)", () => {
    expect(normalizePostChrome(FULL_WIRE)).toEqual(FULL_OUT);
  });

  it("coerces a non-object to empty", () => {
    expect(normalizePostChrome(null)).toEqual(EMPTY_POST_CHROME);
    expect(normalizePostChrome("nope")).toEqual(EMPTY_POST_CHROME);
  });

  it("drops malformed tag/related members and a malformed neighbour", () => {
    const got = normalizePostChrome({
      tags: [{ slug: "ok", name: "OK" }, { slug: 5 }, null, "x"],
      newer: { slug: "n" }, // missing title → dropped to null
      older: { slug: "o", title: "Older" },
      related: [{ slug: "r", title: "R" }, { title: "no-slug" }],
    });
    expect(got.tags).toEqual([{ slug: "ok", name: "OK" }]);
    expect(got.newer).toBeNull();
    expect(got.older).toEqual({ slug: "o", title: "Older" });
    expect(got.related).toEqual([{ slug: "r", title: "R" }]);
  });

  it("treats missing arrays/cover as honest-empty (no cover → null)", () => {
    expect(normalizePostChrome({})).toEqual(EMPTY_POST_CHROME);
  });

  it("drops a non-string card_media_id and a non-finite focal to null (untrusted 200)", () => {
    const got = normalizePostChrome({
      tags: [],
      newer: null,
      older: null,
      related: [],
      card_media_id: 123, // not a string → null
      card_focal_x: "0.5", // not a number → null
      card_focal_y: Number.POSITIVE_INFINITY, // not finite → null
    });
    expect(got.cardMediaId).toBeNull();
    expect(got.cardFocalX).toBeNull();
    expect(got.cardFocalY).toBeNull();
  });

  it("keeps a valid card_media_id with a null focal (auto-centre cover)", () => {
    const got = normalizePostChrome({
      tags: [],
      newer: null,
      older: null,
      related: [],
      card_media_id: "22222222-2222-4222-8222-222222222222",
      card_focal_x: null,
      card_focal_y: null,
    });
    expect(got.cardMediaId).toBe("22222222-2222-4222-8222-222222222222");
    expect(got.cardFocalX).toBeNull();
    expect(got.cardFocalY).toBeNull();
  });
});

describe("fetchPostChrome (fail-soft SSR read)", () => {
  it("returns the normalized body on 200", async () => {
    const apiFetch = vi.fn(async () => jsonResponse(FULL_WIRE)) as unknown as ApiFetch;
    expect(await fetchPostChrome(apiFetch, "mid")).toEqual(FULL_OUT);
  });

  it("encodes the slug into the module namespace path", async () => {
    const apiFetch = vi.fn(async () => jsonResponse(EMPTY_POST_CHROME));
    await fetchPostChrome(apiFetch as unknown as ApiFetch, "a b/c");
    expect(apiFetch).toHaveBeenCalledWith("/api/modules/blog/posts/a%20b%2Fc/chrome");
  });

  it("a non-200 degrades to empty (never a thrown render)", async () => {
    const apiFetch = vi.fn(async () => jsonResponse({}, false, 404)) as unknown as ApiFetch;
    expect(await fetchPostChrome(apiFetch, "x")).toEqual(EMPTY_POST_CHROME);
  });

  it("a network throw degrades to empty", async () => {
    const apiFetch = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as ApiFetch;
    expect(await fetchPostChrome(apiFetch, "x")).toEqual(EMPTY_POST_CHROME);
  });

  it("a malformed 200 body degrades to empty (no throw inside pageBody)", async () => {
    const apiFetch = vi.fn(async () => jsonResponse("garbage")) as unknown as ApiFetch;
    expect(await fetchPostChrome(apiFetch, "x")).toEqual(EMPTY_POST_CHROME);
  });
});

// BACKLOG-0204 — the cover's intrinsic pair lands in `width`/`height` attributes and a `style`
// attribute, so the guard is strict: positive safe integers only, and both-or-neither.
describe("normalizePostChrome — the cover's intrinsic size (BACKLOG-0204)", () => {
  const base = { ...FULL_WIRE };

  it("keeps a valid pair", () => {
    const got = normalizePostChrome(base);
    expect([got.cardWidth, got.cardHeight]).toEqual([1613, 900]);
  });

  it("an absent pair (an older backend) is null, not zero", () => {
    const { card_width: _w, card_height: _h, ...older } = base;
    const got = normalizePostChrome(older);
    expect([got.cardWidth, got.cardHeight]).toEqual([null, null]);
  });

  it.each([
    ["zero", 0, 900],
    ["negative", -1, 900],
    ["fractional", 1613.5, 900],
    ["string", "1613", 900],
    ["NaN", Number.NaN, 900],
    ["unsafe", Number.MAX_SAFE_INTEGER + 2, 900],
  ])("a %s width drops BOTH sides (half a ratio is not a ratio)", (_label, w, h) => {
    const got = normalizePostChrome({ ...base, card_width: w, card_height: h });
    expect([got.cardWidth, got.cardHeight]).toEqual([null, null]);
  });

  it("one side missing drops both", () => {
    const got = normalizePostChrome({ ...base, card_height: null });
    expect([got.cardWidth, got.cardHeight]).toEqual([null, null]);
  });

  it("the empty chrome carries no size", () => {
    expect([EMPTY_POST_CHROME.cardWidth, EMPTY_POST_CHROME.cardHeight]).toEqual([null, null]);
  });
});

describe("reservableCoverSize — reserve only a box that IS the loaded box (BACKLOG-0204)", () => {
  it("a source at least as wide as the largest rendition → its pair", () => {
    expect(reservableCoverSize({ cardWidth: 1613, cardHeight: 900 }, 900)).toEqual({
      width: 1613,
      height: 900,
    });
    // Exactly the largest rendition's width still downscales on every candidate.
    expect(reservableCoverSize({ cardWidth: 900, cardHeight: 1200 }, 900)).toEqual({
      width: 900,
      height: 1200,
    });
  });

  it("a narrower source → null (its loaded width depends on the device's DPR pick)", () => {
    expect(reservableCoverSize({ cardWidth: 899, cardHeight: 600 }, 900)).toBeNull();
  });

  it("an unknown size → null", () => {
    expect(reservableCoverSize({ cardWidth: null, cardHeight: null }, 900)).toBeNull();
  });
});

describe("the featured cover's alt (BACKLOG-0219)", () => {
  it("is the picture's own alt, not the post title", () => {
    const chrome = normalizePostChrome(FULL_WIRE);
    expect(featuredAlt(chrome, "Hemp | Plant Medicine")).toBe("Hemp in flower");
  });

  it("falls back to the title when the picture has no alt", () => {
    expect(featuredAlt(EMPTY_POST_CHROME, "Hemp | Plant Medicine")).toBe("Hemp | Plant Medicine");
  });

  it("an absent, blank or non-string card_alt is null (an older backend, a malformed 200)", () => {
    const { card_alt: _drop, ...older } = FULL_WIRE;
    expect(normalizePostChrome(older).cardAlt).toBeNull();
    expect(normalizePostChrome({ ...FULL_WIRE, card_alt: "   " }).cardAlt).toBeNull();
    expect(normalizePostChrome({ ...FULL_WIRE, card_alt: 42 }).cardAlt).toBeNull();
  });

  it("trims the authored alt", () => {
    expect(normalizePostChrome({ ...FULL_WIRE, card_alt: "  Seeds  " }).cardAlt).toBe("Seeds");
  });
});

// BACKLOG-0342 — the cover's caption and credit ride the same untrusted-200 discipline.
describe("normalizePostChrome — the cover's caption and credit (BACKLOG-0342)", () => {
  it("absent, blank or non-string is null; text is trimmed", () => {
    const { card_caption: _c, card_credit: _cr, card_credit_url: _u, ...older } = FULL_WIRE;
    const o = normalizePostChrome(older);
    expect([o.cardCaption, o.cardCredit, o.cardCreditUrl]).toEqual([null, null, null]);
    expect(normalizePostChrome({ ...FULL_WIRE, card_credit: 7 }).cardCredit).toBeNull();
    expect(normalizePostChrome({ ...FULL_WIRE, card_caption: "  x  " }).cardCaption).toBe("x");
  });
});

describe("featuredCoverSize — an image-led cover reserves its box whatever its source width (BACKLOG-0518)", () => {
  it("image-led: a narrow source still sends its pair (the hrh-v116 engagement ring, 823×588)", () => {
    expect(featuredCoverSize({ cardWidth: 823, cardHeight: 588 }, true, 900)).toEqual({
      width: 823,
      height: 588,
    });
    expect(featuredCoverSize({ cardWidth: 491, cardHeight: 640 }, true, 900)).toEqual({
      width: 491,
      height: 640,
    });
  });
  it("image-led: an unknown or half-known size sends nothing, never a guessed box", () => {
    expect(featuredCoverSize({ cardWidth: null, cardHeight: null }, true, 900)).toBeNull();
    expect(featuredCoverSize({ cardWidth: 823, cardHeight: null }, true, 900)).toBeNull();
  });
  it("text-led and plain: 0204's rule, unchanged, on every width either side of 900", () => {
    for (const w of [1, 491, 823, 896, 899, 900, 901, 1600, 4000]) {
      const chrome = { cardWidth: w, cardHeight: 600 };
      expect(featuredCoverSize(chrome, false, 900), String(w)).toEqual(
        reservableCoverSize(chrome, 900),
      );
    }
    expect(featuredCoverSize({ cardWidth: 823, cardHeight: 588 }, false, 900)).toBeNull();
  });
});
