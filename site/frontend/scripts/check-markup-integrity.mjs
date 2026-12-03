#!/usr/bin/env node
// check-markup-integrity.mjs — GUARD-01: "the markup says one thing and nothing has
// verified it, twice now" (BACKLOG-0081 + BACKLOG-0082, combined into one guard).
//
// Two defects, same shape, both reached a client-facing surface, both passed every
// existing gate (typecheck, vitest, pytest, eslint) because every one of those treats a
// class name and a media URL as an opaque STRING:
//
//   BACKLOG-0081 — PanelBlockEditor.tsx wrote a control row against four tlr-* class
//   names; three had zero rules behind them (one, `tlr-util-link`, is a Sass MIXIN, not
//   a class). The comment warning about exactly this trap already existed one release
//   earlier (app.scss:6441) — a warning in a comment is not a gate.
//
//   BACKLOG-0082 — the events rail interpolated `/api/media/...` into an <img src>
//   without ever asking for a rendition, shipping a 1.0 MB PNG into a 414px box.
//   BACKLOG-0070 fixed the same defect in module feeds and blog heroes, scoped to
//   `modules/*/backend` — a rule that could not see core TypeScript doing the identical
//   thing.
//
// AC-1 — every tlr-* className literal (JSX AND the server renderer's raw HTML string
//        templates — the exact path that hid 0081's cause from JSX-only tooling)
//        resolves to at least one selector in the ACTUAL compiled CSS.
// AC-2 — every /api/media/ reference (same two surfaces) asks for a rendition — a
//        `?w=`/`?h=` parameter, or one of the sanctioned builders (croppedSrc /
//        responsiveSrc / heightSrc) that always append one — rather than shipping the
//        stored original.
//
// NOT in scope (the story's own boundary): `tlr-media-block-panel-fields`'s zero-rules
// issue (BACKLOG-0081 item 3, noted as a follow-on wherever this check finds it, never
// silently fixed here); ALLOWED_VARIANT_WIDTHS / CROP_ASPECTS (a new width or aspect is
// a DoS surface needing its own review — GALLERY-02); re-encoding stored media; any
// visual/appearance check. This guard verifies the markup makes a TRUTHFUL claim, not
// that the claim looks good.
//
// Run from templates/frontend-react: node scripts/check-markup-integrity.mjs
// (wired into Tier 1 of the local gate — docs/runbooks/local-gate.md)

import { compile } from "sass";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, relative, dirname, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FRONTEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP_ROOT = resolve(FRONTEND_ROOT, "app");
const REPO_ROOT = resolve(FRONTEND_ROOT, "../..");

// ---------------------------------------------------------------------------------
// AC-1 — the compiled CSS corpus.
//
// Every stylesheet Vite actually serves to a browser. BACKLOG-0081's defect lived in
// `section-editor.scss` — a SEPARATE Vite entry point (`import "./section-editor.scss"`
// in BlockStack.tsx), never `@use`/`@forward`ed into `app.scss`. A check that compiled
// only app.scss would have missed exactly the file the real defect was in. This list
// is every top-level `import ".../*.scss"` under app/** (CSS Modules are deliberately
// excluded — a `.module.scss` class is a hashed local name reached via `styles.foo`,
// never a literal `tlr-*` string, so it is not this guard's concern; the four modules
// that reference a real `tlr-*` name do so only as a `:global(...)` ANCESTOR selector
// consuming a class defined here, never as its definition).
// ---------------------------------------------------------------------------------
const STYLESHEET_ENTRIES = [
  "app.scss",
  // Split out of app.scss by BACKLOG-0113 (2026-09-04) and imported by the four editor
  // routes (workbench, login, forgot-password, reset-password) instead of by root.tsx,
  // so public pages no longer download it. It MUST be listed here: the moment the
  // workbench rules left app.scss, a check that compiled only app.scss would report
  // every editor class as resolving to zero rules — the exact false positive this
  // list exists to prevent.
  "workbench.scss",
  "components/tag-list.scss",
  "components/page-tags.scss",
  "components/tagged-pages.scss",
  "components/site-export.scss",
  "components/section/section-editor.scss",
  "components/code/code-columns.scss",
  "components/primitives/seam-band.scss",
  "components/hero/image-hero.scss",
  "components/hero/hero-shell.scss",
  "components/hero/text-hero.scss",
  "components/hero/text-banner.scss",
  "components/media-split.scss",
  // ADR-0105 — the Workbench IA's two layout partials.
  "components/section-tabs.scss",
  "components/list-thumb.scss",
  // ADR-0105 canon rules 4 and 6 — the Workbench view head (title, pinned actions).
  "components/workbench-section.scss",
  // v1.1.0 — the plain-text blocks' editors (0417 code sample, 0414 small print).
  "components/section/text-block-editors.scss",
];

