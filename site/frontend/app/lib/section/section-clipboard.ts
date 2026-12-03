// BACKLOG-0452 — copy, cut and paste a paragraph with its citations.
//
// Today every cite marker silently drops on paste: `sanitizePaste` keeps `p`, `strong`/`em`
// and allow-listed hrefs, and nothing else, so a moved claim loses its source (RTP-2) and the
// author re-cites from the bubble one by one, or publishes the claim without it.
//
// So a copy from a Section writes TWO flavours. `text/html` (and `text/plain`) is the readable
// text with markers as `[n]`, for pasting into any other app. The Tailor flavour
// (`application/x-tailor-section+json`, versioned) carries the paragraphs' runs WITH their cite
// atoms and the `Citation` record each atom points at, so a paste can bring the source along.
//
// THE TAILOR FLAVOUR IS UNTRUSTED INPUT. Any page can write any clipboard, so `parseTailorClip`
// holds it to the same closed vocabulary `sanitizePaste` enforces (AC-5): `p` only; marks
// `strong`/`em`; run hrefs through `safeInlineHrefClient`; citation urls through
// `safeHrefClient` (a source is a public link, never a mailto, as `core.href.safe_href`); every
// field bounded as the backend bounds it (schemas/prose.py, schemas/blocks.py). An unknown
// version or ANY invalid field returns null, and the caller falls back to the HTML path, which
// widens nothing for foreign content (AC-6). Orly reviews this gate.

import { safeHrefClient, safeInlineHrefClient } from "./href-client";
import type { Citation } from "./citations-block";
import type {
  CiteInline,
  Inline,
  Paragraph,
  RichInline,
} from "./section-model";

export const TAILOR_SECTION_MIME = "application/x-tailor-section+json";
const VERSION = 1;

// The backend's own bounds, mirrored (schemas/prose.py, schemas/blocks.py).
const MAX_PARAGRAPHS = 500; // MAX_PARAGRAPHS_PER_SECTION
const MAX_INLINES = 200; // MAX_INLINES_PER_NODE
const MAX_RUN_TEXT = 20_000; // one run of a pasted paragraph; generous, finite
const MAX_HREF = 2048; // MAX_HREF_LEN
const MAX_CID = 64; // MAX_CITE_ID_LEN
const MAX_CITATIONS = 100; // MAX_CITATIONS_PER_PAGE
const MAX_TITLE = 300; // MAX_CITATION_TITLE_LEN
const MAX_NOTE = 500; // Citation.note
const CID = /^[a-z0-9][a-z0-9-]*$/; // SLUG_REGEX (core/pages.py)

export interface SectionClip {
  paragraphs: Paragraph[];
  /** The record of every source a pasted marker points at. */
  citations: Citation[];
}

/** A page's sources as the editor holds them (BlockStack derives them from the Citations block). */
export type SourceLike = Pick<Citation, "cid" | "title"> & {
  url?: string | null;
  note?: string | null;
};

// ── Copy ─────────────────────────────────────────────────────────────────────────────────

/** The Tailor flavour for `paragraphs`, carrying the record of each source they cite. */
export function serializeClip(
  paragraphs: Paragraph[],
  sources: readonly SourceLike[],
): string {
  const used = new Set(paragraphs.flatMap((p) => citeIds(p.inlines ?? [])));
  const citations = sources
    .filter((s) => used.has(s.cid))
    .map((s) => ({
      type: "citation" as const,
      cid: s.cid,
      title: s.title ?? "",
      url: s.url ?? null,
      note: s.note ?? null,
    }));
  return JSON.stringify({ v: VERSION, paragraphs, citations });
}

/** The readable flavours: each marker as `[n]`, its number from the page's source order. */
export function readableClip(
  paragraphs: Paragraph[],
  sources: readonly SourceLike[],
): { html: string; text: string } {
  const number = new Map(sources.map((s, i) => [s.cid, i + 1]));
  const marker = (cid: string) =>
    number.has(cid) ? `[${number.get(cid)}]` : "";
  const html = paragraphs
    .map((p) => {
      const body = (p.inlines ?? [])
        .map((inl) => {
          if (isCite(inl)) return marker(inl.cite_id);
          const run = inl as Inline & {
            marks?: string[];
            href?: string | null;
          };
          let out = escapeHtml(run.text ?? "");
          if (run.marks?.includes("em")) out = `<em>${out}</em>`;
          if (run.marks?.includes("strong")) out = `<strong>${out}</strong>`;
          if (run.href) out = `<a href="${escapeHtml(run.href)}">${out}</a>`;
          return out;
        })
        .join("");
      return `<p>${body}</p>`;
    })
    .join("");
  const text = paragraphs
    .map((p) =>
      (p.inlines ?? [])
        .map((inl) =>
          isCite(inl) ? marker(inl.cite_id) : ((inl as Inline).text ?? ""),
        )
        .join(""),
    )
    .join("\n\n");
  return { html, text };
}

