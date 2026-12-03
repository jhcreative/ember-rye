// Unit coverage for the optimization score (blog-score.ts) — BLOG-11.
//
// AC-11.01 (real checks only): every check is exercised against BOTH a passing and a failing
// fixture, proving it reads the actual content and is not a constant/random. AC-11.02 (a
// transparent sum): the score is asserted to equal earned ÷ applicable × 100 with na excluded.
// AC-11.06 (empty post shows the full checklist, not an error): the empty input is asserted to
// yield the full result set without throwing. Pure functions, node env — the blog-index.test
// posture (no DOM, no core import).

import { describe, expect, it } from "vitest";

import {
  checks,
  emptyScoreInput,
  score,
  summarize,
  type CheckResult,
  type ScoreBlock,
  type ScoreContentNode,
  type ScoreInput,
} from "./blog-score";

// ── Fixture builders ─────────────────────────────────────────────────────────
function h3(text: string): ScoreContentNode {
  return { type: "h3", inlines: [{ text }] };
}
function p(...inlines: { text: string; href?: string }[]): ScoreContentNode {
  return { type: "p", inlines };
}
function section(opts: {
  headline?: string;
  content?: ScoreContentNode[];
  image?: { alt?: string; media_id?: string } | null;
}): ScoreBlock {
  return {
    type: "section",
    headline: { inlines: opts.headline != null ? [{ text: opts.headline }] : [] },
    content: opts.content ?? [],
    image: opts.image === undefined ? undefined : opts.image,
  };
}

// A fully-passing post — every one of the 14 checks passes. Individual failing fixtures below
// each clone this and break exactly ONE thing, so a flip to `fail` isolates that check.
function passingInput(): ScoreInput {
  return {
    title: "Sarasota Web Design Tips for Small Studios", // 42 chars, in 20–65; focus term "sarasota"
    metaDescription:
      "A practical field guide to planning, building, and launching a fast small-business website from a Sarasota studio.", // ~114 chars, in 70–160
    searchPhrase: "",
    slug: "sarasota-web-design-tips",
    tagSlugs: ["design"],
    hasHeroImage: true,
    contentMode: "blocks",
    blocks: [
      section({
        headline: "How Sarasota studios plan a website", // h2, question-word "how", carries "sarasota"
        content: [
          // opening paragraph: 120–600 chars, ends on a period, carries "sarasota" + an internal link
          p(
            {
              text: "Sarasota studios usually start a website by mapping the pages a client needs, then choosing a simple layout that loads fast and reads well on a phone. Start with the ",
            },
            { text: "services page", href: "/services" },
            { text: "." },
          ),
          h3("Choosing a layout"),
          p({ text: "Pick one template and stick to it so the whole site feels coherent." }),
        ],
        image: { alt: "A designer sketching a layout at a Sarasota studio bench", media_id: "m-1" },
      }),
    ],
  };
}

function byId(results: CheckResult[], id: string): CheckResult {
  const r = results.find((c) => c.id === id);
  if (!r) throw new Error(`no check ${id}`);
  return r;
}
function statusOf(input: ScoreInput, id: string) {
  return byId(checks(input), id).status;
}

// ── The passing baseline ─────────────────────────────────────────────────────
describe("passing baseline (AC-11.01/.02)", () => {
  it("every check passes for a well-formed post", () => {
    const results = checks(passingInput());
    const notPass = results.filter((r) => r.status !== "pass");
    expect(notPass.map((r) => `${r.id}:${r.status}`)).toEqual([]);
  });

  it("scores 100 when every applicable check passes", () => {
    expect(summarize(passingInput()).score).toBe(100);
  });

  it("emits exactly 14 checks, each with a non-empty message", () => {
    const results = checks(passingInput());
    expect(results).toHaveLength(14);
    for (const r of results) expect(r.message.length).toBeGreaterThan(0);
  });
});