// MODULE GLOBAL STYLESHEETS (BACKLOG-0310). A module's plain `.scss` (not a CSS Module) is a
// real stylesheet the scaffold wires into the app, and core's renderers can emit classes that
// only it paints — `tlr-cta-listen`, drawn by section-render.ts and styled by the blog module.
// A guard that compiled core alone would report those as zero-rule. Each is compiled the way
// the scaffold lays it out: its `../../styles/…` @use resolves to app/styles/. It proves SOME
// module paints a class, not that the modules installed on a given site do (DOD-3 I-2): a core
// renderer that emits a module's class must only do so when that module asked for it, as
// section-render does through the `leadListenRow` hook.
const MODULES_ROOT = resolve(REPO_ROOT, "modules");
function moduleStylesheets() {
  const out = [];
  for (const mod of readdirSync(MODULES_ROOT)) {
    const dir = resolve(MODULES_ROOT, mod, "frontend-react");
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names)
      if (name.endsWith(".scss") && !name.endsWith(".module.scss")) out.push(resolve(dir, name));
  }
  return out;
}
const SCAFFOLD_STYLES = {
  findFileUrl(url) {
    if (!url.startsWith("../../styles/")) return null;
    return pathToFileURL(resolve(APP_ROOT, "styles", url.slice("../../styles/".length)));
  },
};

function compiledCss() {
  let css = "";
  for (const rel of STYLESHEET_ENTRIES) {
    css += compile(resolve(APP_ROOT, rel), { style: "expanded" }).css + "\n";
  }
  for (const abs of moduleStylesheets()) {
    css += compile(abs, { style: "expanded", importers: [SCAFFOLD_STYLES] }).css + "\n";
  }
  return css;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A class "paints" if it appears as a selector token anywhere in the compiled CSS —
// a plain rule, a compound selector, before a pseudo-class, inside :not(), under a
// media query. Text search over the FINAL compiled output (not the Sass source) sidesteps
// parsing Sass interpolation/@each entirely: dart-sass has already expanded every `#{}`
// into literal characters by the time this runs.
function isPainted(cls, css) {
  return new RegExp(`\\.${escapeRe(cls)}(?![\\w-])`).test(css);
}

// ---------------------------------------------------------------------------------
// File walking — every .ts/.tsx under app/**, excluding tests (not shipped markup)
// and the generated OpenAPI types (not markup at all).
// ---------------------------------------------------------------------------------
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = resolve(dir, name);
    if (statSync(abs).isDirectory()) {
      walk(abs, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(abs);
    }
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

// ---------------------------------------------------------------------------------
// AC-1 — class extraction + resolution.
// ---------------------------------------------------------------------------------
const CLASS_TOKEN_RE = /^tlr-[\w-]+$/;

function tokensOf(s) {
  return s.split(/\s+/).filter((t) => CLASS_TOKEN_RE.test(t));
}

// Find every `${ ... }` span in a raw attribute-value string, respecting one level of
// brace nesting (enough for real code: a ternary, a `.map().join()`, a nested template).
function findExprSpans(raw) {
  const spans = [];
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === "$" && raw[i + 1] === "{") {
      let depth = 1;
      let j = i + 2;
      while (j < raw.length && depth > 0) {
        if (raw[j] === "{") depth++;
        else if (raw[j] === "}") depth--;
        j++;
      }
      spans.push({ start: i, end: j, exprText: raw.slice(i + 2, j - 1) });
      i = j;
    } else {
      i++;
    }
  }
  return spans;
}

