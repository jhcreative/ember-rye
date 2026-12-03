// BACKLOG-0294 — a Workbench field hint is one short line: at most 60 characters, saying what
// the field does and nothing else (John, 2026-09-30). This walks every `tlr-admin-hint` in the
// Workbench sources, measures the text a person reads, and fails on anything longer, so the
// essays cannot creep back. Same source-scanning shape as the max-five test (workbench-nav).
//
// Not every `tlr-admin-hint` is a field hint: the class also styles empty states, loading and
// status lines, and lines that render data. Those are named in EXEMPT with the reason — never a
// silent skip. A hint whose text is entirely computed can't be measured here, so it must be
// named too; the ones that ARE field hints are measured at their source below.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { addressNote } from "./page-rename";

const MAX_HINT_CHARS = 60;

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCANNED_DIRS = ["routes", "components", "modules"];

type ExemptKind =
  | "empty-state"
  | "loading"
  | "status"
  | "error"
  | "data"
  | "measured-at-source";

interface Exempt {
  /** Path under app/. */
  file: string;
  /** A snippet of the hint element's source that identifies it. */
  snippet: string;
  kind: ExemptKind;
  reason: string;
}

// Each entry is a hint this test does not hold to the cap, and why. A stale entry (its snippet
// no longer found) fails the test, so the list cannot rot into a blanket pass.
const EXEMPT: Exempt[] = [
  // Empty states — they say why a list is empty, not what a field does (story: not in scope).
  {
    file: "components/SocialLinksEditor.tsx",
    snippet: "No social links yet",
    kind: "empty-state",
    reason: "empty list",
  },
  {
    file: "components/feeds/CustomFeedEditor.tsx",
    snippet: "No fields yet",
    kind: "empty-state",
    reason: "empty feed",
  },
  {
    file: "components/primitives/ImagePicker.tsx",
    snippet: "Your library is empty",
    kind: "empty-state",
    reason: "empty library",
  },
  {
    file: "components/section/BlockStack.tsx",
    snippet: "No galleries yet",
    kind: "empty-state",
    reason: "no galleries",
  },
  {
    file: "components/section/BlockStack.tsx",
    snippet: "then a panel trigger can open it",
    kind: "empty-state",
    reason: "no feeds",
  },
  {
    file: "components/section/BlockStack.tsx",
    snippet: "then add a Feed block",
    kind: "empty-state",
    reason: "no feeds",
  },
  {
    file: "components/section/ImageBlockEditor.tsx",
    snippet: "No galleries yet",
    kind: "empty-state",
    reason: "no galleries",
  },
  {
    file: "components/section/MediaBlockEditor.tsx",
    snippet: "No feeds yet",
    kind: "empty-state",
    reason: "no feeds",
  },
  {
    file: "components/section/PanelBlockEditor.tsx",
    snippet: "No feeds yet",
    kind: "empty-state",
    reason: "no feeds",
  },
  {
    file: "components/section/TagsBlockEditor.tsx",
    snippet: "This page has no tags yet",
    kind: "empty-state",
    reason: "no tags",
  },
  {
    file: "components/section/TocBlockEditor.tsx",
    snippet: "No Section headlines",
    kind: "empty-state",
    reason: "no headlines",
  },
  {
    file: "routes/workbench.$slug.content.tsx",
    snippet: "{share.note}",
    kind: "measured-at-source",
    reason: "the share note; share-image.test.ts holds each sentence to the cap",
  },
  {
    file: "routes/workbench.$slug.content.tsx",
    snippet: "to assign them here",
    kind: "empty-state",
    reason: "no tags",
  },

  // Status lines — a real sentence about a real state (PQ-5), shown only while it is true.
  {
    file: "components/SiteExport.tsx",
    snippet: "Collecting pages and images",
    kind: "status",
    reason: "export running",
  },
  {
    file: "components/SiteExport.tsx",
    snippet: "status.filename",
    kind: "status",
    reason: "export finished",
  },
  {
    file: "components/FeedsEditor.tsx",
    snippet: "editing.records.length",
    kind: "status",
    reason: "record count",
  },
  {
    file: "components/section/BlockStack.tsx",
    snippet: "unresolvedNotices",
    kind: "status",
    reason: "unresolved binding",
  },
  {
    file: "components/section/BlockStack.tsx",
    snippet: "moved.note",
    kind: "status",
    reason: "an insert placed above a last citations block, named (0446 AC-2)",
  },
  {
    file: "components/section/BlockStack.tsx",
    snippet: "heldBack(block)",
    kind: "status",
    reason: "held-back block (heldBackReason, or 'Changes not saved' for a saved one — 0340)",
  },
  {
    file: "components/section/VideoFields.tsx",
    snippet: "{tooLong}",
    kind: "status",
    reason: "an over-long film or video (overLengthReason, video.ts — 0393 V-1; one panel since 0432/0435)",
  },
  {
    file: "components/section/ImageBlockEditor.tsx",
    snippet: "unresolvedBindingMessage",
    kind: "status",
    reason: "unresolved binding",
  },
  {
    file: "components/section/MediaBlockEditor.tsx",
    snippet: "{unresolved}",
    kind: "status",
    reason: "unresolved binding",
  },
  {
    file: "routes/workbench.$slug.content.tsx",
    snippet: "are still saving",
    kind: "status",
    reason: "rename waits on autosave",
  },

  // Errors — the server's own words (story: not in scope).
  {
    file: "components/SiteExport.tsx",
    snippet: "status.message",
    kind: "error",
    reason: "export failure",
  },

  // Data — the line renders a stored value, not guidance.
  {
    file: "components/reviews/ReviewsTable.tsx",
    snippet: "STATUS_BADGE[open.status]",
    kind: "data",
    reason: "decision record",
  },
  {
    file: "routes/workbench.$slug.content.tsx",
    snippet: "meta.summary",
    kind: "data",
    reason: "module registry summary",
  },
  {
    file: "routes/workbench.alterations.tsx",
    snippet: "tlr-alt-summary",
    kind: "data",
    reason: "alteration summary",
  },
  {
    file: "routes/workbench.alterations.tsx",
    snippet: "result.note",
    kind: "data",
    reason: "compare result",
  },
  {
    file: "routes/workbench.audience.settings.tsx",
    snippet: "analyticsSummaryLine",
    kind: "data",
    reason: "visitor count",
  },
  {
    file: "routes/workbench.site.brand.tsx",
    snippet: "settings.icon_alt",
    kind: "data",
    reason: "stored alt text",
  },

  // Field hints whose text lives elsewhere — measured at that source, below.
  {
    file: "components/feeds/FeedFileImport.tsx",
    snippet: "{hint}",
    kind: "measured-at-source",
    reason: "*_IMPORT_HINT constants",
  },
  {
    file: "routes/workbench.$slug.content.tsx",
    snippet: "addressNoteText",
    kind: "measured-at-source",
    reason: "addressNote()",
  },
  {
    file: "components/WorkbenchSection.tsx",
    snippet: "{note}",
    kind: "measured-at-source",
    reason: "each caller's `note` prop",
  },
];

