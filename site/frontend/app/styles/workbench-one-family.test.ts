// ADR-0106 — "The Workbench speaks one family." THE STATIC HALF OF THE GUARD.
//
// The Playwright spec (e2e/workbench-one-family.spec.ts) proves what PAINTS on a running
// instance. This proves what the SOURCE SAYS, without one: no stylesheet the Workbench owns
// names the site's chosen brand faces, Roboto Condensed is reached only through the role
// token, and the Workbench scope binds every shared voice to IBM Plex Sans.
//
// What counts as a brand-font reference: the compile-time families `$tlr-font-display`,
// `$tlr-font-body`, `$tlr-font-ui` (an alias of body) and the runtime custom properties
// `--tlr-font-display|body|ui|heading|chrome`, read with var(). After compilation, also the
// literal family names the site's pair resolved to (`_typography-generated.scss`) — so a
// mixin that expands a brand family INTO a Workbench stylesheet is caught too.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import * as sass from "sass";
import { describe, expect, it } from "vitest";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Module frontends live beside the template in the repo and are vendored into app/modules/
// in an instance — the check reads whichever exists.
const REPO_MODULES = path.resolve(APP, "..", "..", "..", "modules");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// THE WORKBENCH-OWNED STYLESHEETS — rendered only inside /workbench. A new Workbench
// stylesheet belongs on this list; a shared one (a primitive the public site also renders)
// does not, and is held to the looser shared rule below instead.
const OWNED_DIRS = [
  "components/section",
  "components/feeds",
  "components/traffic",
  "components/documents",
  "components/reviews",
  "components/code",
];
const OWNED_FILES = [
  "workbench.scss",
  "components/media-split.scss",
  "components/site-export.scss",
  "components/status-note.module.scss",
  "components/primitives/Table.module.scss",
];
// A module's ADMIN stylesheets (its Workbench surfaces). Its public ones — cart, sellable,
// the shop and blog indexes, the provider search — wear the brand and are not listed.
const MODULE_ADMIN =
  /(Admin|Config|Editor|ScorePanel|CommerceTab|OrdersAdmin|PaymentScriptsReport)\.module\.scss$/;

function ownedStylesheets(): string[] {
  const files = [
    ...OWNED_FILES.map((f) => path.join(APP, f)),
    ...OWNED_DIRS.flatMap((d) => walk(path.join(APP, d))),
    ...walk(path.join(APP, "modules")),
    ...walk(REPO_MODULES).filter((f) => f.includes(`${path.sep}frontend-react${path.sep}`)),
  ];
  return [...new Set(files)].filter(
    (f) => f.endsWith(".scss") && (!f.includes(`${path.sep}modules${path.sep}`) || MODULE_ADMIN.test(f)),
  );
}

const BRAND_SCSS = /\$tlr-font-(display|body|ui|heading)\b/;
// The face-bound weight LADDER is brand too (ADR-0062 resolves it per pair): a Workbench rule
// that reads `$tlr-font-weight-heading` paints a weight chosen for the site's display face.
// Workbench rules use Plex's own ladder, `$tlr-wb-weight[-medium|-strong]`.
const BRAND_WEIGHT =
  /\$tlr-font-weight-(body|body-medium|subheading|emphasis|display-regular|heading|demibold)\b/;
