// Section renderer — the ONE genuinely new emitter in BLOCKS-02 (ADR-0023 Decision
// 5 + §7). It walks a Section's block-node tree (h2/h3/p/figure carrying inline
// runs) and emits escaped, semantic HTML: <h2>/<h3>/<p>/<figure> with <strong> and
// <a> runs. It is the only block that produces structured HTML from a NON-HTML
// authoring model — the gallery's "the system owns the markup" rule, applied to
// prose. That makes its escaping the load-bearing security control (AC-3/AC-4,
// Orly's axis; the ADR-0023 §7 re-review trigger).
//
// ─────────────────────────────────────────────────────────────────────────────
// SECURITY — why this file is safe by construction (pedagogical, per the
// security-domain comment override: this is a multi-tenant XSS surface).
//
// The authoring model has NO HTML in it: an `Inline` is {text, marks?, href?} —
// the author cannot even express markup, there is no escape hatch (narrower than
// the gallery, ADR-0023 §7). Every value that reaches the DOM does so through ONE
// of exactly two safe primitives, and there is NO raw-substitution path anywhere
// in this module:
//
//   1. `esc(text)`  — HTML-escapes &, <, >, ", ' before the text becomes element
//      content or an attribute value. This is what stops AC-3's XSS corpus: a
//      `<script>` in `text`/`alt` lands as the inert characters `&lt;script&gt;`,
//      never a live tag; a `"`/`'` cannot terminate an attribute value and start a
//      new one (attribute breakout / attribute injection). We escape ONCE — the
//      input is the raw author string, so there is no double-decode (X12).
//   2. `safeHref(href)` — defense-in-depth (AC-4). The edge validator
//      (core/href.safe_href, BLOCKS-01 AC-2) already 422s the unsafe set
//      (javascript:/data:/http:/protocol-relative) before any value reaches the
//      DB, so a malformed href should never arrive here. But this renderer ALSO
//      (a) re-checks the scheme allow-list so an unsafe value that somehow arrived
//      never reaches an <a href>, and (b) `esc()`-escapes the emitted value so even
//      a hostile-SHAPED accepted href (`https://x/"><script>`) cannot break out of
//      the href attribute boundary. Two independent controls; either alone fails
//      closed.
//
// The element tags themselves are fixed string literals chosen by a closed switch
// over the generated node `type` — author data never selects or becomes a tag.
// Result: there is provably no path from author data to raw markup.
// ─────────────────────────────────────────────────────────────────────────────

import type { components } from "./api/types.gen";
import type { SectionHeadingIds } from "./heading-registry";
// `esc` is the shared HTML-escape primitive (lib/html-escape), aliased to the local
// name the AC-3/AC-4 security narrative below refers to. One definition (PQ-4 /
// Rule of Three — extracted 2026-06-23, BLOCKS-05); the escaping CONTRACT here is
// unchanged (same five characters, same `&`-first order).
import { escapeHtml as esc } from "./html-escape";
import { tieRuns } from "./no-runts";
import { platformIconSvg, platformOf } from "./listen-platforms";
import { intrinsicSizeAttrs, type MediaDimensionMap } from "./media-dimensions";
import { mediaSrc } from "./media-url";
import { coerceFloatWidth } from "./section/section-model";
import { asciiTrim, claimsMailto, isPlainMailto } from "./section/mailto";
import { MQ_COMPOSE_BELOW_DESKTOP, MQ_COMPOSE_PHONE } from "./breakpoints";

type SectionBlock = components["schemas"]["SectionBlock"];
export type SectionContentNode = NonNullable<SectionBlock["content"]>[number];
type Headline = components["schemas"]["Headline"];
type Subheading = components["schemas"]["Subheading"];
type Paragraph = components["schemas"]["Paragraph"];
type FigureNode = components["schemas"]["FigureNode"];
type Cta = components["schemas"]["CallToAction"];
type Inline = components["schemas"]["Inline"];
// BLOCKS-10: the inline citation-reference atom, and the paragraph's rich run union
// (a text run OR a cite atom). Matches the generated `Paragraph.inlines` element type.
type CiteInline = components["schemas"]["CiteInline"];
type RichInline = Inline | CiteInline;
// A prose node is one of the three text slots — each carries `{ type, inlines }`, so
// the shared `renderTextNode` switch over `type` handles all three (ADR-0024 C-pivot).
type ProseNode = Headline | Subheading | Paragraph;