interface Hint {
  file: string;
  line: number;
  source: string;
  text: string;
}

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsxFiles(path));
    else if (name.endsWith(".tsx") && !name.includes(".test.")) out.push(path);
  }
  return out;
}

const ENTITIES: Record<string, string> = {
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  mdash: "—",
  ndash: "–",
  nbsp: " ",
  amp: "&",
  hellip: "…",
};

/** The text a person reads: JSX text plus literal `{"…"}` children; computed parts drop out. */
function staticText(jsx: string): string {
  let out = "";
  let i = 0;
  while (i < jsx.length) {
    if (jsx[i] === "{") {
      let depth = 1;
      let j = i + 1;
      while (j < jsx.length && depth > 0) {
        if (jsx[j] === "{") depth++;
        else if (jsx[j] === "}") depth--;
        j++;
      }
      const expr = jsx.slice(i + 1, j - 1).trim();
      const literal = /^(["'`])([^"'`$]*)\1$/.exec(expr);
      if (literal) out += literal[2];
      i = j;
    } else {
      out += jsx[i];
      i++;
    }
  }
  return out
    .replace(/<[^>]*>/g, "")
    .replace(/&(\w+);/g, (m, name: string) => ENTITIES[name] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

/** Every element carrying `tlr-admin-hint` in the Workbench sources, with its readable text. */
function hintsInSource(): Hint[] {
  const found: Hint[] = [];
  for (const path of SCANNED_DIRS.flatMap((d) => tsxFiles(join(APP, d)))) {
    const src = readFileSync(path, "utf8");
    const file = relative(APP, path);
    for (const m of src.matchAll(/className="[^"]*\btlr-admin-hint\b/g)) {
      const open = src.lastIndexOf("<", m.index);
      const tag = /^<(\w+)/.exec(src.slice(open))?.[1];
      const bodyStart = src.indexOf(">", m.index) + 1;
      const close = tag ? src.indexOf(`</${tag}>`, bodyStart) : -1;
      expect(close, `${file}: an unclosed tlr-admin-hint`).toBeGreaterThan(0);
      found.push({
        file,
        line: src.slice(0, m.index).split("\n").length,
        source: src.slice(open, close),
        text: staticText(src.slice(bodyStart, close)),
      });
    }
  }
  return found;
}

/** The `export const …_HINT = (<>…</>)` fragments FeedFileImport renders as its hint. */
function hintConstants(): { name: string; text: string }[] {
  const found: { name: string; text: string }[] = [];
  for (const path of tsxFiles(join(APP, "components"))) {
    const src = readFileSync(path, "utf8");
    for (const m of src.matchAll(
      /export const (\w+_HINT) = \(\s*<>([\s\S]*?)<\/>/g,
    )) {
      found.push({ name: m[1], text: staticText(m[2]) });
    }
  }
  return found;
}

/** Every `note="…"` handed to a WorkbenchSection: in the Workbench sources and, in this repo,
 *  the module sources (an instance vendors those under app/modules, which is scanned anyway). */
function workbenchSectionNotes(): { file: string; text: string }[] {
  const repoModules = join(APP, "..", "..", "..", "modules");
  const roots = [
    ...SCANNED_DIRS.map((d) => join(APP, d)),
    ...(existsSync(repoModules) ? [repoModules] : []),
  ];
  const found: { file: string; text: string }[] = [];
  for (const path of roots.flatMap((r) => tsxFiles(r))) {
    if (path.includes("node_modules")) continue;
    const src = readFileSync(path, "utf8");
    if (!src.includes("<WorkbenchSection")) continue;
    for (const m of src.matchAll(/\bnote="([^"]*)"/g))
      found.push({ file: relative(APP, path), text: m[1] });
  }
  return found;
}

const exemptFor = (h: Hint) =>
  EXEMPT.find((e) => e.file === h.file && h.source.includes(e.snippet));

describe("Workbench help text is one short line (BACKLOG-0294)", () => {
  const hints = hintsInSource();

  it("walked the Workbench's hints — and there are some", () => {
    expect(hints.length).toBeGreaterThanOrEqual(60);
  });

  it(`every field hint is at most ${MAX_HINT_CHARS} characters`, () => {
    const tooLong = hints
      .filter((h) => !exemptFor(h) && h.text.length > MAX_HINT_CHARS)
      .map((h) => `${h.file}:${h.line} (${h.text.length}) "${h.text}"`);
    expect(tooLong, "over-long hints").toEqual([]);
  });

  it("a hint with no static text is named, not silently passed", () => {
    const unmeasured = hints
      .filter((h) => !exemptFor(h) && h.text.length === 0)
      .map((h) => `${h.file}:${h.line}`);
    expect(unmeasured, "computed hints this test can't measure").toEqual([]);
  });

  it("every exemption still matches a hint (no stale entries)", () => {
    const stale = EXEMPT.filter(
      (e) =>
        !hints.some((h) => e.file === h.file && h.source.includes(e.snippet)),
    );
    expect(stale.map((e) => `${e.file}: ${e.snippet}`)).toEqual([]);
  });

  it("a WorkbenchSection's note is capped at its caller", () => {
    for (const n of workbenchSectionNotes())
      expect(n.text.length, `${n.file}: "${n.text}"`).toBeLessThanOrEqual(
        MAX_HINT_CHARS,
      );
  });

  it("the import hints FeedFileImport renders are capped at their source", () => {
    const constants = hintConstants();
    expect(constants.map((c) => c.name).sort()).toEqual([
      "CUSTOM_IMPORT_HINT",
      "REVIEWS_IMPORT_HINT",
    ]);
    for (const c of constants)
      expect(c.text.length, `${c.name}: "${c.text}"`).toBeLessThanOrEqual(
        MAX_HINT_CHARS,
      );
  });

  it("addressNote()'s lines are capped at their source (path aside)", () => {
    const base = { slug: "untitled-post-axnmor", parentSlug: null };
    const notes = [
      addressNote({ ...base, title: "Untitled post", publishedAt: null }),
      addressNote({ ...base, title: "A", publishedAt: "2026-09-30T00:00:00Z" }),
      addressNote({ ...base, title: "A", publishedAt: null }),
    ];
    for (const note of notes) {
      expect(note).not.toBeNull();
      expect(note!.length, `"${note}"`).toBeLessThanOrEqual(MAX_HINT_CHARS);
    }
  });

  it("Title Suffix carries no hint line at all (John, 2026-10-02: \"remove the help text\")", () => {
    expect(hints.find((h) => h.source.includes('id="tlr-title-suffix-hint"'))).toBeUndefined();
  });
});
