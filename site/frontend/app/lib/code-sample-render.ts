// Code-sample render (BACKLOG-0417). A CodeSampleBlock → `<figure><pre><code>`.
//
// SECURITY — the block's whole job is to SHOW text that looks like markup, so the one rule is
// that none of it is ever parsed as markup: `code`, `language` and `caption` each pass through
// `escapeHtml` exactly once, into element content or a double-quoted attribute. A `</pre>` or a
// `<script>` in a sample is the characters `&lt;/pre&gt;` and `&lt;script&gt;`, a text node in
// the source and in the DOM. No syntax-highlighting JS (out of scope), so nothing re-reads the
// text either. The schema refuses unknown fields, so there is no raw field to forget.
//
// WHITESPACE IS THE CONTENT: the code is emitted verbatim, with nothing between `<pre ...>` and
// `<code>` — the HTML parser drops a newline that directly follows a `<pre>` start tag, and a
// sample's first blank line is the author's.
//
// ACCESSIBILITY: a long line scrolls inside the `<pre>` (AC-3), so the `<pre>` is a scrollable
// region a keyboard must be able to reach (axe `scrollable-region-focusable`): `tabindex="0"`,
// and `role="region"` with a name, the W3C pattern for a focusable scroller. The name is the
// caption, else the language, else "Code sample". A role is required for the name: a bare
// `<pre>` is generic, and `aria-label` is prohibited on a generic.
//
// Honest-empty (PQ-5): a sample with no visible code renders nothing.

import type { components } from "./api/types.gen";
import { escapeHtml as esc } from "./html-escape";

type CodeSampleBlock = components["schemas"]["CodeSampleBlock"];

/** The scrollable sample's accessible name: caption, else "<language> code sample", else
 *  "Code sample". Exported for the Workbench preview, which names its copy the same way. */
export function codeSampleName(block: Pick<CodeSampleBlock, "language" | "caption">): string {
  const caption = (block.caption ?? "").trim();
  if (caption) return caption;
  const language = (block.language ?? "").trim();
  return language ? `${language} code sample` : "Code sample";
}

export function renderCodeSample(block: CodeSampleBlock): string {
  const code = block.code ?? "";
  if (!code.trim()) return "";
  const language = (block.language ?? "").trim();
  const caption = (block.caption ?? "").trim();
  return (
    `<figure class="tlr-code-sample">` +
    (language ? `<span class="tlr-code-sample-lang">${esc(language)}</span>` : "") +
    `<pre class="tlr-code-sample-pre" tabindex="0" role="region" aria-label="${esc(codeSampleName(block))}">` +
    `<code>${esc(code)}</code></pre>` +
    (caption ? `<figcaption class="tlr-code-sample-caption">${esc(caption)}</figcaption>` : "") +
    `</figure>`
  );
}
