// The Section editor's IMPERATIVE node projection, moved out of SectionEditor.tsx unchanged
// (BACKLOG-0233: the editor was past its length baseline after 0376's cell label). DOM-only, no
// React, the same posture as caret.ts: the model is the truth, and this writes one line's
// runs into its contentEditable element when, and only when, they differ.

import {
  type CiteInline,
  type Inline,
  type ProseNode,
  type RichInline,
  nodeText,
} from "../../lib/section/section-model";

// IMPERATIVE node projection (the contentEditable-desync fix, unchanged): React must
// NOT own a contentEditable's children, so each element renders with NO React children
// and a layout effect writes its DOM from the model after every commit. `data-href`
// keeps a linked run legible while authoring (the public render owns the real <a>).
function buildNodeDom(node: ProseNode): DocumentFragment {
  const frag = document.createDocumentFragment();
  // A heading's runs are `PlainInline` (no marks/href); a paragraph's are rich `RichInline`
  // (a text run OR a BLOCKS-10 cite atom). We read every run as the rich union — a heading
  // run simply has no strong/href/cite, so it falls through to a plain text node (AC-5: a
  // heading cannot carry formatting, and this editor projection never invents one for it).
  for (const run of (node.inlines ?? []) as RichInline[]) {
    // BLOCKS-10: a citation-reference atom projects as a NON-EDITABLE <sup> carrying a
    // single zero-width space — so caret.ts (which counts text-node length) counts it as
    // exactly ONE offset. The ZWSP is the caret placeholder, never shown; a sibling
    // styling step surfaces the visible number from `data-cite-id` via CSS.
    if ((run as CiteInline).type === "cite") {
      const sup = document.createElement("sup");
      sup.className = "tlr-sec-cite";
      sup.setAttribute("contenteditable", "false");
      sup.setAttribute("data-cite-id", (run as CiteInline).cite_id);
      sup.textContent = "\u200B";
      frag.appendChild(sup);
      continue;
    }
    const inl = run as Inline;
    let el: Node = document.createTextNode(inl.text);
    // Same nesting order as the public renderer (<strong> outside <em>) so what the author
    // sees while writing is the element structure the page will carry.
    if (inl.marks?.includes("em")) {
      const em = document.createElement("em");
      em.appendChild(el);
      el = em;
    }
    if (inl.marks?.includes("strong")) {
      const strong = document.createElement("strong");
      strong.appendChild(el);
      el = strong;
    }
    if (inl.href) {
      const span = document.createElement("span");
      span.className = "tlr-sec-link";
      span.setAttribute("data-href", inl.href);
      span.appendChild(el);
      el = span;
    }
    // BACKLOG-0376 — a table cell's label, outermost as on the page (content-table-render), so
    // the author sees the label line the reader will.
    if ((inl.marks as readonly string[] | undefined)?.includes("label")) {
      const label = document.createElement("span");
      label.className = "tlr-cell-label";
      label.appendChild(el);
      el = label;
    }
    frag.appendChild(el);
  }
  return frag;
}

// A compact signature of a node's mark/href/cite structure, so syncNodeDom can tell a
// pure-text match from one that also needs the <strong>/link/cite wrappers rebuilt.
function markSignature(node: ProseNode): string {
  // Read runs as the rich union (a heading's PlainInline runs have undefined marks/href,
  // so they contribute only their text length). A cite atom contributes `c{cid}` so an
  // inserted/removed/changed citation re-syncs the projected DOM (BLOCKS-10).
  return ((node.inlines ?? []) as RichInline[])
    .map((r) =>
      (r as CiteInline).type === "cite"
        ? `c${(r as CiteInline).cite_id}`
        : `${(r as Inline).text.length}${(r as Inline).marks?.includes("strong") ? "b" : ""}${(r as Inline).marks?.includes("em") ? "i" : ""}${((r as Inline).marks as readonly string[] | undefined)?.includes("label") ? "l" : ""}${(r as Inline).href ? "@" + (r as Inline).href : ""}`,
    )
    .join("|");
}

/** Sync an element's contentEditable DOM to its model node, only when they differ. */
export function syncNodeDom(el: HTMLElement, node: ProseNode): boolean {
  const want = nodeText(node);
  if (el.textContent === want && el.dataset.synced === markSignature(node)) {
    return false;
  }
  el.replaceChildren(buildNodeDom(node));
  el.dataset.synced = markSignature(node);
  return true;
}