const BRAND_VAR = /var\(\s*--tlr-font-(display|body|ui|heading|chrome)\b/;
// Roboto Condensed reached around the role token (the role mixins in mixins/_labels.scss are
// the other sanctioned door, and they are not in these files).
const RAW_UTIL = /\$tlr-font-(util|condensed)\b|["']Roboto Condensed["']/;

// Strip // and /* */ comments so the prose that EXPLAINS a rule never trips the check.
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
}

describe("ADR-0106 — Workbench stylesheets never name a brand face", () => {
  const files = ownedStylesheets();

  it("finds the Workbench stylesheets it is meant to check", () => {
    // A manifest that silently matched nothing would report zero violations forever.
    expect(files.length).toBeGreaterThanOrEqual(20);
    expect(files.some((f) => f.endsWith("workbench.scss"))).toBe(true);
    expect(files.some((f) => f.endsWith("Table.module.scss"))).toBe(true);
  });

  it("no Workbench-owned stylesheet references a brand font token", () => {
    // The ONE sanctioned exception is a declaration that styles the live preview of the public
    // page (a WYSIWYG block editor mirroring its published rule). It must say so on the line,
    // `// wb-preview`, so every one is greppable and reviewable; the Playwright guard then
    // proves it paints only inside a preview surface, which is the only place it is exempt.
    const hits: string[] = [];
    for (const f of files) {
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((raw, i) => {
          if (/\/\/\s*wb-preview\b/.test(raw)) return;
          const line = code(raw);
          if (BRAND_SCSS.test(line) || BRAND_VAR.test(line) || BRAND_WEIGHT.test(line))
            hits.push(`${path.relative(APP, f)}:${i + 1}  ${raw.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it("Roboto Condensed is reached only through the role token, never directly", () => {
    const hits: string[] = [];
    for (const f of files) {
      code(readFileSync(f, "utf8"))
        .split("\n")
        .forEach((line, i) => {
          if (RAW_UTIL.test(line)) hits.push(`${path.relative(APP, f)}:${i + 1}  ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });
});

describe("ADR-0106 — shared primitives let the Workbench scope bind their voice", () => {
  // A primitive the public site also renders keeps its brand voice THERE — but only if it
  // reads the voice at runtime, through a custom property the Workbench scope can rebind. A
  // compile-time `$tlr-font-body` is baked into the CSS and no scope can reach it.
  it("no shared primitive bakes a brand family in at compile time", () => {
    const hits: string[] = [];
    for (const f of walk(path.join(APP, "components", "primitives")).filter((f) => f.endsWith(".scss"))) {
      code(readFileSync(f, "utf8"))
        .split("\n")
        .forEach((line, i) => {
          if (BRAND_SCSS.test(line)) hits.push(`${path.relative(APP, f)}:${i + 1}  ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });
});

describe("ADR-0106 — the compiled Workbench CSS", () => {
  const generated = readFileSync(path.join(APP, "styles", "tokens", "_typography-generated.scss"), "utf8");
  const brandFamilies = [...generated.matchAll(/^\$tlr-font-(?:display|body):\s*"([^"]+)"/gm)].map(
    (m) => m[1],
  );
  // The live-preview surfaces (tokens/_workbench.scss) — the one place a Workbench rule may
  // name the brand, because the preview IS the public page. Read from the source of truth.
  const previewSurfaces = (
    readFileSync(path.join(APP, "styles", "tokens", "_workbench.scss"), "utf8").match(
      /^\$tlr-wb-preview-surfaces:\s*"([^"]+)"/m,
    )?.[1] ?? ""
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const inPreview = (selector: string) => previewSurfaces.some((p) => selector.includes(p));
  const compiled = (entry: string) =>
    postcss.parse(sass.compile(path.join(APP, entry), { style: "expanded", logger: sass.Logger.silent }).css);

  it("reads the site's brand families and the preview surfaces from the tokens", () => {
    expect(brandFamilies.length).toBe(2);
    expect(previewSurfaces).toContain(".tlr-sec-editor");
  });

  it("workbench.css declares no font-family that resolves to a brand face", () => {
    const hits: string[] = [];
    compiled("workbench.scss").walkDecls(/^font(-family)?$/, (d) => {
      const selector = d.parent && "selector" in d.parent ? (d.parent as postcss.Rule).selector : "";
      if (inPreview(selector)) return;
      const brandName = brandFamilies.find((b) => d.value.includes(b));
      // The body family may legitimately BE IBM Plex Sans (the house pair); the Workbench's
      // own stack is identified by its metric-matched fallback, so that is not a leak.
      const isWorkbenchStack = d.value.includes("IBM Plex Sans Fallback");
      if ((brandName && !isWorkbenchStack) || BRAND_VAR.test(d.value)) {
        const rule = d.parent && "selector" in d.parent ? (d.parent as postcss.Rule).selector : "?";
        hits.push(`${rule} { ${d.prop}: ${d.value} }`);
      }
    });
    expect(hits).toEqual([]);
  });

  it("the Workbench scope binds every shared voice to the Workbench tokens", () => {
    const bound: Record<string, string> = {};
    compiled("workbench.scss").walkRules((r) => {
      if (!/body\[data-editor\]/.test(r.selector) || /\s/.test(r.selector.trim())) return;
      r.walkDecls(/^--tlr-font-/, (d) => {
        bound[d.prop] = d.value.replace(/\s+/g, "");
      });
    });
    expect(bound).toMatchObject({
      "--tlr-font-display": "var(--tlr-wb-font)",
      "--tlr-font-body": "var(--tlr-wb-font)",
      "--tlr-font-ui": "var(--tlr-wb-font)",
      "--tlr-font-heading": "var(--tlr-wb-font)",
      "--tlr-font-chrome": "var(--tlr-wb-font)",
      "--tlr-font-util": "var(--tlr-wb-font-util)",
    });
  });

  it("app.css rules scoped to the Workbench name no brand face", () => {
    const hits: string[] = [];
    compiled("app.scss").walkRules((r) => {
      const wb = /\[data-editor\]|\.tlr-admin\b|\.tlr-wb-/.test(r.selector.replace(/:not\([^)]*\)/g, ""));
      if (!wb || inPreview(r.selector)) return;
      r.walkDecls(/^font(-family)?$/, (d) => {
        if (brandFamilies.some((b) => d.value.includes(b)) || BRAND_VAR.test(d.value))
          hits.push(`${r.selector} { ${d.prop}: ${d.value} }`);
      });
    });
    expect(hits).toEqual([]);
  });
});
