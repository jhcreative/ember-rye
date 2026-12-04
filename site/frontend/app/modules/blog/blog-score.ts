// Blog optimization score — pure logic (BLOG-11). SEO + AEO checks over a post's
// WORKING DRAFT, ADVISORY only. Kept free of React AND of any core/runtime import so
// it unit-tests standalone (node env, the blog-index.ts posture) and so the honest-
// systems line is verifiable in isolation: every check reads the post's ACTUAL content
// and returns pass/fail/na — never a constant, never a synthetic signal (Madi, AC-11.01).
//
// The overall score is a TRANSPARENT weighted sum (AC-11.02): each check carries a
// documented weight; the score is earned-weight ÷ applicable-weight × 100, where an `na`
// check (e.g. alt-text with no images) is excluded from BOTH numerator and denominator so
// the post is never penalised for content it does not have. Weights are recorded in
// docs/prd/stories/BLOG-11-check-catalog.md (Madi owns them).
//
// NOTHING here mutates content or touches publish. The module is a READ over a snapshot;
// there is no code path from a check result to a save or a status flip (AC-11.03).

// ── The content snapshot the score reads ─────────────────────────────────────
// A structural projection of the editor's live draft — declared locally (like
// blog-index.ts's IndexPost) so this file has ZERO cross-package coupling and the vitest
// suite resolves without the app tree. The editor maps its master form onto this shape.

/** One inline text run of a paragraph/heading. A citation atom has no `text` and is skipped. */
export interface ScoreInline {
  text?: string;
  /** Link target wrapping this run (site-relative '/…'|'#…' = internal; https:// = external). */
  href?: string | null;
}
/** A heading/paragraph/cta/list node inside a Section's ordered content list. */
export interface ScoreContentNode {
  type?: string; // "h3" | "p" | "cta" | "ul" | "ol"
  inlines?: ScoreInline[];
  /** CTA leaf fields (type === "cta"). */
  label?: string;
  href?: string | null;
  /** List items (type "ul" | "ol") — each carries a paragraph's run vocabulary. */
  items?: Array<{ inlines?: ScoreInline[] }>;
}
/** A Section's optional floated image. */
export interface ScoreFigure {
  alt?: string;
  media_id?: string;
}
/** The blocks the score inspects. Every real PageBlock satisfies one of these structurally
 *  (the discriminated `type` is the only field the walk relies on to narrow). */
export interface ScoreBlock {
  type: string;
  // Section
  headline?: { inlines?: ScoreInline[] };
  content?: ScoreContentNode[];
  image?: ScoreFigure | null;
  // ImageBlock
  media_id?: string | null;
  alt?: string | null;
  gallery_name?: string | null;
  // FaqBlock
  questions?: Array<{ prompt?: ScoreInline[]; answer?: ScoreContentNode[] }>;
  // BlockquoteBlock
  quote?: string;
  source_url?: string | null;
}

export interface ScoreInput {
  /** The post title (→ <title>, headline, BlogPosting.headline). */
  title: string;
  /** The meta description (→ <meta description>, BlogPosting.description). "" when unset. */
  metaDescription: string;
  /** The author's declared focus phrase (round-trips on the form). "" → the score derives the
   *  focus term from the title instead. */
  searchPhrase: string;
  /** The post's URL slug. */
  slug: string;
  /** Assigned tag slugs. */
  tagSlugs: readonly string[];
  /** Whether a hero image is chosen (→ BlogPosting.image). */
  hasHeroImage: boolean;
  /** "blocks" (Panels — structure is parseable) or "code" (Custom HTML — not parsed). */
  contentMode: string;
  /** The typed block stack (authoritative in blocks mode). */
  blocks: readonly ScoreBlock[];
}

// ── Result shape ─────────────────────────────────────────────────────────────
export type CheckStatus = "pass" | "fail" | "na";
export type CheckGroup = "seo" | "aeo";

export interface CheckResult {
  /** Stable id (test + UI key). */
  id: string;
  /** Short human label. */
  label: string;
  group: CheckGroup;
  status: CheckStatus;
  /** Actionable when failing (names the fixable thing), confirming when passing, the reason
   *  when na. Never empty. */
  message: string;
  /** Contribution to the score when it passes (0..100 across all checks). */
  weight: number;
  /** Which editor surface fixes this — the panel routes the author there (AC-11.06).
   *  "page" = the Post settings tab, "content" = the body (Panels) tab. */
  field: "page" | "content";
}