const STRING_LIT_RE = `(?:"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)`;

function unquote(lit) {
  return lit.slice(1, -1);
}

// The two branches of a `cond ? "a" : "b"` — anchored at the END of the expression, so a
// string literal inside the CONDITION (`x === "float-right" ? "right" : "left"`) is never
// mistaken for a third branch. Null when the expression isn't shaped like this.
function ternaryBranches(text) {
  const re = new RegExp(`\\?\\s*(${STRING_LIT_RE})\\s*:\\s*(${STRING_LIT_RE})\\s*$`);
  const m = re.exec(text.trim());
  return m ? [unquote(m[1]), unquote(m[2])] : null;
}

// The literal string branches a `${…}` expression can produce: a ternary written
// DIRECTLY in the expression, or — one hop out — the ternary branches of the NEAREST
// preceding `const NAME = <ternary>;` when the expression is just a bare identifier
// (e.g. `tlr-${placement}` where `placement` was assigned a few lines up:
// `section-render.ts`'s float placement, `cta-frame.ts`'s image side). Real cases found
// in this tree; without the one-hop lookup both would (wrongly) read as structurally
// unverifiable when the source in fact settles them completely.
function optionsForSpan(exprText, fileText, beforeIndex) {
  const direct = ternaryBranches(exprText);
  if (direct) return direct;
  const bare = /^[A-Za-z_$][\w$]*$/.exec(exprText.trim());
  if (!bare) return [];
  const declRe = new RegExp(`\\b(?:const|let)\\s+${bare[0]}\\s*=\\s*([\\s\\S]*?);`, "g");
  let m;
  let last = null;
  while ((m = declRe.exec(fileText))) {
    if (m.index >= beforeIndex) break;
    last = m;
  }
  if (!last) return [];
  return ternaryBranches(last[1]) ?? [];
}

// Resolve a class attribute's raw text into the tlr-* tokens it PROVES, plus any
// dynamic fragment it structurally cannot — the AC-1 requirement to flag rather than
// silently pass a class composed via a template literal (e.g. `tlr-foo-${x}`).
//
// Two paths:
//   1. Every ${…} in the value reduces to a literal-branched expression (a ternary of
//      plain strings, written inline or one hop away via `optionsForSpan`). Expand the
//      cartesian product of branches (capped) and verify every resulting class from
//      every branch — this is the dynamic-composition shape this tree actually uses,
//      and it is fully resolvable from source.
//   2. Anything else (an array/prop value, a function call) is opaque. A tlr-* fragment
//      that TOUCHES the dynamic boundary (no whitespace between the static text and the
//      `${`/`}`) cannot be verified — flagged by name, per AC-1. A complete tlr-* token
//      elsewhere in the same value, unrelated to the opaque part, is still checked
//      normally.
function resolveClassValue(raw, fileText, attrIndex) {
  const spans = findExprSpans(raw);
  if (spans.length === 0) {
    return { tokens: tokensOf(raw), unresolved: [] };
  }

  const optionsPerSpan = spans.map((s) => optionsForSpan(s.exprText, fileText, attrIndex));
  if (optionsPerSpan.every((opts) => opts.length > 0)) {
    let combos = [[]];
    for (const opts of optionsPerSpan) {
      const next = [];
      outer: for (const c of combos) {
        for (const o of opts) {
          next.push([...c, o]);
          if (next.length >= 32) break outer;
        }
      }
      combos = next;
    }
    const tokens = new Set();
    for (const choice of combos) {
      let result = "";
      let cursor = 0;
      spans.forEach((s, idx) => {
        result += raw.slice(cursor, s.start) + choice[idx];
        cursor = s.end;
      });
      result += raw.slice(cursor);
      for (const t of tokensOf(result)) tokens.add(t);
    }
    return { tokens: [...tokens], unresolved: [] };
  }

  const segments = [];
  let cursor = 0;
  for (const s of spans) {
    segments.push({ type: "text", value: raw.slice(cursor, s.start) });
    segments.push({ type: "expr", value: s.exprText });
    cursor = s.end;
  }
  segments.push({ type: "text", value: raw.slice(cursor) });

  const tokens = [];
  const unresolved = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.type !== "text" || seg.value.trim() === "") continue;
    const words = seg.value.split(/\s+/).filter(Boolean);
    const touchesPrevExpr = i > 0 && segments[i - 1].type === "expr" && !/^\s/.test(seg.value);
    const touchesNextExpr =
      i < segments.length - 1 && segments[i + 1].type === "expr" && !/\s$/.test(seg.value);
    words.forEach((w, wi) => {
      const isFirst = wi === 0;
      const isLast = wi === words.length - 1;
      const dynamic = (isFirst && touchesPrevExpr) || (isLast && touchesNextExpr);
      if (dynamic && w.includes("tlr-")) {
        unresolved.push(isLast && touchesNextExpr ? `${w}\${…}` : `\${…}${w}`);
      } else if (CLASS_TOKEN_RE.test(w)) {
        tokens.push(w);
      }
    });
  }
  return { tokens, unresolved };
}

