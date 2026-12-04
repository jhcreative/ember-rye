import { describe, expect, it } from "vitest";

import {
  DESKTOP_RUNGS,
  HERO_PHOTO_REVEAL_INLINE,
  PHONE_RUNGS,
  heroPhotoView,
  revealHeroPhoto,
} from "./hero-photo";

// BACKLOG-0594 — the photo hero's rungs and reveal. What a visitor's screen is sent, decided by
// one media list per rung, and the reveal that waits for the decoded photo.

const ID = "4208afc1-3722-44fc-a742-75be7ca52c80";
const PREVIEW = {
  desktop: { uri: "data:image/webp;base64,UklGRg==", tone: "#2a2b2c" },
  phone: { uri: "data:image/webp;base64,UklGRh==", tone: "#3a3b3c" },
};

// A small evaluator for exactly the media grammar the rungs use: comma = or, "and" = and,
// `(a < width <= b)`, `(width <= b)`, `(width > a)`, `(resolution < r)`, `(resolution >= r)`.
function matches(media: string, width: number, dpr: number): boolean {
  return media.split(",").some((clause) =>
    clause
      .trim()
      .split(/\s+and\s+/)
      .every((cond) => {
        const c = cond.replace(/[()]/g, "").replace(/px|dppx/g, "").trim();
        let m = /^([\d.]+) < width <= ([\d.]+)$/.exec(c);
        if (m) return width > Number(m[1]) && width <= Number(m[2]);
        m = /^width <= ([\d.]+)$/.exec(c);
        if (m) return width <= Number(m[1]);
        m = /^width > ([\d.]+)$/.exec(c);
        if (m) return width > Number(m[1]);
        m = /^resolution < ([\d.]+)$/.exec(c);
        if (m) return dpr < Number(m[1]);
        m = /^resolution >= ([\d.]+)$/.exec(c);
        if (m) return dpr >= Number(m[1]);
        throw new Error(`unparsed media condition: ${cond}`);
      }),
  );
}

const ALL = [...DESKTOP_RUNGS.map(([w, m]) => ["d", w, m] as const), ...PHONE_RUNGS.map(([w, m]) => ["p", w, m] as const)];
const chosen = (width: number, dpr: number) =>
  ALL.filter(([, , m]) => matches(m, width, dpr)).map(([kind, w]) => [kind, w]);

describe("exactly one rung for every screen (one preload, one fetch)", () => {
  it("never two, never none, from a 280px phone to a 3840px display at every common density", () => {
    for (const dpr of [1, 1.25, 1.5, 2, 2.625, 3]) {
      for (let width = 280; width <= 3840; width++) {
        expect(chosen(width, dpr).length, `${width}px at ${dpr}x`).toBe(1);
      }
    }
  });

  it("gives a 2560px retina display the 2560 rung and a 1280px laptop no more than 1920 (done-when 5)", () => {
    expect(chosen(2560, 2)[0]).toEqual(["d", 2560]);
    expect(chosen(2560, 1)[0]).toEqual(["d", 2560]);
    expect(chosen(1280, 1)[0]).toEqual(["d", 1280]);
    expect(chosen(1280, 2)[0]).toEqual(["d", 1920]);
    expect(chosen(1440, 2)[0]).toEqual(["d", 2560]);
  });

  it("keeps the common phone on the 900 crop it was served before, and a small 1x phone on 640", () => {
    expect(chosen(393, 3)[0]).toEqual(["p", 900]); // iPhone 15
    expect(chosen(412, 2.625)[0]).toEqual(["p", 900]); // Pixel 7
    expect(chosen(320, 2)[0]).toEqual(["p", 640]);
    expect(chosen(360, 1)[0]).toEqual(["p", 640]);
    expect(chosen(600, 3)[0]).toEqual(["p", 1280]);
  });

  it("names the same widths as the server's ladder (core/hero_ladder.py)", () => {
    expect(DESKTOP_RUNGS.map(([w]) => w)).toEqual([1280, 1920, 2560]);
    expect(PHONE_RUNGS.map(([w]) => w)).toEqual([640, 900, 1280]);
  });
});