export interface ScoreSummary {
  /** 0..100 — earned ÷ applicable × 100, rounded. */
  score: number;
  /** Sum of weights of passing checks. */
  earned: number;
  /** Sum of weights of applicable (non-na) checks — the denominator. */
  applicable: number;
  passed: number;
  failed: number;
  na: number;
  results: CheckResult[];
}

// ── Bands + vocabularies (documented in the catalog) ─────────────────────────
export const TITLE_MIN = 20;
export const TITLE_MAX = 65;
export const META_MIN = 70;
export const META_MAX = 160;
export const OPENING_MIN_CHARS = 120;
export const OPENING_MAX_CHARS = 600;
export const LONG_PARAGRAPH_CHARS = 700;
export const SLUG_MIN = 3;
export const SLUG_MAX = 60;

// Question-word openers — a heading beginning with one (or ending in "?") reads as a
// question an answer engine can quote against.
const QUESTION_WORDS = new Set([
  "who", "what", "why", "how", "when", "where", "which", "whose", "whom",
  "can", "does", "do", "is", "are", "should", "will", "would", "could", "may", "might",
]);

// Stopwords dropped when deriving a focus term from the title / matching a focus phrase.
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "of", "to", "in", "on", "for", "with", "at",
  "by", "from", "as", "is", "are", "be", "your", "you", "our", "we", "how", "why",
  "what", "this", "that", "it", "its", "into", "about", "guide",
]);

const PLACEHOLDER_SLUGS = new Set(["untitled", "new-post", "post", "new-page", "page"]);

// ── Text extraction ──────────────────────────────────────────────────────────
function inlineText(inlines: ScoreInline[] | undefined): string {
  return (inlines ?? []).map((i) => i?.text ?? "").join("");
}

function isSection(b: ScoreBlock): boolean {
  return b.type === "section";
}

/** Ordered headings across the body: each Section contributes its h2 headline (when non-empty)
 *  then its h3 subheadings, in document order. */
function headings(blocks: readonly ScoreBlock[]): Array<{ level: 2 | 3; text: string }> {
  const out: Array<{ level: 2 | 3; text: string }> = [];
  for (const b of blocks) {
    if (!isSection(b)) continue;
    const h2 = inlineText(b.headline?.inlines).trim();
    if (h2) out.push({ level: 2, text: h2 });
    for (const node of b.content ?? []) {
      if (node.type === "h3") {
        const t = inlineText(node.inlines).trim();
        if (t) out.push({ level: 3, text: t });
      }
    }
  }
  return out;
}

/** Every body paragraph's text — Section `p` nodes and list items, plus FAQ answer
 *  paragraphs. A BULLET is body copy: excluding it would under-count a list-heavy post's
 *  length and hide its words from the focus-phrase checks, which would read as the score
 *  being broken rather than as the post being short. */
function paragraphs(blocks: readonly ScoreBlock[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (isSection(b)) {
      for (const node of b.content ?? []) {
        if (node.type === "p") {
          const t = inlineText(node.inlines).trim();
          if (t) out.push(t);
        } else if ((node.type === "ul" || node.type === "ol")) {
          for (const item of node.items ?? []) {
            const t = inlineText(item.inlines).trim();
            if (t) out.push(t);
          }
        }
      }
    } else if (b.type === "faq") {
      for (const q of b.questions ?? []) {
        for (const p of q.answer ?? []) {
          const t = inlineText(p.inlines).trim();
          if (t) out.push(t);
        }
      }
    }
  }
  return out;
}

/** The opening paragraph — the first Section `p` node with text, in document order. */
function openingParagraph(blocks: readonly ScoreBlock[]): string {
  for (const b of blocks) {
    if (!isSection(b)) continue;
    for (const node of b.content ?? []) {
      if (node.type === "p") {
        const t = inlineText(node.inlines).trim();
        if (t) return t;
      }
    }
  }
  return "";
}

/** Content images that REQUIRE alt: Section figures and single-media ImageBlocks (a gallery
 *  reference carries no alt of its own, so it is not counted here). */