// Every place a class name is written in this tree: a plain quoted attribute
// (`className="…"` in JSX, or the literal text `class="…"` inside a server-rendered
// HTML string template — a regex over raw file text can't tell those apart and
// doesn't need to) and a JSX template-literal expression (`className={`…`}`).
function extractClassAttrs(text) {
  const found = [];
  const quotedRe = /(?<![\w-])(?:className|class)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = quotedRe.exec(text))) found.push({ index: m.index, raw: m[1] });
  const templateRe = /(?<![\w-])className\s*=\s*\{\s*`((?:[^`\\]|\\.)*)`\s*\}/g;
  while ((m = templateRe.exec(text))) found.push({ index: m.index, raw: m[1] });
  return found;
}

// ---------------------------------------------------------------------------------
// AC-2 — media-rendition extraction + resolution.
// ---------------------------------------------------------------------------------
const WIDTH_PARAM_RE = /[?&][wh]=/;
// Transparent, non-semantic wrappers only. Peeling THROUGH a real call (e.g. the
// `mediaSrc as bgSrc` alias blockquote-render.ts used to call) would destroy the exact
// signal this check reads — see `narrow()`.
const ESCAPE_WRAPPERS = new Set(["escapeHtml", "esc", "encodeURIComponent"]);

// `mediaSrc`/`croppedSrc`/`responsiveSrc`/`heightSrc` are re-exported under local
// aliases in at least one file already (`mediaSrc as bgSrc`) — resolve THIS file's
// aliases from its own imports so the marker check below still recognizes them.
function mediaUrlAliases(fileText) {
  const wanted = ["mediaSrc", "croppedSrc", "responsiveSrc", "heightSrc"];
  const result = { mediaSrc: [], croppedSrc: [], responsiveSrc: [], heightSrc: [] };
  const re = /import\s*\{([^}]*)\}\s*from\s*["']([^"']*media-url[^"']*)["']/g;
  let m;
  while ((m = re.exec(fileText))) {
    for (const piece of m[1].split(",")) {
      const trimmed = piece.trim();
      if (!trimmed) continue;
      const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(trimmed);
      const exported = asMatch ? asMatch[1] : trimmed;
      const local = asMatch ? asMatch[2] : trimmed;
      if (wanted.includes(exported)) result[exported].push(local);
    }
  }
  return result;
}

// Peel exactly the transparent wrappers — a single `${ … }` interpolation, or a call to
// a KNOWN escape/encode helper — so a bare identifier underneath (the one case that
// needs resolving to its own declaration) becomes reachable. Any other call
// (`croppedSrc(...)`, `bgSrc(...)`, an arbitrary function) is left INTACT: its text is
// exactly what the marker check below reads, so unwrapping it would erase the signal.
function narrow(raw) {
  let s = raw.trim();
  for (let i = 0; i < 4; i++) {
    const wrapped = /^\$\{\s*([\s\S]*?)\s*\}$/.exec(s);
    if (wrapped) {
      s = wrapped[1].trim();
      continue;
    }
    const call = /^([A-Za-z_$][\w$]*)\(\s*([\s\S]*?)\s*\)$/.exec(s);
    if (call && ESCAPE_WRAPPERS.has(call[1])) {
      s = call[2].trim();
      continue;
    }
    break;
  }
  return s;
}

// A `src`/`srcset` attribute is very often just a bare identifier (`src={src}`) whose
// OWN declaration a few lines up is what actually builds the URL (BACKLOG-0070's
// `moduleImageTag`, feed-events.ts's `eventImageTag`). Resolve up to 3 hops of simple
// `const NAME = <RHS>;` bindings, taking the NEAREST preceding declaration — correct for
// this tree's convention of "declare, then use below, in the same function."
function resolveIdentifier(name, fileText, beforeIndex, depth = 0) {
  if (depth >= 3 || !/^[A-Za-z_$][\w$]*$/.test(name)) return name;
  const declRe = new RegExp(`\\b(?:const|let)\\s+${name}\\s*=\\s*([\\s\\S]*?);`, "g");
  let m;
  let last = null;
  while ((m = declRe.exec(fileText))) {
    if (m.index >= beforeIndex) break;
    last = m;
  }
  if (!last) return name;
  const rhs = narrow(last[1].trim());
  return rhs !== name && /^[A-Za-z_$][\w$]*$/.test(rhs)
    ? resolveIdentifier(rhs, fileText, last.index, depth + 1)
    : rhs;
}

// Every `src=`/`srcset=` attribute — a plain quoted value, or a JSX `{…}` expression.
// The negative lookbehind excludes `data-zoom-src=`/`data-video-src=`: the DELIBERATE
// full-resolution lightbox path (gallery-render.ts) carries the bare original in a
// `data-*` attribute that a browser never eagerly loads — only `src`/`srcset` trigger
// a fetch, and only those are this guard's concern.
function extractMediaAttrs(text) {
  const found = [];
  const quotedRe = /(?<![\w-])(src|srcset|srcSet)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = quotedRe.exec(text))) found.push({ index: m.index, name: m[1], raw: m[2] });
  const braceRe = /(?<![\w-])(src|srcset|srcSet)\s*=\s*\{/g;
  while ((m = braceRe.exec(text))) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < text.length && depth > 0) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      i++;
    }
    found.push({ index: m.index, name: m[1], raw: text.slice(start, i - 1) });
  }
  return found;
}

// ---------------------------------------------------------------------------------
// KNOWN BASELINE — GUARD-01's first run against a codebase that predates the guard
// (BACKLOG-0109). Every entry was individually inspected on 2026-08-26 and is one of:
//
//   (a) a structural/JS-hook class whose visual treatment is carried entirely by an
//       ancestor rule or a bare descendant tag selector (this tree's dominant CSS
//       pattern — `.tlr-menu-list a`, `.tlr-section-figure img`, a caller-supplied
//       second class on a generic scroll track). Removing the class changes nothing
//       rendered.
//   (b) confirmed harmless dead/superfluous markup — BACKLOG-0081 item 3's own shape
//       ("either dead markup or an unwritten rule"), nothing visibly broken.
//   (c) a template-literal class built from a value this static check cannot resolve
//       (an array field, a numeric heading level) — correct at runtime, genuinely
//       unverifiable from source.
//
// None of these is BACKLOG-0081's shape: a class that was SUPPOSED to be the only
// styling a control had, and silently wasn't. This list exists so those two facts
// don't collapse into each other — it is printed on every run (never a silent pass)
// and a NEW occurrence not listed here still fails the gate. Shrinks one entry at a
// time as each is triaged; see BACKLOG-0109 for the per-entry citation. Modeled on
// the npm audit's "exactly one waived advisory" (docs/runbooks/local-gate.md) — a
// narrow, named, auditable exception, not a lowered bar.
const KNOWN_UNPAINTED_CLASSES = new Set([
  "tlr-menu-pillar",
  "tlr-nav-stack-group",
  "tlr-media-block-panel-fields", // BACKLOG-0081 item 3 — the story's own deferred finding
  "tlr-sec-figure-image",
  "tlr-tag-chip-name",
  "tlr-slider-track",
  "tlr-pillar-children",
  "tlr-section-figure-image",
  "tlr-signup",
  "tlr-module-missing",
  "tlr-site-address",
]);
const KNOWN_UNRESOLVABLE_DYNAMIC = new Set(["tlr-hero-preview-frame--${…}", "tlr-toc-item--h${…}"]);

// ---------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------
function main() {
  const css = compiledCss();
  const files = walk(APP_ROOT);

  const ac1 = [];
  const ac1Baseline = [];
  const ac2 = [];

  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const rel = relative(REPO_ROOT, file);

    for (const attr of extractClassAttrs(text)) {
      const { tokens, unresolved } = resolveClassValue(attr.raw, text, attr.index);
      const line = lineOf(text, attr.index);
      for (const u of unresolved) {
        const msg =
          `${rel}:${line}: cannot statically verify dynamic class fragment "${u}" — ` +
          `split it so each branch is a complete, literal class name (AC-1).`;
        (KNOWN_UNRESOLVABLE_DYNAMIC.has(u) ? ac1Baseline : ac1).push(msg);
      }
      for (const t of tokens) {
        if (!isPainted(t, css)) {
          const msg = `${rel}:${line}: class "${t}" resolves to ZERO rules in the compiled CSS.`;
          (KNOWN_UNPAINTED_CLASSES.has(t) ? ac1Baseline : ac1).push(msg);
        }
      }
    }

    const aliases = mediaUrlAliases(text);
    const safeNames = [
      ...aliases.croppedSrc,
      ...aliases.responsiveSrc,
      ...aliases.heightSrc,
      "croppedSrc",
      "responsiveSrc",
      "heightSrc",
    ];
    const mediaNames = [...aliases.mediaSrc, "mediaSrc"];

    for (const attr of extractMediaAttrs(text)) {
      const finalText = resolveIdentifier(narrow(attr.raw), text, attr.index);
      const hasSafeCall = safeNames.some((n) => finalText.includes(`${n}(`));
      const hasMediaCall = mediaNames.some((n) => finalText.includes(`${n}(`));
      const hasMediaLiteral = finalText.includes("/api/media/");
      const hasWidth = WIDTH_PARAM_RE.test(finalText);
      const isMediaRef = hasSafeCall || hasMediaCall || hasMediaLiteral || hasWidth;
      const isSafe = hasSafeCall || hasWidth;
      if (isMediaRef && !isSafe) {
        const line = lineOf(text, attr.index);
        ac2.push(
          `${rel}:${line}: ${attr.name}="${attr.raw.trim()}" builds an /api/media/ URL ` +
            `with no ?w=/?h= rendition (BACKLOG-0082) — route it through croppedSrc/` +
            `responsiveSrc/heightSrc, or add an explicit ?w=.`,
        );
      }
    }
  }

  if (ac1Baseline.length > 0) {
    console.log(`markup integrity: ${ac1Baseline.length} known baseline item(s) (BACKLOG-0109) —`);
    for (const b of ac1Baseline) console.log(`  (baseline) ${b}`);
    console.log("");
  }

  const errors = [...ac1, ...ac2];
  if (errors.length > 0) {
    console.error(`markup integrity: ${errors.length} problem(s) found\n`);
    for (const e of errors) console.error(`- ${e}`);
    console.error(
      `\nAC-1 (GUARD-01): ${ac1.length} unpainted-or-unverifiable tlr-* class problem(s)\n` +
        `AC-2 (GUARD-01): ${ac2.length} un-widthed /api/media/ reference(s)`,
    );
    process.exit(1);
  }
  console.log(
    `markup integrity: clean — every tlr-* class in ${files.length} files resolves to a ` +
      `compiled rule (or is a named BACKLOG-0109 baseline item), every /api/media/ reference ` +
      `asks for a rendition (GUARD-01).`,
  );
}

main();