describe("heroPhotoView", () => {
  it("writes each rung's URL once as a preload and once as the rule under the same media", () => {
    const view = heroPhotoView(ID, 0.3, 0.4, PREVIEW)!;
    expect(view.preloads).toHaveLength(6);
    for (const { href, media } of view.preloads) {
      expect(view.css).toContain(`@media ${media}{.tlr-hero[data-hero-photo] .tlr-hero__image::before{background-image:url("${href}")}}`);
    }
    expect(view.preloads.map((p) => p.href)).toContain(`/api/media/${ID}?w=900&ar=4x5&use=hero&fx=0.3&fy=0.4`);
    expect(view.preloads.map((p) => p.href)).toContain(`/api/media/${ID}?w=2560&use=hero`);
    expect(view.vars["--hero-preview"]).toBe(`url("${PREVIEW.desktop.uri}")`);
    expect(view.vars["--hero-tone-mobile"]).toBe("#3a3b3c");
  });

  it("is null without a preview, and for anything that could break out of a CSS url()", () => {
    expect(heroPhotoView(ID, null, null, null)).toBeNull();
    expect(heroPhotoView(null, null, null, PREVIEW)).toBeNull();
    expect(heroPhotoView('1");background:url(x', null, null, PREVIEW)).toBeNull();
    const evil = { ...PREVIEW, phone: { uri: 'data:image/webp;base64,AA");x:url(', tone: "#000000" } };
    expect(heroPhotoView(ID, null, null, evil)).toBeNull();
    expect(heroPhotoView(ID, null, null, { ...PREVIEW, desktop: { ...PREVIEW.desktop, tone: "red;x" } })).toBeNull();
  });
});

// The reveal, twice: the TS function (the enhancer) and the hand-written inline copy, against the
// same fake document, so the two cannot drift.
function fakeDoc(opts: { url: string | null; decodes: "ok" | "fail"; frames: number }) {
  const attrs: Record<string, string> = { "data-hero-photo": "" };
  const hero = {
    getAttribute: (k: string) => attrs[k] ?? null,
    setAttribute: (k: string, v: string) => void (attrs[k] = v),
    querySelector: () => layer,
  };
  const layer = {};
  const frames: Array<() => void> = [];
  let decodeDone: (() => void) | null = null;
  class FakeImage {
    src = "";
    complete = false;
    decode() {
      return new Promise<void>((resolve, reject) => {
        decodeDone = () => (opts.decodes === "ok" ? resolve() : reject(new Error("decode")));
      });
    }
  }
  const view = {
    Image: FakeImage,
    requestAnimationFrame: (f: () => void) => frames.push(f),
    getComputedStyle: () => ({ backgroundImage: opts.url ? `url("${opts.url}")` : "none" }),
  };
  const doc = {
    defaultView: view,
    querySelector: (sel: string) => (sel.includes('data-hero-photo=""') && attrs["data-hero-photo"] === "" ? hero : null),
  } as unknown as Document;
  return {
    doc,
    attrs,
    runFrames: () => {
      for (let i = 0; i < opts.frames; i++) frames.splice(0).forEach((f) => f());
    },
    finishDecode: async () => {
      decodeDone?.();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

const RUNNERS: Array<[string, (d: Document) => void]> = [
  ["revealHeroPhoto", revealHeroPhoto],
  ["HERO_PHOTO_REVEAL_INLINE", (d) => new Function("document", HERO_PHOTO_REVEAL_INLINE)(d)],
];

describe.each(RUNNERS)("the reveal (%s)", (_name, run) => {
  it("holds the photo until it is decoded, then fades it in once", async () => {
    const f = fakeDoc({ url: "/api/media/x?w=1920&use=hero", decodes: "ok", frames: 2 });
    run(f.doc);
    expect(f.attrs["data-hero-photo"]).toBe("wait");
    f.runFrames();
    await f.finishDecode();
    expect(f.attrs["data-hero-photo"]).toBe("in");
  });

  it("shows a photo decoded before the first frame at once: nothing arrived", async () => {
    const f = fakeDoc({ url: "/api/media/x?w=1920&use=hero", decodes: "ok", frames: 0 });
    run(f.doc);
    await f.finishDecode();
    expect(f.attrs["data-hero-photo"]).toBe("now");
  });

  it("never hides a photo for good: a failed decode or no URL still reveals", async () => {
    const failed = fakeDoc({ url: "/api/media/x?w=1920&use=hero", decodes: "fail", frames: 2 });
    run(failed.doc);
    failed.runFrames();
    await failed.finishDecode();
    expect(failed.attrs["data-hero-photo"]).toBe("in");
    const none = fakeDoc({ url: null, decodes: "ok", frames: 0 });
    run(none.doc);
    expect(none.attrs["data-hero-photo"]).toBe("now");
  });

  it("does nothing on a page whose hero has no photo layer to wait for", () => {
    const doc = { defaultView: {}, querySelector: () => null } as unknown as Document;
    expect(() => run(doc)).not.toThrow();
  });
});