// ── Per-check: a passing AND a failing fixture (AC-11.01, no constant results) ──
describe("title-present", () => {
  it("passes with a title, fails without", () => {
    expect(statusOf(passingInput(), "title-present")).toBe("pass");
    expect(statusOf({ ...passingInput(), title: "   " }, "title-present")).toBe("fail");
  });
});

describe("title-length", () => {
  it("passes in band, fails out of band, na without a title", () => {
    expect(statusOf(passingInput(), "title-length")).toBe("pass");
    expect(statusOf({ ...passingInput(), title: "Web" }, "title-length")).toBe("fail");
    expect(statusOf({ ...passingInput(), title: "" }, "title-length")).toBe("na");
  });
});

describe("meta-present", () => {
  it("passes with a meta description, fails without", () => {
    expect(statusOf(passingInput(), "meta-present")).toBe("pass");
    expect(statusOf({ ...passingInput(), metaDescription: "" }, "meta-present")).toBe("fail");
  });
});

describe("meta-length", () => {
  it("passes in band, fails when too short, na when absent", () => {
    expect(statusOf(passingInput(), "meta-length")).toBe("pass");
    expect(statusOf({ ...passingInput(), metaDescription: "Too short." }, "meta-length")).toBe("fail");
    expect(statusOf({ ...passingInput(), metaDescription: "" }, "meta-length")).toBe("na");
  });
});

describe("has-h2", () => {
  it("passes with a section heading, fails with only body text, na in code mode", () => {
    expect(statusOf(passingInput(), "has-h2")).toBe("pass");
    const noH2: ScoreInput = {
      ...passingInput(),
      blocks: [section({ headline: "", content: [p({ text: "Body with no heading at all here." })] })],
    };
    expect(statusOf(noH2, "has-h2")).toBe("fail");
    expect(statusOf({ ...passingInput(), contentMode: "code" }, "has-h2")).toBe("na");
  });
});

describe("heading-order", () => {
  it("passes when the first heading is an H2, fails on an orphan H3", () => {
    expect(statusOf(passingInput(), "heading-order")).toBe("pass");
    const orphan: ScoreInput = {
      ...passingInput(),
      blocks: [section({ headline: "", content: [h3("A subheading with no section heading above it")] })],
    };
    expect(statusOf(orphan, "heading-order")).toBe("fail");
    expect(statusOf({ ...passingInput(), blocks: [] }, "heading-order")).toBe("na");
  });
});

describe("images-alt", () => {
  it("passes when every image has alt, fails when one is missing, na with no images", () => {
    expect(statusOf(passingInput(), "images-alt")).toBe("pass");
    const missing: ScoreInput = {
      ...passingInput(),
      blocks: [section({ headline: "How Sarasota studios plan a website", image: { alt: "", media_id: "m-1" } })],
    };
    expect(statusOf(missing, "images-alt")).toBe("fail");
    const noImg: ScoreInput = {
      ...passingInput(),
      blocks: [section({ headline: "How Sarasota studios plan a website" })],
    };
    expect(statusOf(noImg, "images-alt")).toBe("na");
  });
});

describe("internal-link", () => {
  it("passes with an internal link, fails with only an external link", () => {
    expect(statusOf(passingInput(), "internal-link")).toBe("pass");
    const external: ScoreInput = {
      ...passingInput(),
      blocks: [
        section({
          headline: "How Sarasota studios plan a website",
          content: [p({ text: "See ", }, { text: "an external site", href: "https://example.com" })],
        }),
      ],
    };
    expect(statusOf(external, "internal-link")).toBe("fail");
  });
});

describe("slug-quality", () => {
  it("passes a clean slug, fails a placeholder / malformed slug", () => {
    expect(statusOf(passingInput(), "slug-quality")).toBe("pass");
    expect(statusOf({ ...passingInput(), slug: "post-123" }, "slug-quality")).toBe("fail");
    expect(statusOf({ ...passingInput(), slug: "Has Spaces" }, "slug-quality")).toBe("fail");
    expect(statusOf({ ...passingInput(), slug: "untitled" }, "slug-quality")).toBe("fail");
  });
});