// ── Paste: the gate (AC-5) ─────────────────────────────────────────────────────────────

/** The Tailor flavour, validated, or null: the caller then takes the ordinary HTML path. */
export function parseTailorClip(raw: string): SectionClip | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !isRecord(data) ||
    !onlyKeys(data, ["v", "paragraphs", "citations"]) ||
    data.v !== VERSION
  )
    return null;
  const { paragraphs, citations } = data;
  if (
    !Array.isArray(paragraphs) ||
    paragraphs.length === 0 ||
    paragraphs.length > MAX_PARAGRAPHS
  )
    return null;
  if (!Array.isArray(citations) || citations.length > MAX_CITATIONS)
    return null;
  const outParas: Paragraph[] = [];
  for (const p of paragraphs) {
    const para = validParagraph(p);
    if (!para) return null;
    outParas.push(para);
  }
  const outCites: Citation[] = [];
  for (const c of citations) {
    const cite = validCitation(c);
    if (!cite) return null;
    outCites.push(cite);
  }
  return { paragraphs: outParas, citations: outCites };
}

function validParagraph(p: unknown): Paragraph | null {
  if (!isRecord(p) || !onlyKeys(p, ["type", "inlines"]) || p.type !== "p")
    return null;
  if (!Array.isArray(p.inlines) || p.inlines.length > MAX_INLINES) return null;
  const inlines: RichInline[] = [];
  for (const inl of p.inlines) {
    if (!isRecord(inl)) return null;
    if (inl.type === "cite") {
      if (!onlyKeys(inl, ["type", "cite_id"]) || !validCid(inl.cite_id))
        return null;
      inlines.push({ type: "cite", cite_id: inl.cite_id } as CiteInline);
      continue;
    }
    // A text run is `type: "text"` (the contract's Inline); an absent type reads as text, and
    // any other type is refused.
    if (!onlyKeys(inl, ["type", "text", "marks", "href"])) return null;
    if (inl.type !== undefined && inl.type !== "text") return null;
    if (typeof inl.text !== "string" || inl.text.length > MAX_RUN_TEXT)
      return null;
    const run: Record<string, unknown> = { type: "text", text: inl.text };
    if (inl.marks !== undefined) {
      if (
        !Array.isArray(inl.marks) ||
        !inl.marks.every((m) => m === "strong" || m === "em")
      )
        return null;
      if (inl.marks.length) run.marks = [...new Set(inl.marks)];
    }
    if (inl.href !== undefined && inl.href !== null) {
      if (typeof inl.href !== "string" || inl.href.length > MAX_HREF)
        return null;
      const safe = safeInlineHrefClient(inl.href);
      if (!safe.ok) return null;
      run.href = safe.value;
    }
    inlines.push(run as unknown as Inline);
  }
  return { type: "p", inlines } as Paragraph;
}

function validCitation(c: unknown): Citation | null {
  if (!isRecord(c) || !onlyKeys(c, ["type", "cid", "title", "url", "note"]))
    return null;
  if (c.type !== undefined && c.type !== "citation") return null;
  if (!validCid(c.cid)) return null;
  if (typeof c.title !== "string" || c.title.length > MAX_TITLE) return null;
  let url: string | null = null;
  if (c.url !== undefined && c.url !== null) {
    if (typeof c.url !== "string" || c.url.length > MAX_HREF) return null;
    const safe = safeHrefClient(c.url);
    if (!safe.ok) return null;
    url = safe.value ?? null;
  }
  let note: string | null = null;
  if (c.note !== undefined && c.note !== null) {
    if (typeof c.note !== "string" || c.note.length > MAX_NOTE) return null;
    note = c.note;
  }
  return { type: "citation", cid: c.cid as string, title: c.title, url, note };
}

// ── Paste: the remap (AC-2, AC-3) ──────────────────────────────────────────────────────

/** A source's identity for matching: the URL without scheme case, `www.`, a trailing slash or
 *  a fragment; for a source with no URL, its trimmed lowercase title. */
export function sourceKey(c: {
  url?: string | null;
  title?: string | null;
}): string {
  const url = (c.url ?? "").trim();
  if (url) {
    const noFrag = url.split("#")[0];
    return `u:${noFrag
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .replace(/\/+$/, "")
      .toLowerCase()}`;
  }
  return `t:${(c.title ?? "").trim().toLowerCase()}`;
}

/**
 * Point the pasted markers at THIS page's sources. A pasted source that the page already has
 * (the same cid, or the same source by `sourceKey`) is reused, never duplicated; one it lacks
 * is added (`add`), keeping its cid unless the page already uses that cid for something else.
 * A marker whose record did not travel (a clip without it) points nowhere and is dropped.
 */
