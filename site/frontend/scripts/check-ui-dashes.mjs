#!/usr/bin/env node
// check-ui-dashes.mjs: product UI text carries no em or en dash (PQ-34, BACKLOG-0473).
//
// John, 2026-10-29 (ADR-0013, Q3): labels, buttons, headings, toasts, errors, hints, empty states and alt text use a
// colon, a comma, parentheses or a full stop where a dash would go; a range is "to". A rule with no check is prose to
// remember (PP-12), and BACKLOG-0592 is what that cost: "Your order is in — $500.00" on every shop's confirmation.
//
// WHAT IS SCANNED (the strings a visitor or an author can read):
//   - the template's app/ and every module's frontend-react/: string literals, template literal text and JSX text in
//     .ts and .tsx, parsed with the TypeScript compiler, so a comment (// or /* */ or {/* */}) is never a hit;
//   - the seed content: the Python string literals of the files in SEED_FILES (docstrings and # comments are not).
// WHAT IS NOT: tests and e2e specs, the generated API types (their text is the backend's docs), import specifiers,
// string literal TYPES, console.* arguments (a developer reads those), Markdown and every code comment.
//
// A dash that IS the text (a string or JSX text holding one dash and nothing else) is the table's "no value" mark, not
// punctuation where a colon would go, so it passes; ALLOWED_MARK names it.
//
// A line that must keep a dash (a direct quote, ST-10; the client's own words, PP-11) says so on the line itself or
// the line above: `// ui-dash-ok: <why>` (or `# ui-dash-ok: <why>` in Python). A marker with no reason is refused.
//
// Run from templates/frontend-react: node scripts/check-ui-dashes.mjs   (the local gate's `ui-dashes` step)
// Exit 0 clean, 1 on any hit (file:line and the text), 2 on a scanner fault.

import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const FRONTEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(FRONTEND_ROOT, "../..");

export const DASH = /[\u2013\u2014]/;
const MARKER = /ui-dash-ok:\s*\S/;
// The "no value" mark: one dash and nothing else (a table cell, an empty preview tile), or JSX text that is a dash on
// a line of its own. A dash with spaces round it (" — ", "{a} — {b}") is a separator, so it is a hit.
export const ALLOWED_MARK = /^(?:[\u2013\u2014]|\s*\n\s*[\u2013\u2014]\s*\n\s*)$/;

// The seed content a new site starts with: the pillar pages every scaffold seeds and the blog's first post.
export const SEED_FILES = [
  "templates/backend/core/seed_pillars.py",
  "modules/blog/backend/seed.py",
];

const SKIP_DIRS = new Set([
  "node_modules",
  "e2e",
  "__tests__",
  "build",
  ".react-router",
  "dist",
]);
const SKIP_FILE = /(\.test\.|\.spec\.|\.d\.ts$|types\.gen\.ts$)/;

function exempt(lines, line) {
  // line is 1-based. The marker sits on the hit's own line or the one above it.
  return (
    MARKER.test(lines[line - 1] ?? "") || MARKER.test(lines[line - 2] ?? "")
  );
}

function insideConsoleCall(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p)) {
      const callee = p.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "console"
      )
        return true;
    }
    if (ts.isFunctionLike(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

function notUiText(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent)
  )
    return true;
  if (ts.isLiteralTypeNode(parent)) return true;
  if (ts.isImportTypeNode(parent?.parent ?? parent)) return true;
  return insideConsoleCall(node);
}