// Mirror of the shared edge allow-list (core/href.safe_href). Accept ONLY an
// explicit https:// absolute, a site-relative path ('/…'), or an in-page fragment
// ('#…'). Everything else — javascript:, data:, http:, protocol-relative '//host',
// and any novel scheme — fails closed (default-deny), exactly like the server. The
// `//` protocol-relative check is BEFORE the '/' accept because '//evil' also
// starts with '/' (order is load-bearing, mirrors core/href.py).
//
// Exported so the system feed-block emitter (renderFeedBlock) reuses the SAME
// allow-list for a third-party feed item's `link` (BLOCKS-02 Finding-1 fix) — one
// definition, not a second hand-rolled copy (PQ-4 / Rule of Three).

// Characters the WHATWG URL parser REMOVES before parsing (ASCII tab, LF, CR). The
// browser deletes these from an `href` first, so `/<tab>/host` collapses to `//host`
// (off-site). We strip the same set when probing for the DISGUISED protocol-relative
// form below, so this render-time mirror sees what the browser will (AC-4, Orly).
const URL_STRIPPED_WS = new Set([0x09, 0x0a, 0x0d]);

export function safeHref(href: string): string | null {
  const v = href.trim();
  if (v === "") return null;
  if (v.startsWith("//")) return null; // protocol-relative → off-site, refused
  // DISGUISED protocol-relative (Orly 2026-06-26 Low, BLOCKS-08 AC-4): a value that
  // LOOKS site-relative (leading `/`, so it slips the `//` check above and the `/`
  // accept below) but resolves OFF-SITE in the browser — `/\host` (`\`→`/`) and
  // `/<tab|LF|CR>/host` (URL-stripped whitespace) both normalise to `//host`. This is
  // the last-line render mirror of core/href.py: refuse here too so a value stored
  // BEFORE the edge fix can never render a working off-site link (defense-in-depth —
  // "either control alone fails closed").
  if (v.startsWith("/")) {
    const probe = Array.from(v)
      .filter((c) => !URL_STRIPPED_WS.has(c.charCodeAt(0)))
      .join("");
    if (probe[1] === "/" || probe[1] === "\\") return null;
  }
  if (v.startsWith("https://") || v.startsWith("/") || v.startsWith("#"))
    return v;
  return null; // javascript:/data:/http:/unknown scheme → refused
}

// BACKLOG-0427 — the render mirror of core/href.py `safe_inline_href`, for a PROSE run only
// (renderInline below): safeHref, plus ONE plain mailto: address under the shared mail rule
// (lib/section/mailto.ts). Every other emitter here (CTA, figure, feeds) keeps safeHref, so a
// mailto: that reached one of them still renders no link. isOffSite is false for a mailto:,
// so it takes the same-tab branch: a plain <a href="mailto:…">, no target, no rel.
export function safeInlineHref(href: string): string | null {
  const v = asciiTrim(href);
  if (claimsMailto(v)) return isPlainMailto(v) ? v : null;
  return safeHref(href);
}

// BLOCKS-08 AC-1/AC-2: an OFF-SITE citation is the way an author links externally —
// an absolute `https://` URL. The only accepted absolute scheme is https (safeHref),
// so "off-site" ⇔ the vetted value begins with `https://`; a `/…` or `#…` link is
// internal navigation and stays same-tab. We do not need to know our own domain — the
// href SHAPE alone decides (an author linking their own site as an absolute https URL
// getting a new tab is an acceptable edge, per the spec's technical note).
// EXPORTED alongside `safeHref`, which the feed renderers already import from here. The
// two are one policy — what is a permitted destination, and which destinations leave the
// site — and the feeds had drifted from it: the events card emitted a bare `rel="noopener"`
// with no `target`, and the reviews card `rel="noopener nofollow"`, while every renderer
// that went through this module got `target="_blank" rel="noopener noreferrer"`. Three call
// sites is the Rule of Three, and a second copy of `startsWith("https://")` would not fail
// when the rule changed — it would just stop being one rule.
export function isOffSite(safeValue: string): boolean {
  return safeValue.startsWith("https://");
}