function contentImages(blocks: readonly ScoreBlock[]): Array<{ alt: string }> {
  const out: Array<{ alt: string }> = [];
  for (const b of blocks) {
    if (isSection(b) && b.image && (b.image.media_id ?? "")) {
      out.push({ alt: (b.image.alt ?? "").trim() });
    } else if (b.type === "image" && (b.media_id ?? "")) {
      out.push({ alt: (b.alt ?? "").trim() });
    }
  }
  return out;
}

/** Every link href in the body — paragraph inline links, CTA destinations, blockquote sources. */
function links(blocks: readonly ScoreBlock[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (isSection(b)) {
      for (const node of b.content ?? []) {
        if (node.type === "p") {
          for (const run of node.inlines ?? []) {
            if (run?.href) out.push(run.href);
          }
        } else if ((node.type === "ul" || node.type === "ol")) {
          // A "related reading" list is one of the commonest places an author puts links —
          // missing them would tell a well-linked post it has no links.
          for (const item of node.items ?? []) {
            for (const run of item.inlines ?? []) {
              if (run?.href) out.push(run.href);
            }
          }
        } else if (node.type === "cta" && node.href) {
          out.push(node.href);
        }
      }
    } else if (b.type === "blockquote" && b.source_url) {
      out.push(b.source_url);
    }
  }
  return out;
}