export function remapClip(
  clip: SectionClip,
  page: readonly SourceLike[],
  mint: () => string = () => crypto.randomUUID(),
): { paragraphs: Paragraph[]; add: Citation[] } {
  const byCid = new Map(page.map((s) => [s.cid, s]));
  const byKey = new Map(
    page.filter((s) => sourceKey(s) !== "t:").map((s) => [sourceKey(s), s.cid]),
  );
  const map = new Map<string, string>();
  const add: Citation[] = [];
  for (const c of clip.citations) {
    const same = byCid.get(c.cid);
    if (same && sourceKey(same) === sourceKey(c)) {
      map.set(c.cid, c.cid); // the same page, or a copy of it: the same source
      continue;
    }
    const match = sourceKey(c) !== "t:" ? byKey.get(sourceKey(c)) : undefined;
    if (match) {
      map.set(c.cid, match);
      continue;
    }
    const cid =
      byCid.has(c.cid) || add.some((a) => a.cid === c.cid) ? mint() : c.cid;
    add.push({ ...c, cid });
    map.set(c.cid, cid);
    byKey.set(sourceKey(c), cid);
  }
  const paragraphs = clip.paragraphs.map((p) => ({
    ...p,
    inlines: (p.inlines ?? []).flatMap((inl): RichInline[] => {
      if (!isCite(inl)) return [inl];
      const to = map.get(inl.cite_id);
      return to ? [{ ...inl, cite_id: to }] : [];
    }),
  })) as Paragraph[];
  return { paragraphs, add };
}

/** Keep only the markers that point at a source on this page (an editor that cannot add
 *  sources: a Callout's or a Table's own Section). */
export function keepKnownCites(
  paragraphs: Paragraph[],
  page: readonly SourceLike[],
): Paragraph[] {
  const known = new Set(page.map((s) => s.cid));
  return paragraphs.map((p) => ({
    ...p,
    inlines: (p.inlines ?? []).filter(
      (inl) => !isCite(inl) || known.has(inl.cite_id),
    ),
  }));
}

/**
 * What a Tailor clip pastes as, in this slot. An editor that cannot add sources keeps only the
 * markers its page already has. A heading keeps the words and none of the markers (AC-7), and adopts
 * none of the sources, so the paragraphs pasted after it keep only the markers the page already has:
 * none is left pointing at a source that was never added (the v1.1.4 cold review). `citesDropped`
 * is the heading's case, for the toast that says so.
 */
export function pasteFromClip(
  clip: SectionClip,
  page: readonly SourceLike[],
  slot: { adoptsSources: boolean; intoHeading: boolean },
): { paragraphs: Paragraph[]; add: Citation[]; citesDropped: boolean } {
  let { paragraphs, add } = remapClip(clip, page);
  if (!slot.adoptsSources && add.length > 0) {
    paragraphs = keepKnownCites(paragraphs, page);
    add = [];
  }
  const citesDropped = slot.intoHeading && clipHasCites(paragraphs);
  if (citesDropped) {
    paragraphs = keepKnownCites(paragraphs, page);
    add = [];
  }
  return { paragraphs, add, citesDropped };
}

/** True when any pasted paragraph carries a marker. */
export function clipHasCites(paragraphs: Paragraph[]): boolean {
  return paragraphs.some((p) => citeIds(p.inlines ?? []).length > 0);
}

/** `blocks` with `add` appended to the page's first Citations block, or a new Citations block
 *  in the last slot when the page has none (block-stack rule). Nothing to add → the same list. */
export function withSources<B extends { type: string }>(
  blocks: B[],
  add: readonly Citation[] | undefined,
): B[] {
  if (!add || add.length === 0) return blocks;
  const at = blocks.findIndex((b) => b.type === "citations");
  if (at === -1)
    return [
      ...blocks,
      {
        type: "citations",
        title: "Sources",
        citations: [...add],
      } as unknown as B,
    ];
  return blocks.map((b, i) => {
    if (i !== at) return b;
    const cb = b as unknown as { citations?: Citation[] };
    return { ...b, citations: [...(cb.citations ?? []), ...add] };
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────────────────

function isCite(inl: unknown): inl is CiteInline {
  return isRecord(inl) && inl.type === "cite";
}
function citeIds(inlines: readonly unknown[]): string[] {
  return inlines.filter(isCite).map((c) => c.cite_id);
}
function validCid(v: unknown): v is string {
  return (
    typeof v === "string" && v.length > 0 && v.length <= MAX_CID && CID.test(v)
  );
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function onlyKeys(o: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(o).every((k) => allowed.includes(k));
}
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