// `esc` (imported above from lib/html-escape) is the single escaping primitive for
// ALL author text in this module (AC-3). It escapes the five characters special in
// element content and quoted attribute values; the `&`-first order is preserved in
// the shared definition.

// media_id → same-origin serve URL. Shared with gallery/blockquote/pillar-card
// renderers (`media-url.ts`) — one definition, extracted at ALBUM-03 (PQ-4). The id
// was shape-bounded at the edge (schemas/blocks MAX_MEDIA_ID_LEN); we still escape
// the emitted attribute value so it cannot break out of src="…".

// Responsive float widths — a subset of the backend's ALLOWED_VARIANT_WIDTHS
// (core/images.py = 300/400/600/900; BLOCKS-06 / §9). A Section float draws at 300 or
// 400 (phone full content + tablet) or 600 (desktop author choice — FloatControls
// offers all three, section-model.FLOAT_WIDTHS); 600 also serves as the ×2/retina
// source for a 300 slot, and 900 for a ~450 slot on a 2× screen — NEVER the original at
// full size in the float band (AC-8). The serve route downscales-only (never upscales)
// and caps at the source width, so a non-allowlisted ?w= can never be fetched. Mirrors
// gallery-render.THUMB_WIDTHS — one rendition vocabulary, not a second hand-rolled set.
const FLOAT_SRCSET_WIDTHS = [300, 400, 600, 900] as const;

// Render one inline run: escaped text, optionally wrapped in <a> (safe href) and/or the
// marks <strong>/<em>. The wrapping order is FIXED — <a> outermost, then <strong>, then
// <em> innermost — so a run that is bold, italic and linked is a single anchor carrying
// emphasised bold text, and the same run always emits byte-identical markup (Jony §3: a
// run may be both bold and linked; italic joined the vocabulary 2026-08-01).
function renderInline(
  run: RichInline,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
  /** BACKLOG-0376 — a table cell's runs may carry the cell-only `label` mark. Off everywhere
   *  else, so a stray `label` on a paragraph run (the schema 422s one) never becomes markup. */
  cellMarks = false,
): string {
  // BLOCKS-10: a citation-reference atom renders as a superscript `[n]` that links DOWN
  // to its source (`#cite-{cid}`). The number is DERIVED from the citation's 1-based order
  // in the Citations block (passed in via `citeNumbers`), never stored — a reorder
  // renumbers with no edit. A DANGLING reference (no such citation on the page) drops the
  // marker entirely (honest: no `[n]` pointing nowhere). The FIRST `<sup>` for a given cid
  // carries the back-link anchor `id="cite-ref-{cid}"` (the Citations ↩ jumps here); later
  // references to the same cid omit the id so the page has exactly one (valid HTML).
  if ((run as CiteInline).type === "cite") {
    const cid = (run as CiteInline).cite_id;
    const n = citeNumbers?.get(cid);
    if (n === undefined) return ""; // dangling → drop the marker
    // The cid is slug-shaped (`[a-z0-9-]`) but esc()'d anyway (same fail-closed
    // discipline as every emitted attribute; defense-in-depth).
    const safeCid = esc(cid);
    const firstRef = !seenCiteRefs || !seenCiteRefs.has(cid);
    if (seenCiteRefs) seenCiteRefs.add(cid);
    const idAttr = firstRef ? ` id="cite-ref-${safeCid}"` : "";
    return `<sup class="tlr-cite-ref"${idAttr}><a href="#cite-${safeCid}">[${n}]</a></sup>`;
  }
  const inline = run as Inline;
  let out = esc(inline.text); // AC-3: author text is escaped DOM text, never markup.
  const marks = Array.isArray(inline.marks) ? inline.marks : [];
  if (marks.includes("em")) {
    // <em> is semantic emphasis (John, 2026-08-01), not an <i> and not a styled <span>.
    // Applied BEFORE <strong> so a run carrying both emits <strong><em>text</em></strong> —
    // a fixed nesting order, so the same run always produces byte-identical markup
    // regardless of the order the author pressed the two buttons.
    out = `<em>${out}</em>`;
  }
  if (marks.includes("strong")) {
    // <strong> is semantic weight (AC-5), not a styled <span>.
    out = `<strong>${out}</strong>`;
  }
  if (inline.href) {
    const href = safeInlineHref(inline.href); // BACKLOG-0427: the prose rule (+ one mailto:)
    // AC-4: emit only a vetted href, and escape it so a hostile-shaped value
    // (quote/space/'>') stays inside the attribute boundary — no breakout, no
    // injected second attribute. An unsafe/garbage href fails closed: we render
    // the run's text WITHOUT a link rather than emit a dangerous <a> (honest:
    // the text survives, the unsafe link is dropped — never a half-broken anchor).
    if (href) {
      const safe = esc(href);
      // AC-1/AC-2: an off-site `https://` citation opens in a NEW TAB with the
      // tab-nabbing guard `rel="noopener noreferrer"` (the new window cannot reach
      // back through `window.opener`, and the Referer is dropped). A `/…`/`#…`
      // internal link stays same-tab with NO target/rel — internal navigation is not
      // a citation. The `target`/`rel` are FIXED string literals (no author value
      // reaches them); only the href shape selects which form. No `nofollow`/`ugc`
      // (AC-9, Madi): an admin-authored citation vouches for its source, so the link
      // passes ranking equity by default.
      // `tlr-prose-link` (BACKLOG-0060, ADR-0100): the RENDERER names an authored prose
      // link, so the stylesheet can give it a second signal beyond colour (WCAG 1.4.1)
      // without touching the chrome links that carry their own classes — nav, wordmark,
      // feed CTAs, citation refs, TOC, footer. A fixed literal; no author value reaches it.
      // A mailto: (BACKLOG-0427) is not off-site: it opens the visitor's mail client, and a
      // new tab would only leave a blank one behind. isOffSite is https-only, so it lands here
      // in the plain form.
      out = isOffSite(href)
        ? `<a class="tlr-prose-link" href="${safe}" target="_blank" rel="noopener noreferrer">${out}</a>`
        : `<a class="tlr-prose-link" href="${safe}">${out}</a>`;
    }
  }
  if (cellMarks && (marks as string[]).includes("label")) {
    // BACKLOG-0376 — a cell's label: a terse category term ("Ingest") on its own line in the
    // caption-label voice. OUTERMOST, so a bold or linked label is still one unit on one line.
    // A fixed class literal; the words stay escaped text in the cell, never a pseudo-element.
    out = `<span class="tlr-cell-label">${out}</span>`;
  }
  return out;
}