function isInternal(href: string): boolean {
  return /^[/#]/.test(href.trim());
}

/** A FAQ block is "complete" for scoring when a question has both a prompt and an answer. */
function hasCompleteFaq(blocks: readonly ScoreBlock[]): boolean {
  return blocks.some(
    (b) =>
      b.type === "faq" &&
      (b.questions ?? []).some(
        (q) => inlineText(q.prompt).trim() !== "" && (q.answer ?? []).some((p) => inlineText(p.inlines).trim() !== ""),
      ),
  );
}

function isQuestionText(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.endsWith("?")) return true;
  const first = (t.toLowerCase().split(/\s+/)[0] ?? "").replace(/[^a-z]/g, "");
  return QUESTION_WORDS.has(first);
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** The dominant content term of the title — the longest non-stopword word. "" when none. */
function dominantTitleTerm(title: string): string {
  const candidates = words(title).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  if (candidates.length === 0) return "";
  return candidates.reduce((a, b) => (b.length > a.length ? b : a));
}

/** Does `text` carry the focus `term`? A single word → substring; a phrase → every significant
 *  token present (order-free), so "sarasota web design" matches "web design in Sarasota". */
function termPresent(text: string, term: string): boolean {
  const hay = text.toLowerCase();
  const tokens = words(term).filter((w) => !STOPWORDS.has(w));
  if (tokens.length === 0) return false;
  return tokens.every((tok) => hay.includes(tok));
}

// ── The checks ───────────────────────────────────────────────────────────────
// Each returns a real pass/fail/na over the actual content. `structural` gates the checks
// that read the block tree: in Custom (code) mode the body is author HTML the score does not
// parse, so those checks are `na` (honest — the score does not measure what it cannot see),
// while title/meta/slug still apply.

function na(id: string, label: string, group: CheckGroup, weight: number, field: "page" | "content", message: string): CheckResult {
  return { id, label, group, status: "na", message, weight, field };
}

export function checks(input: ScoreInput): CheckResult[] {
  const title = input.title.trim();
  const meta = input.metaDescription.trim();
  const structural = input.contentMode !== "code";
  const CUSTOM = "This post uses Custom HTML, which the score does not parse: switch to Panels for structure checks.";

  const hs = structural ? headings(input.blocks) : [];
  const paras = structural ? paragraphs(input.blocks) : [];
  const imgs = structural ? contentImages(input.blocks) : [];
  const opening = structural ? openingParagraph(input.blocks) : "";
  const bodyHasContent = structural && (hs.length > 0 || paras.length > 0 || imgs.length > 0 || hasCompleteFaq(input.blocks));

  const results: CheckResult[] = [];

  // ── SEO ──
  // S1 · title present
  results.push({
    id: "title-present", label: "Title", group: "seo", weight: 10, field: "page",
    status: title ? "pass" : "fail",
    message: title ? "The post has a title." : "Add a post title: it is the page's headline and its <title>.",
  });

  // S2 · title length band
  results.push(
    !title
      ? na("title-length", "Title length", "seo", 5, "page", "Add a title first, then aim for 20 to 65 characters.")
      : {
          id: "title-length", label: "Title length", group: "seo", weight: 5, field: "page",
          status: title.length >= TITLE_MIN && title.length <= TITLE_MAX ? "pass" : "fail",
          message:
            title.length >= TITLE_MIN && title.length <= TITLE_MAX
              ? `Title length is in range (${title.length} characters).`
              : `Aim for a title of ${TITLE_MIN} to ${TITLE_MAX} characters (currently ${title.length}).`,
        },
  );

  // S3 · meta description present
  results.push({
    id: "meta-present", label: "Meta description", group: "seo", weight: 10, field: "page",
    status: meta ? "pass" : "fail",
    message: meta
      ? "The post has a meta description."
      : "Add a meta description: search engines and assistants use it as the post's summary.",
  });

  // S4 · meta description length band
  results.push(
    !meta
      ? na("meta-length", "Meta length", "seo", 5, "page", "Add a meta description first, then aim for 70 to 160 characters.")
      : {
          id: "meta-length", label: "Meta length", group: "seo", weight: 5, field: "page",
          status: meta.length >= META_MIN && meta.length <= META_MAX ? "pass" : "fail",
          message:
            meta.length >= META_MIN && meta.length <= META_MAX
              ? `Meta description length is in range (${meta.length} characters).`
              : `Aim for a meta description of ${META_MIN} to ${META_MAX} characters (currently ${meta.length}).`,
        },
  );

  // S5 · at least one H2 section heading
  results.push(
    !structural
      ? na("has-h2", "Section heading", "seo", 8, "content", CUSTOM)
      : {
          id: "has-h2", label: "Section heading", group: "seo", weight: 8, field: "content",
          status: hs.some((h) => h.level === 2) ? "pass" : "fail",
          message: hs.some((h) => h.level === 2)
            ? "The post has at least one section heading (H2)."
            : "Add at least one section heading (H2) so the post has structure.",
        },
  );

  // S6 · heading order (no orphan subheading before the first section heading)
  {
    const firstIsSub = hs.length > 0 && hs[0].level === 3;
    results.push(
      !structural || hs.length === 0
        ? na("heading-order", "Heading order", "seo", 4, "content", !structural ? CUSTOM : "No headings yet to order.")
        : {
            id: "heading-order", label: "Heading order", group: "seo", weight: 4, field: "content",
            status: firstIsSub ? "fail" : "pass",
            message: firstIsSub
              ? "A subheading (H3) appears before any section heading (H2): lead with an H2."
              : "Headings are in a sane order (no skipped levels).",
          },
    );
  }

  // S7 · every content image has alt text
  {
    const missing = imgs.filter((i) => !i.alt).length;
    results.push(
      !structural || imgs.length === 0
        ? na("images-alt", "Image alt text", "seo", 7, "content", !structural ? CUSTOM : "No content images to describe.")
        : {
            id: "images-alt", label: "Image alt text", group: "seo", weight: 7, field: "content",
            status: missing === 0 ? "pass" : "fail",
            message: missing === 0
              ? "Every content image has alt text."
              : `${missing} image${missing === 1 ? "" : "s"} missing alt text: describe ${missing === 1 ? "it" : "them"} for screen readers and search.`,
          },
    );
  }

  // S8 · at least one internal link
  {
    const internal = structural ? links(input.blocks).filter(isInternal).length : 0;
    results.push(
      !structural
        ? na("internal-link", "Internal link", "seo", 3, "content", CUSTOM)
        : {
            id: "internal-link", label: "Internal link", group: "seo", weight: 3, field: "content",
            status: internal > 0 ? "pass" : "fail",
            message: internal > 0
              ? "The post links to another page on your site."
              : "Link to at least one other page on your site: it helps readers and crawlers.",
          },
    );
  }

  // S9 · slug quality
  {
    const slug = input.slug.trim().toLowerCase();
    const shaped = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length >= SLUG_MIN && slug.length <= SLUG_MAX;
    const placeholder = PLACEHOLDER_SLUGS.has(slug) || /^post-\d+$/.test(slug) || /^[0-9a-f]{8}-[0-9a-f]{4}/.test(slug);
    const ok = shaped && !placeholder;
    results.push({
      id: "slug-quality", label: "Slug", group: "seo", weight: 3, field: "page",
      status: ok ? "pass" : "fail",
      message: ok
        ? "The slug is short and descriptive."
        : "Use a short, descriptive slug: lowercase words separated by hyphens (set when the post is created).",
    });
  }

  // ── AEO ──
  // A1 · focus term carried by the title, a heading, or the opening
  //
  // The TITLE counts as one of those places — but ONLY when the author DECLARED the phrase
  // (John, 2026-07-28). That asymmetry is the whole point and is not an oversight:
  //
  //   • declared  — the author named a target. Finding it in the title is real evidence the
  //     post is about that thing, so the title earns the check exactly like a heading does.
  //     This is the case the check used to get wrong: a post titled "A Night in the Kitchen"
  //     with the focus term "kitchen" FAILED, because only headings and the opening were
  //     consulted. A term that is literally the subject of the title scored nothing.
  //
  //   • derived   — `dominantTitleTerm()` EXTRACTS the term from the title, so "the term is
  //     in the title" is a tautology, not evidence. Counting it would make the check pass for
  //     every post that has a title, i.e. always — a point awarded for nothing, which is the
  //     vanity number this catalog exists to avoid (PQ-1/BP-2: every point reflects a real
  //     check). So a derived term still has to be reinforced in the body.
  //
  // The bar is ANY of the counted places, not all of them: reinforcing a term in one real
  // location is the behaviour we are asking for, and demanding both a heading and the opening
  // made the check read as arbitrary rather than instructive.
  {
    const declared = input.searchPhrase.trim();
    const focus = declared || dominantTitleTerm(input.title);
    if (!structural || !title || !bodyHasContent || !focus) {
      results.push(
        na("focus-term", "Focus term", "aeo", 8, "content", !structural ? CUSTOM : !focus ? "Add a title to derive a focus term." : "Add body content to reinforce your focus term."),
      );
    } else {
      const inTitle = declared !== "" && termPresent(title, focus);
      const inHeading = hs.some((h) => termPresent(h.text, focus));
      const inOpening = opening ? termPresent(opening, focus) : false;
      const ok = inTitle || inHeading || inOpening;
      // Name the places that DID carry it (or all the places we looked) rather than a bare
      // verdict — the author can act on "missing from your headings and opening" without
      // having to guess what the check reads.
      const found = [inTitle && "the title", inHeading && "a heading", inOpening && "the opening"].filter(Boolean) as string[];
      const looked = declared ? "your title, headings, or opening" : "your headings or opening";
      results.push({
        id: "focus-term", label: "Focus term", group: "aeo", weight: 8, field: "content",
        status: ok ? "pass" : "fail",
        message: ok
          ? `Your focus term ("${focus}") appears in ${found.length === 1 ? found[0] : `${found.slice(0, -1).join(", ")} and ${found[found.length - 1]}`}.`
          : `Reinforce your focus term ("${focus}"): it is missing from ${looked}.`,
      });
    }
  }

  // A2 · a question-shaped heading OR an FAQ block
  {
    const q = structural && (hs.some((h) => isQuestionText(h.text)) || hasCompleteFaq(input.blocks));
    results.push(
      !structural
        ? na("question-shape", "Question or FAQ", "aeo", 10, "content", CUSTOM)
        : {
            id: "question-shape", label: "Question or FAQ", group: "aeo", weight: 10, field: "content",
            status: q ? "pass" : "fail",
            message: q
              ? "The post poses a question (heading or FAQ) an answer engine can quote."
              : "Add a question-style heading or an FAQ block: answer engines cite clear Q&A.",
          },
    );
  }

  // A3 · a self-contained opening paragraph an answer engine could quote
  {
    const endsClean = /[.!?]["'”’]?\s*$/.test(opening);
    const ok = opening.length >= OPENING_MIN_CHARS && opening.length <= OPENING_MAX_CHARS && endsClean;
    results.push(
      !structural || !bodyHasContent
        ? na("answer-opening", "Quotable opening", "aeo", 12, "content", !structural ? CUSTOM : "Add an opening paragraph.")
        : {
            id: "answer-opening", label: "Quotable opening", group: "aeo", weight: 12, field: "content",
            status: ok ? "pass" : "fail",
            message: ok
              ? "The opening is a self-contained answer an assistant could quote."
              : !opening
                ? "Open with a self-contained paragraph that answers the post's core question."
                : opening.length < OPENING_MIN_CHARS
                  ? `Your opening is short (${opening.length} characters): give a complete 2 to 4 sentence answer up top.`
                  : opening.length > OPENING_MAX_CHARS
                    ? `Your opening is long (${opening.length} characters): tighten it to a quotable 2 to 4 sentences.`
                    : "End your opening on a complete sentence so it quotes cleanly.",
          },
    );
  }

  // A4 · scannable structure (headings / a bulleted list / short paragraphs)
  {
    const maxPara = paras.reduce((m, p) => Math.max(m, p.length), 0);
    // A real `ul` now counts, and it is the strongest signal in this list rather than a
    // charitable one: a bulleted list is the archetypal scannable structure, and it is what
    // an answer engine lifts most readily (Madi). Before the list node existed this check
    // could only approximate it with "several short paragraphs" — that approximation is
    // still here for prose posts, but a post that actually HAS a list no longer has to
    // qualify by resembling one.
    const hasList = input.blocks.some(
      (b) => isSection(b) && (b.content ?? []).some((n) => n.type === "ul" || n.type === "ol"),
    );
    const scannable =
      hs.length >= 2 || hasList || hasCompleteFaq(input.blocks) || input.blocks.some((b) => b.type === "toc") ||
      (paras.length >= 2 && maxPara <= LONG_PARAGRAPH_CHARS);
    results.push(
      !structural || !bodyHasContent
        ? na("scannable", "Scannable structure", "aeo", 8, "content", !structural ? CUSTOM : "Add body content to structure.")
        : {
            id: "scannable", label: "Scannable structure", group: "aeo", weight: 8, field: "content",
            status: scannable ? "pass" : "fail",
            message: scannable
              ? "The post is scannable: headings, a list, or short paragraphs."
              : "Break the post up with more headings or shorter paragraphs: walls of text get truncated by answer engines.",
          },
    );
  }

  // A5 · hero image → BlogPosting.image
  results.push({
    id: "hero-image", label: "Hero image", group: "aeo", weight: 7, field: "page",
    status: input.hasHeroImage ? "pass" : "fail",
    message: input.hasHeroImage
      ? "A hero image is set: it becomes the post's structured-data image."
      : "Add a hero image: it becomes the BlogPosting image an answer engine can display.",
  });

  return results;
}

/** The transparent weighted score: earned ÷ applicable × 100 (na excluded from both). */
export function score(results: readonly CheckResult[]): number {
  let earned = 0;
  let applicable = 0;
  for (const r of results) {
    if (r.status === "na") continue;
    applicable += r.weight;
    if (r.status === "pass") earned += r.weight;
  }
  if (applicable === 0) return 0;
  return Math.round((earned / applicable) * 100);
}

export function summarize(input: ScoreInput): ScoreSummary {
  const results = checks(input);
  let earned = 0;
  let applicable = 0;
  let passed = 0;
  let failed = 0;
  let naCount = 0;
  for (const r of results) {
    if (r.status === "na") {
      naCount += 1;
      continue;
    }
    applicable += r.weight;
    if (r.status === "pass") {
      earned += r.weight;
      passed += 1;
    } else {
      failed += 1;
    }
  }
  return {
    score: applicable === 0 ? 0 : Math.round((earned / applicable) * 100),
    earned,
    applicable,
    passed,
    failed,
    na: naCount,
    results,
  };
}

/** An empty draft's input — the panel seeds from this so a brand-new post shows the full
 *  checklist rather than an error (AC-11.06). */
export function emptyScoreInput(): ScoreInput {
  return {
    title: "",
    metaDescription: "",
    searchPhrase: "",
    slug: "",
    tagSlugs: [],
    hasHeroImage: false,
    contentMode: "blocks",
    blocks: [],
  };
}