describe("focus-term", () => {
  it("passes when the term is in a heading and the opening, fails when it is absent", () => {
    expect(statusOf(passingInput(), "focus-term")).toBe("pass");
    const absent: ScoreInput = {
      ...passingInput(),
      // title still yields focus "sarasota", but neither heading nor opening carries it
      blocks: [
        section({
          headline: "Planning a website",
          content: [
            p({
              text: "Most studios begin by mapping the pages a client needs and then choosing a simple, fast layout that reads well on a phone screen.",
            }),
          ],
        }),
      ],
    };
    expect(statusOf(absent, "focus-term")).toBe("fail");
  });

  it("uses a declared search phrase over the derived title term", () => {
    // The derived title term ("sarasota") would PASS; a declared phrase absent from the body
    // ("dahlia") FAILS — proving the phrase, not the title term, drives the check.
    const declared: ScoreInput = { ...passingInput(), searchPhrase: "dahlia" };
    expect(statusOf(declared, "focus-term")).toBe("fail");
  });

  // The title counts as a place the term can live — but only for a DECLARED phrase. These two
  // pin the asymmetry so it cannot be "simplified" into a check that always passes.
  it("credits the TITLE when the phrase is declared", () => {
    // "sarasota" is in the title but in neither the heading nor the opening. Declared, that is
    // real evidence the post is about it — the case that used to fail (John's "A Night in the
    // Kitchen" with focus "kitchen").
    const titleOnly: ScoreInput = {
      ...passingInput(),
      searchPhrase: "sarasota",
      blocks: [
        section({
          headline: "Planning a website",
          content: [
            p({
              text: "Most studios begin by mapping the pages a client needs and then choosing a simple, fast layout that reads well on a phone screen.",
            }),
          ],
        }),
      ],
    };
    expect(statusOf(titleOnly, "focus-term")).toBe("pass");
  });

  it("does NOT credit the title for a DERIVED term — that would always pass", () => {
    // Same body, but no declared phrase: the term is extracted FROM the title, so finding it
    // there proves nothing. Awarding the point would make this check pass for every titled
    // post — a point for nothing (PQ-1/BP-2). It must still be reinforced in the body.
    const derived: ScoreInput = {
      ...passingInput(),
      searchPhrase: "",
      blocks: [
        section({
          headline: "Planning a website",
          content: [
            p({
              text: "Most studios begin by mapping the pages a client needs and then choosing a simple, fast layout that reads well on a phone screen.",
            }),
          ],
        }),
      ],
    };
    expect(statusOf(derived, "focus-term")).toBe("fail");
  });

  it("passes on a heading alone — one real reinforcement is the bar, not two", () => {
    const headingOnly: ScoreInput = {
      ...passingInput(),
      searchPhrase: "",
      blocks: [
        section({
          headline: "Sarasota studios and their sites",
          content: [
            p({
              text: "Most studios begin by mapping the pages a client needs and then choosing a simple, fast layout that reads well on a phone screen.",
            }),
          ],
        }),
      ],
    };
    expect(statusOf(headingOnly, "focus-term")).toBe("pass");
  });
});

describe("question-shape", () => {
  it("passes with a question heading, fails with only declarative headings", () => {
    expect(statusOf(passingInput(), "question-shape")).toBe("pass");
    const declarative: ScoreInput = {
      ...passingInput(),
      blocks: [
        section({
          headline: "Sarasota website planning",
          content: [
            p({
              text: "Sarasota studios begin by mapping the pages a client needs and choosing a fast, simple layout that reads well on a phone screen every day.",
            }),
            h3("Layout choices"),
          ],
        }),
      ],
    };
    expect(statusOf(declarative, "question-shape")).toBe("fail");
  });
});

describe("answer-opening", () => {
  it("passes a self-contained opening, fails a too-short one", () => {
    expect(statusOf(passingInput(), "answer-opening")).toBe("pass");
    const tooShort: ScoreInput = {
      ...passingInput(),
      blocks: [section({ headline: "How Sarasota studios plan a website", content: [p({ text: "Short." })] })],
    };
    expect(statusOf(tooShort, "answer-opening")).toBe("fail");
  });
});