// A PARAGRAPH's inline runs concatenated in source order — the rich vocabulary
// (escaped text, optional <strong>, optional safe <a>). An empty `inlines` list is a
// legal empty line (OQ-3) — it renders an empty (but present) element. Exported so the
// FAQ answer renderer (BLOCKS-09) reuses the SAME escaped rich-inline emission rather than
// re-deriving it (PQ-4).
export function renderInlines(
  inlines: RichInline[] | undefined,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
  /** BACKLOG-0376 — true for a table cell only: admits the `label` mark. */
  cellMarks = false,
): string {
  if (!Array.isArray(inlines)) return "";
  return inlines
    .map((run) => renderInline(run, citeNumbers, seenCiteRefs, cellMarks))
    .join("");
}

// A HEADING's inline runs — TEXT ONLY (BLOCKS-08 AC-5). A heading is a navigational
// label, never a place for a bold run or a citation link. Pete's `PlainInline` type
// carries no `marks`/`href` field, so a heading literally cannot REPRESENT formatting;
// this renderer emits a heading as plain escaped text REGARDLESS — never a <strong>,
// never an <a> — so even a stray mark/href that slipped a hand-edited payload past the
// edge cannot become markup here (defense-in-depth, the renderer fails closed).
function renderPlainInlines(inlines: { text: string }[] | undefined): string {
  if (!Array.isArray(inlines)) return "";
  return inlines.map((i) => esc(i.text)).join("");
}

