// The add-panel's block choices and the empty block each leaf creates — split out of
// BlockStack.tsx on its seam (BACKLOG-0340) when the content table and callout joined the list.
//
// PQ-27: four tabs, none over five (BACKLOG-0349, John's groups, 2026-10-22). `block-tabs.test.ts`
// fails on a tab past five, and on a choice in no tab.

import { moduleRegistry } from "../../modules";
import { newSectionBlock } from "./block-stack";
import { emptyTagsBlock } from "./tags-block";
import { emptyTocBlock } from "./toc-block";
import { emptyFaqBlock } from "./faq-block";
import { emptyCitationsBlock } from "./citations-block";
import { emptyBlockquoteBlock } from "./blockquote";
import { emptySignupBlock } from "./signup";
import { emptyVideoBlock } from "./video";
import { emptyVideoGalleryBlock } from "./video-gallery";
import { nextFeatureNumber, starterCodeBlock } from "./code-block";
import { emptyTableBlock } from "./table-block";
import { emptyCodeSampleBlock } from "./code-sample";
import { emptySmallprintBlock } from "./smallprint";
import { emptyFactsBlock } from "./facts-block";

// The block types the add-panel offers (John, 2026-07-01), grouped in BLOCK_TABS below. A
// LEAF block creates-and-closes on one click; Image and Feed carry a SECONDARY pick
// ("which gallery?" / "which feed?") — a second step in the same panel. `hint` is the
// one-line "what is this" shown under each label.
export type BlockChoice = {
  type: string;
  label: string;
  hint: string;
  secondary?: "image" | "feed" | "panel" | "video";
  /** Offer this block only when some installed module declares this capability (ECOM-FRESH-M1b).
   *  Core asks the registry rather than naming a module (ADR-0047), so the choice disappears on a
   *  brochure install instead of offering a control that cannot work. */
  requiresCapability?: string;
};
// The capabilities the installed modules provide, collapsed once (ECOM-FRESH-M1b). The registry is
// a build-time constant — a module is vendored at scaffold time or not at all — so this is computed
// at module scope rather than on every render.
const INSTALLED_CAPABILITIES = new Set(
  Object.values(moduleRegistry).flatMap((entry) => entry.capabilities ?? []),
);

export const BLOCK_CHOICES: BlockChoice[] = [
  { type: "section", label: "Section", hint: "A headline, text, and an optional floated image." },
  // BACKLOG-0340 — the two content-composition blocks sit beside Section: they are prose too.
  { type: "table", label: "Table", hint: "A captioned table whose cells can cite sources." },
  // Callout left the picker (John, 2026-10-22: "lets remove 'Callout'"). Existing Callouts render,
  // edit and save as before; its factory stays below.
  { type: "image", label: "Image or Gallery", hint: "A single image, or one of your galleries.", secondary: "image" },
  { type: "media", label: "Feed", hint: "A live feed of recent posts.", secondary: "feed" },
  // BACKLOG-0078 — the same feed, opened by a button instead of laid out in the stack. Listed
  // next to Feed because that is the choice being made: not WHICH data, but whether it sits on
  // the page or waits behind a click.
  {
    type: "panel",
    // "CTA Stay" pairs with the Section editor's "+ CTA Go" (John, 2026-08-12). Both are
    // calls to action; the distinction that matters to an author is whether the reader
    // LEAVES. No "+" prefix here because no entry in this list carries one — the "+Panel"
    // button that opened it is the add affordance, and repeating the plus inside would read
    // as a second one.
    label: "CTA Stay",
    hint: "A button that opens one of your feeds in a side panel, so the reader stays here.",
    secondary: "panel",
  },
  { type: "tags", label: "Tags", hint: "Chips linking to this page's tags." },
  { type: "toc", label: "Table of Contents", hint: "Auto-links your section headings." },
  { type: "faq", label: "FAQ", hint: "Collapsible questions and answers." },
  { type: "citations", label: "Citations", hint: "A numbered list of sources." },
  // BACKLOG-0506 — in Citations' place on the Text tab (John, 2026-11-23: "Move citations panel
  // to Media, add Facts to Text."). Citations moved to Media; neither tab passes five (PQ-27).
  { type: "facts", label: "Facts", hint: "Label and value rows: a size, a date, a place." },
  { type: "blockquote", label: "Blockquote", hint: "A featured quote with optional attribution." },
  // BACKLOG-0414 — after Blockquote: its other place is right under a quote (ST-10's small
  // print outside the quote marks), and at the end of a post. A sixteenth row (0349 regroups).
  { type: "smallprint", label: "Small print", hint: "One line of fine print: a disclaimer, a credit, terms." },
  // BACKLOG-0393 — the video gallery is found HERE, as Image's gallery is found under "Image or
  // Gallery": one row, a second step (Single video / Video gallery). A new root row would have made
  // this list fifteen; 0349 owns the regrouping, so this work adds no row to it.
  {
    type: "video",
    label: "Video or Gallery",
    hint: "A single YouTube video, or a strip of them. Loaded only on play.",
    secondary: "video",
  },
  // Offered ONLY when an installed module can actually accept a signup (see requiresCapability):
  // a form with nothing behind it is a form that goes nowhere, and offering it would be a lie.
  {
    type: "signup",
    label: "Signup",
    hint: "Collect an email address and send it to your email provider.",
    requiresCapability: "email-signup",
  },
  { type: "code", label: "Code", hint: "Raw HTML, SCSS, and JS for this block." },
  // BACKLOG-0417 — beside Code because an author choosing between them is choosing whether the
  // code RUNS (Code) or is SHOWN (Code sample). Code is editor-tier; a sample is open to authors
  // since v1.1.1 (John, 2026-10-17), because it only shows escaped text. 0349 owns the regrouping.
  { type: "code_sample", label: "Code sample", hint: "Show code as text, in a monospace face. Never run." },
];