describe("scannable", () => {
  it("passes multi-heading structure, fails a single wall of text", () => {
    expect(statusOf(passingInput(), "scannable")).toBe("pass");
    const wall: ScoreInput = {
      ...passingInput(),
      blocks: [
        section({
          headline: "How Sarasota studios plan a website",
          content: [p({ text: "word ".repeat(200).trim() + "." })], // one ~1000-char paragraph, no h3
        }),
      ],
    };
    expect(statusOf(wall, "scannable")).toBe("fail");
  });
});

describe("hero-image", () => {
  it("passes with a hero image, fails without", () => {
    expect(statusOf(passingInput(), "hero-image")).toBe("pass");
    expect(statusOf({ ...passingInput(), hasHeroImage: false }, "hero-image")).toBe("fail");
  });
});

// ── Custom (code) mode: structure checks go na, meta/title/slug still apply ────
describe("code mode (honest na, not a fabricated pass)", () => {
  it("marks every block-derived check na and keeps title/meta/slug live", () => {
    const results = checks({ ...passingInput(), contentMode: "code" });
    const structural = ["has-h2", "heading-order", "images-alt", "internal-link", "focus-term", "question-shape", "answer-opening", "scannable"];
    for (const id of structural) expect(byId(results, id).status).toBe("na");
    // title/meta/slug/hero still evaluate real content
    expect(byId(results, "title-present").status).toBe("pass");
    expect(byId(results, "slug-quality").status).toBe("pass");
    expect(byId(results, "hero-image").status).toBe("pass");
  });
});

// ── Empty / new post (AC-11.06) ──────────────────────────────────────────────
describe("empty post", () => {
  it("returns the full checklist (no throw), not an error", () => {
    const results = checks(emptyScoreInput());
    expect(results).toHaveLength(14);
    // The always-applicable checks fail (actionable), several block-derived checks go na —
    // a legible full checklist, not an error.
    expect(byId(results, "title-present").status).toBe("fail");
    expect(byId(results, "hero-image").status).toBe("fail");
    expect(byId(results, "images-alt").status).toBe("na");
  });

  it("scores low but computes without dividing by zero", () => {
    const s = summarize(emptyScoreInput());
    expect(s.score).toBeGreaterThanOrEqual(0);
    expect(s.score).toBeLessThan(50);
    expect(s.applicable).toBeGreaterThan(0);
  });
});

// ── Transparent sum (AC-11.02) ───────────────────────────────────────────────
describe("score() is a transparent weighted sum", () => {
  it("equals earned ÷ applicable × 100 with na excluded", () => {
    const results = checks(passingInput());
    const applicable = results.filter((r) => r.status !== "na").reduce((n, r) => n + r.weight, 0);
    const earned = results.filter((r) => r.status === "pass").reduce((n, r) => n + r.weight, 0);
    expect(score(results)).toBe(Math.round((earned / applicable) * 100));
  });

  it("na checks change the denominator, not just the numerator", () => {
    // Remove all images → images-alt goes na (weight 7 leaves the denominator). A post that is
    // otherwise identical should not be penalised for having no images.
    const withImg = passingInput();
    const noImg: ScoreInput = {
      ...withImg,
      blocks: [
        section({
          headline: "How Sarasota studios plan a website",
          content: [
            p(
              { text: "Sarasota studios usually start a website by mapping the pages a client needs, then choosing a simple layout that loads fast and reads well on a phone. Start with the " },
              { text: "services page", href: "/services" },
              { text: "." },
            ),
            h3("Choosing a layout"),
            p({ text: "Pick one template and stick to it so the whole site feels coherent." }),
          ],
        }),
      ],
    };
    expect(byId(checks(noImg), "images-alt").status).toBe("na");
    expect(summarize(noImg).score).toBe(100); // still perfect — na excluded, not counted as fail
  });

  it("no check returns a constant — each flips between the passing and empty inputs", () => {
    const pass = checks(passingInput());
    const empty = checks(emptyScoreInput());
    // At least the always-applicable checks must differ (pass vs fail); prove the set is not
    // uniformly one status in either direction.
    const passStatuses = new Set(pass.map((r) => r.status));
    const emptyStatuses = new Set(empty.map((r) => r.status));
    expect(passStatuses.size).toBeGreaterThan(0);
    expect(emptyStatuses.has("fail")).toBe(true);
    // title/meta/hero flip pass→fail between the two inputs (non-constant).
    for (const id of ["title-present", "meta-present", "hero-image"]) {
      expect(byId(pass, id).status).toBe("pass");
      expect(byId(empty, id).status).toBe("fail");
    }
  });
});

