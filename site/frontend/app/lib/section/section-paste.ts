// sanitizePaste — THE airtight-constraint gate (BLOCKS-03 AC-2/AC-3, ADR-0022).
//
// A pure function: pasted clipboard HTML → an array of ALLOWED Section nodes. It is
// the load-bearing security net Orly signs and Jen's §2.3 paste corpus tests
// exhaustively (R2: pure + exported, not buried in an event handler). A leaky
// constraint fails the story regardless of polish, so this is built default-DENY:
// the output can ONLY ever contain `{p,h2,h3}` text nodes carrying `Inline` runs
// whose only marks are `strong`/`em` and whose only `href` passes the shared allow-list.
// EVERYTHING ELSE flattens to plain text — there is no path by which a disallowed
// node, mark, attribute, script, style, or smuggled href can enter the model.
//
// HAND-ROLLED ON PURPOSE (CLAUDE.md: hand-rolled over hacked). We do NOT hand the
// clipboard string to the browser DOM (`innerHTML`/`DOMParser`) and then walk it:
// that delegates the parse — and its quirks — to a surface we don't fully control,
// which is exactly the airtightness risk (a leaky third-party/native parse). This
// is a small, allow-list tokenizer that builds the tree from a closed set of rules,
// so every byte's fate is decided here and is testable in pure node (no jsdom).
//
// SECURITY — what each rule defends against (security-domain comment override):
//   • Only block-level tags we recognise (`p`,`h2`,`h3`,`div`,`li`,`br`) create
//     line breaks; an UNRECOGNISED tag contributes only its text, never structure.
//   • <script>/<style>/<head> and their CONTENT are dropped wholesale — script
//     text must never survive even as inert text, and CSS text is not content.
//   • Bold is recognised ONLY from semantic bold (`<b>`/`<strong>`) or an explicit
//     font-weight ≥ 600 / "bold" inline style — and the Google-Docs `<b
//     style="font-weight:normal">` wrapper is treated as NOT bold (P2: the classic
//     over-bold trap). Italic is recognised the same way and only the same way, from
//     `<i>`/`<em>` or `font-style: italic|oblique`, with an explicit `font-style: normal`
//     read as NOT italic (the same wrapper trap, one axis over). Colour, underline,
//     size, every other style → no mark.
//   • An <a href> survives as a run `href` ONLY if it passes the shared allow-list
//     (safeHrefClient — same rule as the server edge); a javascript:/data:/http:
//     href is dropped while its text is kept (P12).
//   • All text is HTML-entity-DECODED into real characters and stored verbatim, so
//     a typed/pasted literal "<b>hi</b>" becomes the literal string, never markup
//     (AC-3 / P9). The renderer (BLOCKS-02) re-escapes on output — escaping is the
//     renderer's job, storage is plain text.

import type { Inline, InlineMark, Paragraph } from "./section-model";
import { INLINE_MARKS } from "./section-model";
import { safeInlineHrefClient } from "./href-client";

// ── AC-10 (the C-pivot): paste maps to PARAGRAPHS ONLY ────────────────────────
//
// Under ADR-0024 the Section is a bounded composition with exactly one headline and
// at most one subheading — both single named slots. So paste can NEVER mint a second
// heading: every pasted block (including a pasted <h2>/<h3>) FLATTENS to a paragraph.
// The output of this sanitizer is therefore `Paragraph[]` — a homogeneous list of `p`
// nodes — and the editor inserts them into `paragraphs[]` only. This is the structural
// half of the airtight constraint (the inline half — strong/href only — is unchanged).
// A pasted heading keeps its TEXT; it loses its level. Images never enter via paste.

// ── Tag classification (the closed rule set) ──────────────────────────────────

// Tags whose CONTENT is discarded entirely (never contributes text or structure).
const DROP_WITH_CONTENT = new Set(["script", "style", "head", "title", "noscript"]);

// Block-level tags that force a line break around their text. An unrecognised tag
// is NOT here, so it is treated as inline/transparent — its text flows, it adds no
// node. ALL of them (including h1–h6) produce a `p` — under the C-pivot there is no
// pasted-heading path (AC-10), so every block break is a paragraph boundary.
const BLOCK_BREAK_TAGS = new Set([
  "p", "div", "li", "ul", "ol", "table", "tr", "section", "article",
  "header", "footer", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6",
]);
// A <td>/<th> boundary becomes a SPACE (cell text joined "a b"), not a new line —
// P5: a one-row table flattens to a single "a b" paragraph, no row/cell nodes.
const CELL_TAGS = new Set(["td", "th"]);
// Self-closing line break.
const BR_TAGS = new Set(["br"]);
// Semantic bold tags.
const BOLD_TAGS = new Set(["b", "strong"]);
// Semantic italic tags. `<i>` is included with `<em>` for the same reason `<b>` is included
// with `<strong>`: real clipboard HTML uses the presentational tag constantly, and the
// author's INTENT (emphasis) is what survives — the stored mark is `em` either way, so the
// presentational tag never reaches the page.
const ITALIC_TAGS = new Set(["i", "em"]);