// h2/h3/p → the matching real element (AC-5: real <h2>/<h3>, never a <div role>).
// The tag is one of three FIXED LITERALS chosen by the renderer per NAMED SLOT
// (headline→h2, subheading→h3, paragraph→p) — author data never selects or becomes a
// tag, and no <h1> is ever emitted (the page owns it). The node's own `type` is an
// optional, defaulted discriminator on the wire; the slot is the authority, so we pass
// the tag explicitly (and avoid trusting a possibly-omitted `type`). A heading (h2/h3)
// renders text-only runs (AC-5); only a paragraph (p) carries the rich inline markup.
function renderProse(
  tag: "h2" | "h3" | "p",
  node: ProseNode,
  id?: string | null,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
): string {
  // Only a paragraph carries the rich runs (and thus inline citations); a heading is
  // text-only. The cast narrows the ProseNode union field to each branch's run vocabulary.
  // BACKLOG-0512: the block's last words are tied with no-break spaces (lib/no-runts), here at render
  // and never in the stored text.
  const inner =
    tag === "p"
      ? renderInlines(
          tieRuns(node.inlines as RichInline[] | undefined),
          citeNumbers,
          seenCiteRefs,
        )
      : renderPlainInlines(tieRuns(node.inlines as { text: string }[] | undefined));
  // Never render an empty element (John, 2026-07-04): a headline/subheading/paragraph with
  // no visible text renders NOTHING — no hollow <h2>/<h3>/<p> reaches the page. This is the
  // honest-empty posture (PQ-5) the CTA/figure renders already hold, applied to prose: an
  // empty h2 on a CTA-only hero (now publishable) would be an empty AEO topic-anchor, and
  // an all-whitespace paragraph is not body. `inner` is escaped HTML; a cite-only run keeps
  // real content (its trimmed markup is non-empty), so only truly text-empty nodes drop.
  if (inner.trim().length === 0) return "";
  // BLOCKS-09: a heading (h2/h3) carries an in-page anchor id when the Table-of-Contents
  // registry assigned one (never a paragraph). The id is a slug (`[a-z0-9-]`) but esc()'d
  // anyway — defense-in-depth, the same fail-closed discipline as every other attribute.
  const idAttr = id && tag !== "p" ? ` id="${esc(id)}"` : "";
  return `<${tag}${idAttr}>${inner}</${tag}>`;
}

// A floated image inside the Section flow. `alt` is REQUIRED at the edge (no
// alt, no insert) and is escaped here (AC-3 applies to alt too). `placement` is a
// closed enum → a fixed class; `float_width` is a bounded enum → a fixed class.
// Neither author-selected value becomes markup; both are emitted as escaped class
// tokens. BLOCKS-04 owns the float reflow CSS — we render the figure WITH its
// placement/width classes; the responsive widths live there.
//
// INTRINSIC width/height (BACKLOG-0111's last producer, 2026-09-22). The figure is
// `width: 100%; height: auto` in every band (app.scss `.tlr-section-figure img`), so CSS
// fixes the WIDTH and the source's aspect decides the height — which the browser cannot
// know until the bytes land. Without the pair it reserves a zero-height box and the prose
// beside or below the figure reflows when the image arrives. With it, the box is exact at
// first paint: the `?w=` renditions preserve aspect, so the SOURCE's pair is the ratio
// (from `PageRead.media_dimensions`). Unknown dimensions emit nothing — never a guessed
// 3:2, which on a portrait would be wrong by more than the reflow it replaced (PQ-5).
function renderFigureNode(node: FigureNode, dims?: MediaDimensionMap): string {
  const base = mediaSrc(node.media_id);
  const width = coerceFloatWidth(node.float_width);
  const placement =
    node.placement === "float-left" ? "float-left" : "float-right";

  // AC-8 (B1): a responsive srcset at the BLOCKS-06 float widths (400/600 + the 900
  // ×2/retina source) — the browser picks per slot + DPR; the serve route caps at the
  // source width and never upscales, so an original-size fetch in the float band can't
  // happen. The default `src` (?w=400) is the no-JS/older-browser fallback — itself a
  // rendition, NEVER the bare original (every <img src> here carries ?w=).
  const srcset = FLOAT_SRCSET_WIDTHS.map((w) => `${base}?w=${w} ${w}w`).join(
    ", ",
  );

  // `sizes` mirrors the §9 composition so the browser fetches the right rendition per
  // band: phone (<600) → the float is full-width = the 400 content (clamped ≤ viewport,
  // so ~92vw on a sub-440 phone); tablet (600–900) → 400; desktop (>900) → the author's
  // float_width. This is the markup half of the responsive composition; the CSS
  // (app.scss + section-editor.scss) sets the drawn geometry, this tells the picker
  // what to fetch.
  const sizes = `${MQ_COMPOSE_PHONE} 92vw, ${MQ_COMPOSE_BELOW_DESKTOP} 400px, ${width}px`;

  const img =
    `<img class="tlr-section-figure-image" src="${esc(base)}?w=${width}" ` +
    `srcset="${esc(srcset)}" sizes="${esc(sizes)}" ` +
    intrinsicSizeAttrs(node.media_id, dims) +
    `alt="${esc(node.alt)}" loading="lazy" />`;
  // BACKLOG-0372 — a float keeps its caption: under the picture, at the float's width, in the one
  // caption voice (app.scss joins `.tlr-section-figure-caption` to `.tlr-image-caption`). Escaped
  // DOM text; blank → no <figcaption> at all (PQ-5).
  const caption = (node.caption ?? "").trim();
  const figcaption = caption
    ? `<figcaption class="tlr-section-figure-caption">${esc(caption)}</figcaption>`
    : "";
  return (
    `<figure class="tlr-section-figure tlr-${placement}" data-float-width="${width}">` +
    img +
    figcaption +
    `</figure>`
  );
}

