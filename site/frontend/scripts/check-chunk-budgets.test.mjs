// The chunk-budget gate's own tests (C-16). A gate nobody tested can be narrowed to measuring
// nothing and keep printing "holds" — so every red path is pinned here, each against a
// synthetic manifest whose sizes are known.

import { describe, expect, it } from "vitest";

import { evaluateBudgets } from "./check-chunk-budgets.mjs";

const SIZES = {
  "/assets/entry.js": 50_000,
  "/assets/vendor.js": 10_000,
  "/assets/root.js": 3_000,
  "/assets/primitives.js": 3_700,
  "/assets/analytics.js": 9_000,
  "/assets/analytics-helper.js": 1_500,
  "/assets/users.js": 4_000,
  "/assets/analytics.css": 1_900,
  "/assets/primitives.css": 2_000,
};
const sizeOf = (p) => SIZES[p.replace(/#$/, "")];

function manifest(over = {}) {
  return {
    entry: {
      module: "/assets/entry.js",
      imports: ["/assets/vendor.js"],
      css: [],
    },
    routes: {
      root: {
        id: "root",
        module: "/assets/root.js",
        imports: ["/assets/vendor.js"],
        css: [],
      },
      "routes/workbench.users": {
        module: "/assets/users.js",
        imports: ["/assets/vendor.js", "/assets/primitives.js"],
        css: ["/assets/primitives.css"],
      },
      "routes/workbench.analytics": {
        module: "/assets/analytics.js",
        imports: ["/assets/vendor.js", "/assets/primitives.js", "/assets/analytics-helper.js"],
        css: ["/assets/primitives.css", "/assets/analytics.css#"],
      },
      ...over,
    },
  };
}

const budgets = (jsMaxGz = 14_336, extra = {}) => ({
  initialMaxGz: 204_800,
  newSharedChunkMaxGz: 2_048,
  cssMaxGz: 4_096,
  routes: { "routes/workbench.analytics": { jsMaxGz }, ...extra },
});

describe("check-chunk-budgets", () => {
  it("counts the route's own chunks and exempts what other routes already pay for", () => {
    const r = evaluateBudgets({
      manifest: manifest(),
      sizeOf,
      budgets: budgets(),
    });
    expect(r.failures).toEqual([]);
    // 9,000 + 1,500 = 10.3 KB; primitives (users pays) and vendor (initial) are exempt.
    expect(r.lines.find((l) => l.startsWith("routes/workbench.analytics"))).toContain("10.3 KB gz / 14.0 KB");
    expect(r.lines.find((l) => l.startsWith("routes/workbench.analytics CSS"))).toContain("1.9 KB gz");
  });

  it("goes red when the route is over its budget", () => {
    const r = evaluateBudgets({
      manifest: manifest(),
      sizeOf,
      budgets: budgets(10_000),
    });
    expect(r.failures).toEqual(["routes/workbench.analytics: 10.3 KB > 9.8 KB"]);
  });

  it("goes red when route CSS is over budget", () => {
    const r = evaluateBudgets({
      manifest: manifest(),
      sizeOf: (p) => (p.includes("analytics.css") ? 5_000 : sizeOf(p)),
      budgets: budgets(),
    });
    expect(r.failures).toEqual(["routes/workbench.analytics: route CSS 4.9 KB > 4.0 KB"]);
  });

  it("budgets CSS per route: one route's sheet never counts against another", () => {
    // Summed, 3.5 + 3.5 = 7 KB would fail a 4 KB number; per route each holds (Cesar, S5).
    const m = manifest({
      "routes/workbench.analytics.statements.$month": {
        module: "/assets/statement.js",
        imports: ["/assets/vendor.js"],
        css: ["/assets/statement.css"],
      },
    });
    const sizes = (p) =>
      p.includes("analytics.css") || p.includes("statement.css")
        ? 3_500
        : p.includes("statement.js")
          ? 1_000
          : sizeOf(p);
    const b = budgets();
    b.routes["routes/workbench.analytics.statements.$month"] = {
      jsMaxGz: 6_144,
      cssMaxGz: 4_096,
    };
    expect(evaluateBudgets({ manifest: m, sizeOf: sizes, budgets: b }).failures).toEqual([]);
    b.routes["routes/workbench.analytics.statements.$month"].cssMaxGz = 2_048;
    expect(evaluateBudgets({ manifest: m, sizeOf: sizes, budgets: b }).failures).toEqual([
      "routes/workbench.analytics.statements.$month: route CSS 3.4 KB > 2.0 KB",
    ]);
  });

  it("goes red when a budgeted route id doesn't exist, unless it is marked pending", () => {
    const typo = evaluateBudgets({
      manifest: manifest(),
      sizeOf,
      budgets: budgets(14_336, { "routes/workbench.analytic": { jsMaxGz: 1 } }),
    });
    expect(typo.failures).toEqual([
      "routes/workbench.analytic: no such route in the build — a budget that measures nothing",
    ]);
    const pending = evaluateBudgets({
      manifest: manifest(),
      sizeOf,
      budgets: budgets(14_336, { "routes/x": { jsMaxGz: 1, pending: "S5" } }),
    });
    expect(pending.failures).toEqual([]);
    expect(pending.lines).toContain("routes/x: not built yet (S5)");
  });

  it("goes red when the initial bundle passes its ceiling", () => {
    const r = evaluateBudgets({
      manifest: manifest(),
      sizeOf,
      budgets: { ...budgets(), initialMaxGz: 60_000 },
    });
    expect(r.failures).toEqual(["initial bundle 61.5 KB > 58.6 KB"]);
  });

  it("goes red when root pulls a budgeted route into the initial bundle (the +0 rule)", () => {
    const m = manifest();
    m.routes.root.imports.push("/assets/analytics.js");
    const r = evaluateBudgets({ manifest: m, sizeOf, budgets: budgets() });
    expect(r.failures).toContain("routes/workbench.analytics: its module is in the initial bundle");
  });

  it("goes red on a walk that measured nothing", () => {
    const m = manifest();
    m.routes["routes/workbench.users"].imports.push("/assets/analytics.js", "/assets/analytics-helper.js");
    const r = evaluateBudgets({ manifest: m, sizeOf, budgets: budgets() });
    expect(r.failures).toEqual([
      "routes/workbench.analytics: counted zero chunks — the walk found nothing to measure",
    ]);
  });
});