// ── Token stream (a tiny, strict tokenizer) ───────────────────────────────────

type Token =
  | { kind: "text"; value: string }
  | { kind: "open"; tag: string; attrs: string }
  | { kind: "close"; tag: string }
  | { kind: "selfclose"; tag: string; attrs: string };

/** Find the index of the `>` that closes a tag opened at `from`, skipping any `>`
 *  that sits inside a quoted attribute value (F3). Returns -1 if unterminated.
 *  A quote only opens an attribute string after `=`-ish context, but real HTML
 *  serializers always quote consistently, so honoring `"`/`'` pairing is enough to
 *  not split inside an attribute — and we never need to PARSE the value, only to
 *  avoid mistaking its `>` for the tag end. */
function findTagEnd(html: string, from: number): number {
  let quote: '"' | "'" | null = null;
  for (let j = from; j < html.length; j++) {
    const ch = html[j];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return j;
    }
  }
  return -1;
}

/** Tokenize HTML into tags + text. Comments, doctype, CDATA, and processing
 *  instructions are dropped. We never execute or interpret — we classify. */
function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      tokens.push({ kind: "text", value: html.slice(i) });
      break;
    }
    if (lt > i) tokens.push({ kind: "text", value: html.slice(i, lt) });

    // Comment / doctype / CDATA — skip to the matching terminator, emit nothing.
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt);
      i = end === -1 ? n : end + 1;
      continue;
    }

    // QUOTE-AWARE tag-end scan (F3 — Orly): a `>` INSIDE a quoted attribute value
    // (`<a title="a>b" href="https://legit">…`) is not the tag's end. A plain
    // indexOf(">") truncated the tag there, leaking the remainder as literal text
    // AND dropping the real (safe) href. We skip any `>` that sits inside `"…"`/
    // `'…'` so a real clipboard `<a>` with a `>` in an attribute tokenizes whole and
    // its href survives. (Still safe-by-construction either way — leaked content is
    // only ever text, never re-parsed — but this preserves honest clipboard HTML.)
    const gt = findTagEnd(html, lt + 1);
    if (gt === -1) {
      // An unterminated "<" — treat the rest as text (so a lone "<" is literal,
      // never a smuggled open tag). AC-3: a typed "<" is data.
      tokens.push({ kind: "text", value: html.slice(lt) });
      break;
    }
    const raw = html.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (raw === "") continue;

    if (raw[0] === "/") {
      tokens.push({ kind: "close", tag: raw.slice(1).trim().toLowerCase() });
      continue;
    }
    const selfClose = raw.endsWith("/");
    const body = selfClose ? raw.slice(0, -1).trim() : raw;
    const sp = body.search(/\s/);
    const tag = (sp === -1 ? body : body.slice(0, sp)).toLowerCase();
    const attrs = sp === -1 ? "" : body.slice(sp + 1);
    if (!/^[a-z][a-z0-9]*$/.test(tag)) {
      // Not a real tag name (e.g. fullwidth look-alikes "＜script＞" never reach
      // here as a tag — the "<" wouldn't match; this guards malformed names too).
      continue;
    }
    tokens.push(selfClose ? { kind: "selfclose", tag, attrs } : { kind: "open", tag, attrs });
  }
  return tokens;
}

// ── HTML entity decoding (text → real characters, stored verbatim) ────────────

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};

/** Decode HTML entities to real characters. Stored verbatim — the renderer
 *  re-escapes (BLOCKS-02). A PRE-escaped paste like "&lt;script&gt;" decodes ONCE
 *  to the literal text "<script>" (P-X12 / no double-decode), which is then stored
 *  as data and re-escaped on render — it never becomes a live tag. */
function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      if (Number.isNaN(code) || code < 0 || code > 0x10ffff) return m;
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    const named = NAMED[body];
    return named ?? m;
  });
}

