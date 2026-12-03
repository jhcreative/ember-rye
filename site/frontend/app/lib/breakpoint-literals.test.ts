// THE BREAKPOINT GUARD (BACKLOG-0056). No literal breakpoint is written inside a media or
// container condition anywhere outside the token and mixin files.
//
// WHAT IT DEFENDS AGAINST. Two breakpoint systems run in this tree (styles/mixins/
// _breakpoints.scss explains both). When 0054 went looking for "the last two" hand-written
// values it found twenty-seven, and four of them were the shared tokens themselves written
// out by hand — still matching, so invisible, and exactly the shape of the 40px drift the
// doctrine file records. A doctrine nobody can check is a rule nobody keeps; this is the
// check.
//
// WHAT IT ALLOWS, and why each allowance is narrow:
//   • a token — `$tlr-breakpoint-*` or `$tlr-compose-*` — alone or with a BOUNDARY offset of
//     exactly `1px` or `0.02px`. Those two offsets are boundary semantics ("strictly below
//     1024"), not new numbers; any other offset is a fifth breakpoint wearing a token's name.
//   • a LOCAL variable on the register below — a threshold only one composition asks, named
//     and reasoned where it is declared (0054's precedent). Adding one means editing this
//     file, which is the point: it is a review stop, not a silent pass.
//   • in TypeScript, a media string built from `lib/breakpoints.ts` by interpolation.
//
// The second half checks the TS mirror against the SCSS tokens, so the two sources cannot
// disagree the way a hand-written copy eventually does.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BREAKPOINT_DESKTOP,
  BREAKPOINT_MOBILE,
  BREAKPOINT_WIDE,
  COMPOSE_PHONE,
  COMPOSE_TABLET,
} from "./breakpoints";

const APP = fileURLToPath(new URL("..", import.meta.url));
const REPO = join(APP, "..", "..", "..");
const MODULES = join(REPO, "modules");

// The two files the numbers are allowed to live in. Everything else reads them.
const HOME = [
  join(APP, "styles", "tokens") + sep,
  join(APP, "styles", "mixins") + sep,
];
const TS_HOME = join(APP, "lib", "breakpoints.ts");

// The register of local thresholds — file (relative to the repo root) → variable.
const LOCAL_REGISTER: Record<string, string[]> = {
  // Three code columns need ~1100px; 1024 wraps CSS mid-rule (BACKLOG-0054).
  "templates/frontend-react/app/components/feeds/FeedComposer.module.scss": [
    "$editors-three-col-min",
  ],
  // A CONTAINER threshold — the footer's own width, the intrinsic answer the doctrine prefers.
  // The slider's arrows move outside the track once a full content column leaves room beside it
  // (BACKLOG-0560): the content width plus an arrow's breadth each side, derived from the token.
  // A feed rail of two to five cards fits its column once each card can be 14rem wide
  // (BACKLOG-0562): count × 14rem plus the gaps, container queries on the slider.
  "templates/frontend-react/app/app.scss": [
    "$fine-print-columns-min",
    "$slider-arrows-out-min",
    "$feed-fit-2",
    "$feed-fit-3",
    "$feed-fit-4",
    "$feed-fit-5",
  ],
  // cart.scss's $cart-paying-sheet-max left with the 640px paying drawer it served (BACKLOG-0368).
};

const TOKEN = /^\$tlr-(breakpoint|compose)-[a-z-]+$/;
const TOKEN_WITH_OFFSET =
  /\$tlr-(?:breakpoint|compose)-[a-z-]+\s*[-+]\s*(?:1px|0\.02px)\b/g;
const PX = /\d+(?:\.\d+)?px\b/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "build" || name.startsWith("."))
      return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function moduleFrontends(): string[] {
  return readdirSync(MODULES)
    .map((m) => join(MODULES, m, "frontend-react"))
    .filter((d) => {
      try {
        return statSync(d).isDirectory();
      } catch {
        return false;
      }
    });
}

const files = [APP, ...moduleFrontends()].flatMap(walk);

/** Blank out comments, keeping line numbers. `//` only counts at a line start or after
 *  whitespace, so a `url(https://…)` is not cut in half. */
function stripScssComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/.*$/gm, "$1");
}