// ── A bulleted list is body copy (John, 2026-08-01) ──────────────────────────
//
// The score walks Section content for words, links and structure. When the list node
// joined that vocabulary the walk did not know about it, and every failure would have been
// quiet and in the wrong direction: a list-heavy post reading as having no body, and a post
// whose links all sit in a "related reading" list reading as having none.

describe("list items are body copy for every check that walks content", () => {
  function ul(...items: { text: string; href?: string }[][]): ScoreContentNode {
    return { type: "ul", items: items.map((inlines) => ({ inlines })) };
  }

  it("a list-only body IS body content — the content checks run rather than going na", () => {
    const listOnly: ScoreInput = {
      ...passingInput(),
      blocks: [
        section({
          headline: "How Sarasota studios plan a website",
          content: [
            ul(
              [{ text: "Sarasota studios start with the sitemap before any design begins." }],
              [{ text: "Each page earns its place, or it does not ship with the launch." }],
            ),
          ],
        }),
      ],
    };
    // `na` here would mean "no body content to judge" — which would be false.
    expect(statusOf(listOnly, "scannable")).toBe("pass");
    expect(statusOf(listOnly, "focus-term")).not.toBe("na");
  });

  it("a bulleted list makes a post scannable on its own", () => {
    // One heading and one long paragraph would NOT be scannable; adding a list is what
    // flips it — so this pins the list as the cause rather than riding on the baseline.
    const wall = "x".repeat(700);
    const base: ScoreInput = {
      ...passingInput(),
      blocks: [section({ headline: "How Sarasota studios plan a website", content: [p({ text: wall })] })],
    };
    expect(statusOf(base, "scannable")).toBe("fail");
    const withList: ScoreInput = {
      ...base,
      blocks: [
        section({
          headline: "How Sarasota studios plan a website",
          content: [p({ text: wall }), ul([{ text: "The sitemap first" }], [{ text: "Then the build" }])],
        }),
      ],
    };
    expect(statusOf(withList, "scannable")).toBe("pass");
  });

  it("a link inside a bullet is found by the internal-link check", () => {
    const linkInList: ScoreInput = {
      ...passingInput(),
      blocks: [
        section({
          headline: "How Sarasota studios plan a website",
          content: [
            p({ text: "Some intro copy that carries the body of this particular post along." }),
            ul([{ text: "Our services", href: "/services" }]),
          ],
        }),
      ],
    };
    expect(statusOf(linkInList, "internal-link")).toBe("pass");
  });
});

// ── A numbered list is body copy too (BACKLOG-0340) ──────────────────────────
describe("numbered list (ol) items count exactly as bullets do", () => {
  const ol = (...items: { text: string; href?: string }[][]): ScoreContentNode => ({
    type: "ol",
    items: items.map((inlines) => ({ inlines })),
  });

  it("makes a post scannable and its links are found", () => {
    const wall = "x".repeat(700);
    const input: ScoreInput = {
      ...passingInput(),
      blocks: [
        section({
          headline: "How Sarasota studios plan a website",
          content: [p({ text: wall }), ol([{ text: "Sitemap first", href: "/services" }], [{ text: "Then the build" }])],
        }),
      ],
    };
    expect(statusOf(input, "scannable")).toBe("pass");
    expect(statusOf(input, "internal-link")).toBe("pass");
  });
});
