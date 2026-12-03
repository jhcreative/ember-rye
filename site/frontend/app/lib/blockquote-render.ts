// Blockquote render (BLOCKS-11). Emits the semantic HTML5 quote pattern from a
// BlockquoteBlock: `<figure class="tlr-quote"><blockquote cite="…">…</blockquote>
// <figcaption>— Name, <cite>Source</cite></figcaption></figure>`.
//
// SECURITY — same airtight posture as section-render (AC-4/AC-5): every author value is
// `esc()`-escaped (no raw path — v1 has no html-kind field), and `source_url` goes through
// the SAME edge allow-list mirror (`safeHref`) the Section renderer and feed emitter use
// (PQ-4 — one definition). An unsafe link fails closed: it never becomes an `<a>` or a
// `cite` attribute. An off-site `https://` source link opens in a new tab with the
// tab-nabbing guard (BLOCKS-08 AC-1/AC-2); an internal `/…`/`#…` link stays same-tab.

import type { components } from "./api/types.gen";
import { escapeHtml as esc } from "./html-escape";
import { QUOTE_TIE_CAP, tieTail } from "./no-runts";
import { responsiveSrc } from "./media-url";
import { safeHref } from "./section-render";

type BlockquoteBlock = components["schemas"]["BlockquoteBlock"];

// media_id → a real rendition (GUARD-01, BACKLOG-0082's shape): this backdrop used to be
// the bare original via `mediaSrc` — a card-sized `object-fit: cover` background paying
// for a full-resolution upload every time. `responsiveSrc`'s plain `?w=` path is the same
// fix BACKLOG-0082 made for the events rail, at 900 — the widest width this card's
// `$tlr-measure`-bound box can ever need at 1x. We still escape the emitted attribute so
// it cannot break out of src="…".

export function renderBlockquote(block: BlockquoteBlock): string {
  const quote = (block.quote ?? "").trim();
  // Honest-empty (PQ-5): a blockquote with no quote text renders nothing. The editor prunes
  // it at the save boundary (dropIncompleteOuterBlocks); this is the render-side backstop,
  // matching every other block's honest-empty posture.
  if (quote === "") return "";

  const attribution = (block.attribution ?? "").trim();
  const source = (block.source ?? "").trim();
  // Vetted source URL (or null). A blank/unsafe value → null → no cite attr, no link.
  const safe = block.source_url ? safeHref(block.source_url) : null;

  // cite="" on <blockquote> carries the vetted source URL (HTML5); omitted if unsafe/absent.
  const citeAttr = safe ? ` cite="${esc(safe)}"` : "";

  // The <cite> element marks the SOURCE/work — not the person. When a safe link is present
  // it wraps the source text; the off-site https form gets target/rel (BLOCKS-08).
  let citeInner = "";
  if (source) {
    const citeText = `<cite>${esc(source)}</cite>`;
    if (safe) {
      citeInner = safe.startsWith("https://")
        ? `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${citeText}</a>`
        : `<a href="${esc(safe)}">${citeText}</a>`;
    } else {
      citeInner = citeText;
    }
  }

  // The attribution row (<figcaption>) is present ONLY when a name and/or a source is set —
  // an anonymous pull-quote is just the <blockquote> (AC-3). A safe source_url with no
  // source text is still exposed via the blockquote `cite` attribute above (no visible link
  // without text to wrap).
  let figcaption = "";
  if (attribution || source) {
    const parts: string[] = [];
    if (attribution) parts.push(esc(attribution));
    if (citeInner) parts.push(citeInner);
    // No leading dash (BACKLOG-0553, PQ-34: no UI dashes; Jony's sign-off walk, 2026-12-02). The
    // row's place under the quote and its smaller body voice already say "who said it".
    figcaption = `<figcaption class="tlr-quote-cite">${parts.join(", ")}</figcaption>`;
  }

  // Optional background treatment (BLOCKS-11, John 2026-07-15): `data-bg` selects the CSS
  // preset (plain | primary | image). For `image`, emit a decorative backdrop <img> (empty
  // alt — the quote is the content) under the brand-primary scrim the CSS lays over it; the
  // on-brand text colour comes from the CSS, not here. `background` is a validated enum, so
  // the attribute value is not author free-text.
  const bg = block.background ?? "plain";
  const mediaId = (block.background_media_id ?? "").trim();
  const backdrop =
    bg === "image" && mediaId
      ? `<img class="tlr-quote-bg-img" src="${esc(responsiveSrc(mediaId, 900))}" alt="" loading="lazy" decoding="async" />`
      : "";

  return (
    `<figure class="tlr-quote" data-bg="${bg}">` +
    backdrop +
    `<div class="tlr-quote-inner">` +
    `<blockquote class="tlr-quote-text"${citeAttr}>${esc(tieTail(quote, QUOTE_TIE_CAP))}</blockquote>` +
    figcaption +
    `</div>` +
    `</figure>`
  );
}
