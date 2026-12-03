/**
 * BACKLOG-0240 — the require-fetch-timeout rule's SCOPE, tested through the real config.
 *
 * WHY THIS EXISTS. The rule's own RuleTester suite proves what the rule reports on a string.
 * It cannot prove WHERE the rule runs, and the scope is exactly how the rule stopped short:
 * it was wired to `app/**\/*.server.ts` and `server.js`, and eight public route loaders
 * (robots, sitemap, both RSS feeds, the tag view, and the auth actions) called `fetch` with no
 * signal, unseen. A route loader is server code too. This test lints a file AT a route path
 * with the repo's own eslint.config.js, so narrowing the `files` glob again turns it red.
 *
 * Workbench routes were out of scope until BACKLOG-0257 bounded their 44 fetches; the workbench
 * cases pin that they are covered now, so narrowing the glob again is a visible change here.
 */
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: new URL("..", import.meta.url).pathname });
const LOADER =
  "export async function loader({ context }) { return fetch(`${context.apiUrl}/api/x`); }\n";

async function ruleHits(filePath) {
  const [res] = await eslint.lintText(LOADER, { filePath });
  return res.messages.filter((m) => m.ruleId === "local/require-fetch-timeout")
    .length;
}

describe("require-fetch-timeout runs on public route modules (BACKLOG-0240)", () => {
  it("reports an unbounded fetch in a public route loader", async () => {
    expect(await ruleHits("app/routes/robots.tsx")).toBe(1);
  });
  it("reports it in a nested public route file too", async () => {
    expect(await ruleHits("app/routes/rss.tag.$slug.tsx")).toBe(1);
  });
  it("still reports in *.server.ts", async () => {
    expect(await ruleHits("app/lib/anything.server.ts")).toBe(1);
  });
  it("runs on workbench routes too (BACKLOG-0257)", async () => {
    expect(await ruleHits("app/routes/workbench.pages.tsx")).toBe(1);
    expect(await ruleHits("app/routes/workbench.$slug.tsx")).toBe(1);
  });
  it("runs on the Traffic tab's routes (BACKLOG-0265)", async () => {
    expect(await ruleHits("app/routes/workbench.analytics.tsx")).toBe(1);
    expect(await ruleHits("app/routes/workbench.analytics.statements.$month.tsx")).toBe(1);
  });
});