/** Every dash a visitor could read in one TS/TSX source: [{ line, text }]. */
export function scanTs(source, fileName = "x.tsx") {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const lines = source.split("\n");
  const hits = [];
  const visit = (node) => {
    let text = null;
    // A template's head, middle or tail sits BETWEEN values, so a dash there is a separator ("${a}–${b}") even
    // when it is the whole piece: only a whole string or a whole JSX text can be the no-value mark.
    let markable = true;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      text = node.text;
    else if (
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      text = node.text;
      markable = false;
    } else if (ts.isJsxText(node)) text = node.text;
    if (
      text !== null &&
      DASH.test(text) &&
      !(markable && ALLOWED_MARK.test(text)) &&
      !notUiText(node)
    ) {
      // The line of the dash itself, not of the literal's start (a JSX text node can span lines).
      const raw = source.slice(node.getStart(sf), node.getEnd());
      const at = raw.search(DASH);
      const offset = at >= 0 ? node.getStart(sf) + at : node.getStart(sf);
      const line = sf.getLineAndCharacterOfPosition(offset).line + 1;
      if (!exempt(lines, line) && !hits.some((h) => h.line === line))
        hits.push({ line, text: (lines[line - 1] ?? "").trim() });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

// Python's own tokenizer finds the string literals, so a comment or a docstring is never a hit.
const PY_SCAN = String.raw`
import io, json, sys, tokenize
out = []
for path in sys.argv[1:]:
    src = open(path, encoding="utf-8").read()
    lines = src.split("\n")
    prev = None
    toks = list(tokenize.generate_tokens(io.StringIO(src).readline))
    for i, t in enumerate(toks):
        if t.type == tokenize.STRING or getattr(tokenize, "FSTRING_MIDDLE", -1) == t.type:
            # A docstring: a string that is a whole statement (the token before it ends a line or opens a block).
            before = [x for x in toks[:i] if x.type not in (tokenize.NL, tokenize.COMMENT)]
            last = before[-1].type if before else tokenize.NEWLINE
            after = next((x for x in toks[i + 1:] if x.type not in (tokenize.NL, tokenize.COMMENT)), None)
            is_doc = last in (tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT) and after is not None and after.type == tokenize.NEWLINE
            if is_doc:
                continue
            for k, piece in enumerate(t.string.split("\n")):
                if "–" in piece or "—" in piece:
                    out.append({"file": path, "line": t.start[0] + k})
print(json.dumps(out))
`;

/** Dashes in the Python string literals of the given files: [{ file, line, text }]. */
export function scanPython(paths) {
  if (paths.length === 0) return [];
  const run = spawnSync(
    process.env.PYTHON ?? "python3",
    ["-c", PY_SCAN, ...paths],
    { encoding: "utf8" },
  );
  if (run.status !== 0)
    throw new Error(`the Python scan failed: ${run.stderr}`);
  const hits = JSON.parse(run.stdout);
  return hits
    .map((h) => {
      const lines = readFileSync(h.file, "utf8").split("\n");
      return {
        ...h,
        text: (lines[h.line - 1] ?? "").trim(),
        exempt: exempt(lines, h.line),
      };
    })
    .filter((h) => !h.exempt)
    .map(({ exempt: _e, ...h }) => h);
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = resolve(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      (extname(name) === ".ts" || extname(name) === ".tsx") &&
      !SKIP_FILE.test(name)
    )
      out.push(full);
  }
  return out;
}

/** The TS/TSX files the gate scans: the template's app/ and each module's frontend-react/. */
export function uiSourceFiles(repoRoot = REPO_ROOT) {
  const roots = [resolve(repoRoot, "templates/frontend-react/app")];
  const modules = resolve(repoRoot, "modules");
  for (const name of readdirSync(modules)) {
    const fe = resolve(modules, name, "frontend-react");
    try {
      if (statSync(fe).isDirectory()) roots.push(fe);
    } catch {
      // a module with no React frontend
    }
  }
  return roots.flatMap((r) => walk(r));
}

export function scanRepo(repoRoot = REPO_ROOT) {
  const hits = [];
  for (const file of uiSourceFiles(repoRoot)) {
    for (const h of scanTs(readFileSync(file, "utf8"), file))
      hits.push({ file, ...h });
  }
  hits.push(...scanPython(SEED_FILES.map((f) => resolve(repoRoot, f))));
  return hits.map((h) => ({ ...h, file: relative(repoRoot, h.file) }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let hits;
  try {
    hits = scanRepo();
  } catch (err) {
    console.error(
      `check-ui-dashes: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(2);
  }
  if (hits.length === 0) {
    console.log(
      "ui-dashes: no em or en dash in UI strings or seed content (PQ-34)",
    );
    process.exit(0);
  }
  for (const h of hits) console.log(`${h.file}:${h.line}: ${h.text}`);
  console.log(
    `\nui-dashes: ${hits.length} em or en dash(es) in UI text (PQ-34). Use a colon, a comma, parentheses or a full stop; a ` +
      `range is "to". A direct quote or a client's own words keeps its dash with "ui-dash-ok: <why>" on or above the line.`,
  );
  process.exit(1);
}
