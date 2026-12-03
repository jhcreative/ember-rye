import type { components } from "../api/types.gen";

// CodeBlock model (John, 2026-07-03) — a single raw-code block (HTML/SCSS/JS), the
// per-block continuation of the page's Code mode (ADR-0005 trust model). The backend
// shape + public render already exist; this is the editor-side handle.
export type CodeBlock = components["schemas"]["CodeBlock"];

// ── The starter (BACKLOG-0437, John 2026-10-17) ─────────────────────────────────────────────
//
// A new Code block opens with scaffolding rather than three blank buffers (the `emptyCodeBlock`
// it replaces): a container, a rule for it, and a script that runs for each copy of it. The
// class is NUMBERED per page because a Code block's SCSS is scoped to the PAGE (ADR-0005), not to
// the block: two blocks both styling `.myFeatureBlock` would style each other. `feature-N` is the
// collision fix until a real per-block wrapper exists. The JS needs no wrapper of its own: each
// block's script already runs in its own function (0424); the starter hands it each `.feature-N`.

/** Where the caret lands in a new block: the blank, indented line inside the HTML container. */
export const STARTER_CARET = { key: "html", lineNumber: 2, column: 3 } as const;

export function starterCodeBlock(n: number): CodeBlock {
  const name = `feature-${n}`;
  return {
    type: "code",
    html: `<div class="${name}">\n  \n</div>`,
    scss: `.${name} {\n  \n}`,
    js: `document.querySelectorAll(".${name}").forEach((block) => {\n  \n});`,
  };
}

const FEATURE_N = /\bfeature-(\d+)\b/g;

/**
 * The next free `feature-N` on a page: one past the highest N any Code block's HTML, SCSS or JS
 * mentions, or 1 when none does. A deleted block frees nothing it took; a renamed class no
 * longer counts. Never reuses a number still written anywhere on the page.
 */
export function nextFeatureNumber(blocks: readonly { type: string }[]): number {
  let max = 0;
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.type !== "code") continue;
    const c = b as CodeBlock;
    for (const text of [c.html, c.scss, c.js]) {
      for (const m of (text ?? "").matchAll(FEATURE_N)) max = Math.max(max, Number(m[1]));
    }
  }
  return max + 1;
}

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, "");

/** Whether all three buffers are still exactly a starter (whitespace aside): nothing was written. */
export function isUntouchedStarter(block: CodeBlock): boolean {
  const m = /class="feature-(\d+)"/.exec(block.html ?? "");
  if (!m) return false;
  const starter = starterCodeBlock(Number(m[1]));
  return (
    squash(block.html) === squash(starter.html) &&
    squash(block.scss) === squash(starter.scss) &&
    squash(block.js) === squash(starter.js)
  );
}

/** PQ-21 (AC-5): a block still equal to its starter is held back at save, like an empty block. */
export function codeBlockHeldBackReason(block: CodeBlock): string | null {
  return isUntouchedStarter(block) ? "Not saved yet — add your code to the starter." : null;
}