// A CTA content node → a centred brand-primary button (ADR-0030 §CTA). SAME security as an
// inline link: the label is `esc()`'d (escaped DOM text, never markup) and the href is
// `safeHref()`'d (the ONE allow-list — https:// or site-relative; javascript:/data: fail
// closed). Honest-empty (PQ-5): a CTA missing a label OR a safe destination renders NOTHING
// (no dead button on a public page). Off-site targets get the fixed noopener rel literals,
// exactly like the inline-link render — no author value reaches target/rel.
//
// THE LISTEN PILL (BACKLOG-0310). When the section is a page's listen row (`listen` — the lead
// Section of a page an installed module asked for one, see renderSection) and the href's HOST
// is a known platform, the same button gains `tlr-cta-listen` + `data-platform` and leads with
// the platform's icon. The platform is a closed enum from `platformOf` and the icon is a
// literal from lib/listen-platforms — no author value reaches either; the label and href take
// the SAME two primitives as every other CTA. Anything else renders exactly as it did.
function renderCta(node: Cta, listen = false): string {
  const label = (node.label ?? "").trim();
  const safe = safeHref(node.href ?? "");
  if (!label || !safe) return "";
  const relAttr = isOffSite(safe)
    ? ` target="_blank" rel="noopener noreferrer"`
    : "";
  const platform = listen ? platformOf(safe) : null;
  // ESCAPED as an attribute value (DOD-3 H-1): safeHref allows the destination, esc() keeps it
  // inside its quotes. Both branches; the plain button was open since 526805c1.
  const href = esc(safe);
  if (platform) {
    return (
      `<div class="tlr-section-cta">` +
      `<a class="tlr-cta-button tlr-cta-listen" data-platform="${platform}" href="${href}"${relAttr}>` +
      `${platformIconSvg(platform)}${esc(label)}</a>` +
      `</div>`
    );
  }
  return (
    `<div class="tlr-section-cta">` +
    `<a class="tlr-cta-button" href="${href}"${relAttr}>${esc(label)}</a>` +
    `</div>`
  );
}