// Control characters (except \t \n) are stripped — they have no place in author
// text and can be used to smuggle/obfuscate (X13). \t and \n collapse to spaces.
function cleanText(s: string): string {
  return decodeEntities(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

// ── Inline-style bold detection (the P2 over-bold trap) ───────────────────────

/** True iff the inline `style` attribute makes text semantically bold. We accept
 *  `font-weight: bold` or a numeric weight ≥ 600. CRUCIALLY we also read an
 *  EXPLICIT `font-weight: normal` as NOT bold, so the Google-Docs `<b
 *  style="font-weight:normal">` wrapper does not over-bold (P2).
 *
 *  SECURITY (F1/F2 — Orly, AC-2 "strong survives ONLY where source was bold"):
 *  font-weight is read from the VALUE of the `style` attribute ONLY — never from the
 *  raw attribute string. Scanning the whole attrs string leaked both directions:
 *    • F1 (over-bold): a non-style attribute carrying the substring — e.g.
 *      `data-x="font-weight:900"`, `title="font-weight:700"`, `class="font-weight:700"`
 *      — would falsely mark non-bold source as `strong`.
 *    • F2 (bold suppression): a non-global first-match meant a decoy
 *      `data-x="font-weight:normal"` placed BEFORE a real `style="font-weight:700"`
 *      would win and silently DROP genuine bold.
 *  Extracting the `style` value first (getAttr) and matching font-weight on that
 *  value alone closes both — a font-weight: anywhere but the real style is inert. */
type Weight = "bold" | "normal" | null;
function styleWeight(attrs: string): Weight {
  // Read the style attribute's VALUE (getAttr handles quoting + entity-decode); a
  // font-weight in any OTHER attribute is not a style and cannot make text bold.
  const style = getAttr(attrs, "style");
  if (!style) return null;
  const m = style.match(/font-weight\s*:\s*([a-z0-9]+)/i);
  if (!m) return null;
  const v = m[1].toLowerCase();
  if (v === "normal" || v === "lighter" || v === "100" || v === "200" ||
      v === "300" || v === "400" || v === "500") {
    return "normal";
  }
  if (v === "bold" || v === "bolder" || v === "600" || v === "700" ||
      v === "800" || v === "900") {
    return "bold";
  }
  return null;
}

/** True iff the inline `style` attribute makes text italic — `font-style: italic|oblique`.
 *  An explicit `font-style: normal` reads as NOT italic, so an `<i style="font-style:normal">`
 *  wrapper (the italic twin of the Google-Docs `<b style="font-weight:normal">` trap, P2)
 *  does not over-italicise.
 *
 *  SECURITY/CORRECTNESS: read from the `style` attribute's VALUE only, via getAttr — the
 *  same discipline as `styleWeight`, and for the same two reasons (F1: a `data-x` or
 *  `title` carrying the substring must not mark text; F2: a decoy earlier in the attribute
 *  string must not suppress a real style). Sharing the extraction rather than re-scanning
 *  the raw attrs is what keeps both marks on one, reviewed rule. */
type Style = "on" | "off" | null;
function styleItalic(attrs: string): Style {
  const style = getAttr(attrs, "style");
  if (!style) return null;
  const m = style.match(/font-style\s*:\s*([a-z-]+)/i);
  if (!m) return null;
  const v = m[1].toLowerCase();
  if (v === "normal") return "off";
  if (v === "italic" || v === "oblique") return "on";
  return null;
}

function getAttr(attrs: string, name: string): string | null {
  // Match name="..." | name='...' | name=bare. Tolerant of spacing/casing.
  const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = attrs.match(re);
  if (!m) return null;
  return decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
}

// ── The build pass: tokens → allowed nodes ────────────────────────────────────

interface Frame {
  // The current bold-nesting depth from semantic/styled-bold context. >0 = bold.
  boldDepth: number;
  // The same, one axis over: italic-nesting depth. >0 = italic.
  italicDepth: number;
  // The current href context (innermost wrapping <a> with a SAFE href), or null.
  href: string | null;
}

interface Builder {
  nodes: Paragraph[];
  // The line currently being built (runs accumulate here until a block break). Every
  // built line is a paragraph — there is no heading slot to target by paste (AC-10).
  current: { runs: Inline[] };
}

function flushLine(b: Builder): void {
  // Coalesce trailing whitespace-only lines away unless they carry content. We
  // keep a line if it has any non-whitespace text; otherwise we drop it, EXCEPT
  // we never let the whole result be empty (handled by the caller).
  const hasText = b.current.runs.some((r) => r.text.length > 0);
  if (hasText) b.nodes.push({ type: "p", inlines: coalesceRuns(b.current.runs) });
  b.current = { runs: [] };
}

/** Merge adjacent runs with identical marks+href; collapse runs of whitespace so a
 *  flattened table/list reads as single-spaced text ("a b", not "a   b"). */
function coalesceRuns(runs: Inline[]): Inline[] {
  // First collapse internal whitespace within the concatenated stream while
  // preserving run boundaries' formatting.
  const out: Inline[] = [];
  for (const r of runs) {
    if (r.text.length === 0) continue;
    const last = out[out.length - 1];
    // Compare the WHOLE mark set, not bold alone: with two marks in the vocabulary, a
    // "same bold" test would merge a bold run with a bold-and-italic one and silently drop
    // the italic — the merged run keeps `last`'s marks.
    const sameMarks =
      last &&
      INLINE_MARKS.every(
        (m) => Boolean(last.marks?.includes(m)) === Boolean(r.marks?.includes(m)),
      );
    const sameHref = last && (last.href ?? null) === (r.href ?? null);
    if (last && sameMarks && sameHref) {
      last.text += r.text;
    } else {
      out.push({ ...r });
    }
  }
  // Normalise runs: trim leading whitespace of the line, collapse interior runs of
  // whitespace to single spaces (paste from rich sources is whitespace-noisy).
  for (const r of out) r.text = r.text.replace(/[ \t\n\r\u00a0]+/g, " ");
  // Drop a leading space on the first run and a trailing space on the last.
  if (out.length) {
    out[0].text = out[0].text.replace(/^ /, "");
    out[out.length - 1].text = out[out.length - 1].text.replace(/ $/, "");
  }
  return out.filter((r) => r.text.length > 0);
}

function pushText(b: Builder, text: string, frame: Frame): void {
  if (text.length === 0) return;
  const run: Inline = { type: "text", text };
  // Marks are emitted in the vocabulary's own order (strong, em) rather than in the order
  // the source nested them, so two pastes of the same words always coalesce identically.
  const marks: InlineMark[] = [];
  if (frame.boldDepth > 0) marks.push("strong");
  if (frame.italicDepth > 0) marks.push("em");
  if (marks.length) run.marks = marks;
  if (frame.href) run.href = frame.href;
  b.current.runs.push(run);
}

/**
 * Sanitize pasted clipboard HTML into the allowed Section-node set. The output is
 * guaranteed to contain ONLY `p` paragraphs with `strong`-only marks and allow-listed
 * hrefs; everything else flattens to plain text, and every block (incl. a pasted
 * heading) flattens to a paragraph (AC-2 + AC-10). An empty / whitespace-only paste
 * yields a single empty `p` (P14) — never an error, never a stray node, never a heading.
 */
export function sanitizePaste(clipboardHtml: string): Paragraph[] {
  // If the clipboard payload has no tags at all, it is plain text — split on
  // newlines into paragraphs and we're done (the common "paste plain text" path).
  const tokens = tokenize(clipboardHtml ?? "");

  const b: Builder = { nodes: [], current: { runs: [] } };
  // Bold/italic/href context is a stack so nesting (<a><b><i>..</i></b></a>) restores
  // correctly. Each stack is pushed and popped in EXACTLY the same branches — the italic
  // stack mirrors the bold one everywhere, and neither mirrors href (an <a> carries a
  // destination, not a weight), which is why they are three stacks and not one frame.
  const boldStack: number[] = []; // sentinel weights pushed per bold-affecting open
  const italicStack: number[] = [];
  const hrefStack: (string | null)[] = [];
  let dropDepth = 0; // inside a drop-with-content element (script/style/…): skip text
  let dropTag = "";

  const frame = (): Frame => ({
    boldDepth: boldStack.reduce((acc, w) => acc + (w > 0 ? 1 : 0), 0),
    italicDepth: italicStack.reduce((acc, w) => acc + (w > 0 ? 1 : 0), 0),
    href: hrefStack.length ? hrefStack[hrefStack.length - 1] : null,
  });

  for (const t of tokens) {
    if (dropDepth > 0) {
      // Inside <script>/<style>/…: swallow everything until the matching close.
      if (t.kind === "close" && t.tag === dropTag) {
        dropDepth = 0;
        dropTag = "";
      } else if (t.kind === "open" && t.tag === dropTag) {
        dropDepth++;
      }
      continue;
    }

    if (t.kind === "text") {
      pushText(b, cleanText(t.value), frame());
      continue;
    }

    if (t.kind === "selfclose" || t.kind === "open") {
      const tag = t.tag;
      const attrs = "attrs" in t ? t.attrs : "";

      if (DROP_WITH_CONTENT.has(tag)) {
        if (t.kind === "open") {
          dropDepth = 1;
          dropTag = tag;
        }
        continue; // its content is gone; the tag itself contributes nothing
      }

      if (BR_TAGS.has(tag)) {
        // A <br> inside flow breaks the line (becomes a new paragraph — we have no
        // soft-break node in the vocabulary, so it is a paragraph boundary).
        flushLine(b);
        continue;
      }

      if (BLOCK_BREAK_TAGS.has(tag)) {
        // ALL block breaks — including h1–h6 — flush to a paragraph boundary (AC-10:
        // a pasted heading keeps its text, loses its level; no heading slot from paste).
        flushLine(b);
        if (t.kind === "open") {
          boldStack.push(0);
          italicStack.push(0);
          hrefStack.push(frame().href);
        }
        continue;
      }

      if (CELL_TAGS.has(tag)) {
        // Cell boundary → a space joiner, not a line break (P5: "a b").
        if (b.current.runs.length) pushText(b, " ", { boldDepth: 0, italicDepth: 0, href: null });
        if (t.kind === "open") {
          boldStack.push(0);
          italicStack.push(0);
          hrefStack.push(frame().href);
        }
        continue;
      }

      if (BOLD_TAGS.has(tag)) {
        // Semantic bold — UNLESS an explicit font-weight:normal style overrides it
        // (the Google-Docs `<b style="font-weight:normal">` wrapper, P2).
        const w = styleWeight(attrs);
        const isBold = w === "normal" ? false : true;
        if (t.kind === "open") boldStack.push(isBold ? 1 : 0);
        continue;
      }

      if (ITALIC_TAGS.has(tag)) {
        // Semantic italic — UNLESS an explicit font-style:normal style overrides it.
        const s = styleItalic(attrs);
        if (t.kind === "open") italicStack.push(s === "off" ? 0 : 1);
        continue;
      }

      if (tag === "a") {
        // A link survives only if its href passes the SHARED allow-list; otherwise
        // the text is kept and the href is dropped (P12 vs P13). No href → no link.
        const rawHref = getAttr(attrs, "href");
        // The prose rule (BACKLOG-0427): a pasted run may keep one plain mailto: link.
        const res = safeInlineHrefClient(rawHref);
        const href = res.ok ? res.value : null;
        if (t.kind === "open") hrefStack.push(href);
        continue;
      }

      // Any OTHER tag (span, u, font, img, mark, sub, sup, code, …): it is transparent —
      // it contributes NO structure and NO mark. But a `style` carrying font-weight bold
      // or font-style italic on an arbitrary inline element (e.g. a Word/GDocs
      // <span style="font-weight:700"> or <span style="font-style:italic">) DOES mark its
      // text (P1/P2/P8).
      const w = styleWeight(attrs);
      const s = styleItalic(attrs);
      if (t.kind === "open") {
        boldStack.push(w === "bold" ? 1 : 0);
        italicStack.push(s === "on" ? 1 : 0);
        // a non-<a> element never sets href; inherit the current href context.
        hrefStack.push(frame().href);
      }
      // <img>, <hr>, etc. as selfclose: nothing to push, nothing to emit (P6 — an
      // image flattens; no figure from paste).
      continue;
    }

    if (t.kind === "close") {
      const tag = t.tag;
      if (DROP_WITH_CONTENT.has(tag)) continue;
      if (BR_TAGS.has(tag)) continue;
      if (BOLD_TAGS.has(tag)) {
        boldStack.pop();
        continue;
      }
      if (ITALIC_TAGS.has(tag)) {
        italicStack.pop();
        continue;
      }
      if (tag === "a") {
        hrefStack.pop();
        continue;
      }
      if (BLOCK_BREAK_TAGS.has(tag) || CELL_TAGS.has(tag)) {
        // Closing a block (h1–h6 are in BLOCK_BREAK_TAGS): flush the line and pop its
        // context. Everything that follows is a fresh paragraph.
        flushLine(b);
        boldStack.pop();
        italicStack.pop();
        hrefStack.pop();
        continue;
      }
      // Closing any other inline element: pop the context we pushed on open.
      boldStack.pop();
      italicStack.pop();
      hrefStack.pop();
      continue;
    }
  }

  flushLine(b);

  // P14: never return zero nodes — an empty/whitespace paste is a single empty p.
  if (b.nodes.length === 0) return [{ type: "p", inlines: [] }];
  return b.nodes;
}