// What this install actually offers. A choice gated on a capability no installed module provides is
// DROPPED, not disabled: a brochure site should not see a control it cannot use at all — a disabled
// row only invites a support question about how to enable it.
export const offeredChoices: BlockChoice[] = BLOCK_CHOICES.filter(
  (choice) => !choice.requiresCapability || INSTALLED_CAPABILITIES.has(choice.requiresCapability),
);

// The New Panel's tabs, in John's order. Each lists its choices in the order they show.
export type BlockTab = { id: string; label: string; types: readonly string[] };
export const BLOCK_TABS: readonly BlockTab[] = [
  { id: "text", label: "Text", types: ["section", "table", "facts", "blockquote", "smallprint"] },
  { id: "media", label: "Media", types: ["image", "video", "media", "citations"] },
  { id: "audience", label: "Audience", types: ["panel", "toc", "faq", "signup", "tags"] },
  { id: "code", label: "Code", types: ["code", "code_sample"] },
];

// Below editor, the raw Code block isn't offered (it runs; a sample only shows text, open to authors
// since v1.1.1). `null` is "the role read failed": a missing role must not lock an editor out of
// their own fields (viewer-role.server.ts), and the server still refuses what it must.
const AUTHOR_HIDDEN = new Set(["code"]);
export function tabChoices(tab: BlockTab, role: string | null): BlockChoice[] {
  return tab.types
    .filter((type) => role !== "author" || !AUTHOR_HIDDEN.has(type))
    .flatMap((type) => offeredChoices.filter((choice) => choice.type === type));
}

// A factory is handed the page's blocks: the Code block's starter takes the next free
// `feature-N` on the page (0437). The others ignore it.
const LEAF_FACTORIES: Record<string, (page: readonly { type: string }[]) => { type: string }> = {
  tags: emptyTagsBlock,
  toc: emptyTocBlock,
  faq: emptyFaqBlock,
  citations: emptyCitationsBlock,
  blockquote: emptyBlockquoteBlock,
  video: emptyVideoBlock,
  video_gallery: emptyVideoGalleryBlock,
  signup: emptySignupBlock,
  code: (page) => starterCodeBlock(nextFeatureNumber(page)),
  table: emptyTableBlock,
  code_sample: emptyCodeSampleBlock,
  smallprint: emptySmallprintBlock,
  facts: emptyFactsBlock, // BACKLOG-0506: on the Text tab (John, 2026-11-23)
};

/** The empty block a one-click (leaf) choice inserts; anything unlisted is a new Section. */
export function emptyLeafBlock(type: string, page: readonly { type: string }[] = []): { type: string } {
  const make = LEAF_FACTORIES[type];
  return make ? make(page) : newSectionBlock();
}