// A list content node → real `<ul>`/`<li>` (John, 2026-08-01) or `<ol>`/`<li>` (BACKLOG-0340). The two tags are
// FIXED LITERALS, and the item list is the node's own `items` — author data selects
// neither tag nor structure, exactly like every other emitter here. An item's runs are the
// RICH vocabulary (a bullet may be bold/italic/linked/cited), so it reuses `renderInlines`
// — the same escaped emission a paragraph gets, not a second copy of it.
//
// Honest-empty (PQ-5), at both altitudes: an item with no visible text emits no `<li>`, and
// a list left with no items emits NOTHING — never an empty `<ul>`, which would render as a
// silent gap on the page and as an empty list to a screen reader.
function renderList(
  node: { type: "ul" | "ol"; items?: { inlines?: RichInline[] }[] },
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
): string {
  const items = (node.items ?? [])
    .map((it) => renderInlines(tieRuns(it.inlines), citeNumbers, seenCiteRefs)) // 0512: tie each item's tail
    .filter((inner) => inner.trim().length > 0)
    .map((inner) => `<li>${inner}</li>`);
  if (items.length === 0) return "";
  // The tag is the node's own `type`, narrowed to the two literals — `ol` numbers its items
  // (BACKLOG-0340), `ul` bullets them; author data never names a tag.
  const tag = node.type === "ol" ? "ol" : "ul";
  return `<${tag} class="tlr-section-list">${items.join("")}</${tag}>`;
}

/**
 * Render one Section block to a trusted, fully-escaped HTML string. Walks the bounded
 * composition (ADR-0024 + 2026-06-25 amend.) in published order: the headline (h2), the
 * floated image (if present — emitted BEFORE the body so CSS float wraps it), then the
 * ordered `content` list of interspersed `h3`/`p`/`cta`/`ul` nodes. Empty nodes never render
 * (John, 2026-07-04): a text-empty headline/subheading/paragraph and an incomplete CTA
 * each emit NOTHING, so a draft Section can render as a bare `<section>` — honest-empty
 * (PQ-5), not an error. There is NO raw-substitution path: every author value passed
 * through `esc()` or `safeHref()`.
 *
 * Reading order is the AEO win (BP-2/PQ-1): a clean `[h2]([h3][body])+` unit, skip-proof
 * by construction (content is closed to {h3, p}) — the only shape the tool can emit.
 * (BLOCKS-02 JSON-LD: each h3 opens a nested `hasPart` WebPageElement — Madi's mapping.)
 */
/**
 * The content nodes of a section, one rendered fragment per node, in order. The body of
 * `renderSection`, exported on its own (ECOM-PDP-01) so core can hand a module the lead's
 * OPENING as parts it positions — beside a photograph, behind a "More" — without the module
 * ever seeing block data or building markup (ADR-0046 §4). Same renderers, same escaping.
 */
export function renderSectionContent(
  content: SectionContentNode[],
  ids?: SectionHeadingIds,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
  /** BACKLOG-0310 — this content is a listen row: platform CTAs render as listen pills. */
  listen?: boolean,
): string[] {
  return content.map((n, idx) => {
    // A cta content node renders as a button, not prose (honest-empty when incomplete).
    if (n.type === "cta") return renderCta(n, listen);
    // A list renders as a real <ul> of <li> — a container, not a prose line.
    if (n.type === "ul" || n.type === "ol") return renderList(n, citeNumbers, seenCiteRefs);
    // ids.content is aligned index-for-index with content[] (null for paragraphs and
    // empty subheadings), so a TOC anchor lands on exactly the heading it names.
    return renderProse(
      n.type === "h3" ? "h3" : "p",
      n,
      ids?.content?.[idx] ?? null,
      citeNumbers,
      seenCiteRefs,
    );
  });
}

/** The plain text of ONE content node, for a length budget — never for rendering. */
export function sectionNodeText(n: SectionContentNode): string {
  const inlineText = (runs: unknown): string =>
    Array.isArray(runs)
      ? runs
          .map((r) =>
            r && typeof r === "object" && "text" in r
              ? String((r as { text?: unknown }).text ?? "")
              : "",
          )
          .join("")
      : "";
  const text =
    n.type === "cta"
      ? ""
      : n.type === "ul" || n.type === "ol"
        ? (n.items ?? []).map((i) => inlineText(i.inlines)).join(" ")
        : inlineText((n as { inlines?: unknown }).inlines);
  return text.replace(/\s+/g, " ").trim();
}