export function scssViolations(
  src: string,
  allowed: string[] = [],
): { line: number; condition: string; why: string }[] {
  const code = stripScssComments(src);
  const out: { line: number; condition: string; why: string }[] = [];
  for (const m of code.matchAll(/@(media|container)\b([^{;]*)\{/g)) {
    const condition = m[2].replace(/\s+/g, " ").trim();
    const line = code.slice(0, m.index).split("\n").length;
    const rest = condition.replace(TOKEN_WITH_OFFSET, "TOKEN");
    // Sass evaluates a variable in a @media condition but NOT in a @container one — there it is
    // emitted as the text `$name`, which lightningcss rejects and a browser would ignore. So a
    // container condition must interpolate. (Learned writing this guard: the footer's 720 went
    // out as `$fine-print-columns-min` until the before/after compile caught it.)
    if (
      m[1] === "container" &&
      /(^|[^{])\$[\w-]+/.test(condition.replace(/#\{[^}]*\}/g, ""))
    ) {
      out.push({
        line,
        condition,
        why: "a @container condition must interpolate: #{$var}",
      });
      continue;
    }
    if (PX.test(rest)) {
      out.push({ line, condition, why: "literal px in the condition" });
      continue;
    }
    for (const v of rest.match(/\$[\w-]+/g) ?? []) {
      if (!TOKEN.test(v) && !allowed.includes(v))
        out.push({
          line,
          condition,
          why: `${v} is not a token or a registered local`,
        });
    }
  }
  return out;
}

// A width/height media feature with a digit after the colon, inside any TS source text.
const TS_LITERAL = /\((?:min|max)-(?:width|height)\s*:\s*\d/;

describe("BACKLOG-0056 — no literal breakpoint outside the token and mixin files", () => {
  it("finds the files it claims to scan (a guard over nothing reads as green)", () => {
    const scss = files.filter((f) => f.endsWith(".scss"));
    expect(scss.length).toBeGreaterThan(50);
    expect(scss.some((f) => f.includes(`${sep}modules${sep}ecom${sep}`))).toBe(
      true,
    );
  });

  it("SCSS: every @media / @container condition reads a token, a mixin or a registered local", () => {
    const found: string[] = [];
    for (const f of files) {
      if (!f.endsWith(".scss") || HOME.some((h) => f.startsWith(h))) continue;
      const rel = relative(REPO, f).split(sep).join("/");
      for (const v of scssViolations(
        readFileSync(f, "utf8"),
        LOCAL_REGISTER[rel],
      ))
        found.push(`${rel}:${v.line}  ${v.condition}  — ${v.why}`);
    }
    expect(found).toEqual([]);
  });

  it("TS: no media-query string writes a width as a number", () => {
    const found: string[] = [];
    for (const f of files) {
      if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f) || f === TS_HOME)
        continue;
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((text, i) => {
          if (/^\s*(\/\/|\*)/.test(text)) return; // prose may quote a query
          if (TS_LITERAL.test(text))
            found.push(`${relative(REPO, f)}:${i + 1}  ${text.trim()}`);
        });
    }
    expect(found).toEqual([]);
  });

  it("the guard itself: catches a literal, a stray offset and an unregistered local", () => {
    expect(scssViolations("@media (max-width: 599px) {}")).toHaveLength(1);
    expect(
      scssViolations("@media (max-width: ($tlr-compose-phone - 100px)) {}"),
    ).toHaveLength(1);
    expect(scssViolations("@media (min-width: $my-own) {}")).toHaveLength(1);
    expect(
      scssViolations(
        "@container x (max-width: #{$tlr-breakpoint-mobile - 1px}) {}",
      ),
    ).toEqual([]);
    expect(
      scssViolations(
        "@media (max-width: ($tlr-breakpoint-desktop - 0.02px)) {}",
      ),
    ).toEqual([]);
    expect(scssViolations("// @media (max-width: 599px) {\n")).toEqual([]);
    expect(
      scssViolations("@container f (min-width: $mine) {}", ["$mine"]),
    ).toHaveLength(1);
    expect(
      scssViolations("@container f (min-width: #{$mine}) {}", ["$mine"]),
    ).toEqual([]);
    expect(scssViolations("@media (min-width: $mine) {}", ["$mine"])).toEqual(
      [],
    );
  });

  it("the TS mirror says what the SCSS tokens say", () => {
    const layout = readFileSync(
      join(APP, "styles", "tokens", "_layout.scss"),
      "utf8",
    );
    const token = (name: string) => {
      const m = layout.match(new RegExp(`^\\$${name}:\\s*(\\d+)px;`, "m"));
      if (!m) throw new Error(`$${name} not found in _layout.scss`);
      return Number(m[1]);
    };
    expect({
      mobile: BREAKPOINT_MOBILE,
      desktop: BREAKPOINT_DESKTOP,
      wide: BREAKPOINT_WIDE,
      phone: COMPOSE_PHONE,
      tablet: COMPOSE_TABLET,
    }).toEqual({
      mobile: token("tlr-breakpoint-mobile"),
      desktop: token("tlr-breakpoint-desktop"),
      wide: token("tlr-breakpoint-wide"),
      phone: token("tlr-compose-phone"),
      tablet: token("tlr-compose-tablet"),
    });
  });
});