export function renderSection(
  block: SectionBlock,
  ids?: SectionHeadingIds,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
  /** True for the FIRST section on the page — and only there. Carries the drop cap (below).
   *  The caller decides, because "first" is a page-level fact a section cannot see. */
  lead?: boolean,
  /** The page's `media_dimensions` sidecar, so the figure can reserve its box (0111). */
  dims?: MediaDimensionMap,
  /** BACKLOG-0310 — the page asked for a LISTEN ROW (an installed module's `leadListenRow`,
   *  the blog's posts). Only the lead section acts on it: it is marked `tlr-listen-row` and
   *  its platform CTAs render as listen pills. A page-level fact, decided by the caller. */
  listenRow?: boolean,
): string {
  const listen = Boolean(lead && listenRow);
  const parts: string[] = [];
  // BACKLOG-0421 — the eyebrow, a context line IMMEDIATELY before the h2. A <p>, not a heading,
  // so the outline stays skip-proof; esc()'d plain text in a fixed class literal. Blank → none.
  const eyebrow = (block.eyebrow ?? "").trim();
  // A <div>, not a <p> (lane review on johnhiemstra.com, 2026-10-16): site CSS keys off a Section's
  // first paragraph (jh.com drop-caps `.tlr-section > p:first-of-type`), and an eyebrow must not
  // become that paragraph. Adding one never changes which <p> is first.
  if (eyebrow) parts.push(`<div class="tlr-section-eyebrow">${esc(eyebrow)}</div>`);
  // Headings never cite (renderPlainInlines) — only the body paragraphs thread the
  // citation resolver + the page-wide first-occurrence set (BLOCKS-10).
  if (block.headline)
    parts.push(renderProse("h2", block.headline, ids?.headline ?? null));
  if (block.image) parts.push(renderFigureNode(block.image, dims));
  parts.push(
    ...renderSectionContent(
      block.content ?? [],
      ids,
      citeNumbers,
      seenCiteRefs,
      listen,
    ),
  );
  // Mark image-bearing Sections so the PAGE can decide its column width without a nested
  // :has() (CSS forbids :has() inside :has()). A page with any text-only section — one
  // WITHOUT this modifier — binds to the reading measure (app.scss). (John, 2026-06-27)
  //
  // `tlr-layout-wide` TOO, not just the modifier (John, 2026-08-13) — `--has-image` only ever
  // EXEMPTED this section from the narrowing rule; it never actually OPENED the column back
  // up. A page mixing an image section with a text-only one (Bloom's real home page: "About
  // Dr. Fisher" has a photo, "How we can help" doesn't) stayed narrow regardless, because the
  // narrowing `:has(.tlr-section:not(.tlr-section--has-image))` rule only cares whether a
  // text-only section EXISTS anywhere, not whether an image section also does. `.tlr-layout-
  // wide` is the class that positively re-opens the page (app.scss's `:has(.tlr-layout-wide)`
  // rule, built 2026-08-03) — an image-bearing Section needs it for the SAME reason the ecom
  // product fold does; it was only ever wired for that one caller. The text-only section still
  // self-constrains to the reading measure once the page opens (app.scss's paired rule) — an
  // image section doesn't drag prose wider than it should read.
  //
  // `--lead` marks the page's FIRST section so CSS can set its opening character as a drop
  // cap. A render-time class, not a positional selector: `:first-of-type` matches by ELEMENT
  // type, so it cannot mean "the first section-classed element" when a gallery or an image
  // block precedes it. Same reason `--has-image` exists (John, 2026-06-27).
  const cls =
    (block.image
      ? "tlr-section tlr-section--has-image tlr-layout-wide"
      : "tlr-section") +
    (lead ? " tlr-section--lead" : "") +
    // The listen row (BACKLOG-0310): the class the row composition keys on — the SAME class the
    // editor puts on the lead section it draws, so one rule lays out both (blog-post.scss).
    (listen ? " tlr-listen-row" : "") +
    // `keep_narrow` (John, 2026-08-14) only means anything on a has-image Section — a
    // text-only Section already narrows unconditionally when the page opens wide, so
    // there is nothing for the flag to opt this one back into.
    (block.image && block.keep_narrow ? " tlr-section--keep-narrow" : "");
  // BACKLOG-0416 — an author anchor on a Section with an empty headline lands on the wrapper.
  const idAttr = ids?.section ? ` id="${esc(ids.section)}"` : "";
  return `<section class="${cls}"${idAttr}>${parts.join("")}</section>`;
}
