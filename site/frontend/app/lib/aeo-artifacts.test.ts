import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildAgentPermissions,
  buildAgentsMd,
  buildLlmsTxt,
  buildSkillMd,
  publicActionsFor,
  type AeoSite,
} from "./aeo-artifacts";
import {
  AEO_CACHE_MS,
  AeoUnavailable,
  aeoArtifactResponse,
  loadAeoSite,
  resetAeoCacheForTest,
} from "./aeo-artifacts.server";

// BACKLOG-0210 — the AEO artifacts describe the CLIENT's site, never the agency that built it.

const ADMIN = "create@johnhiemstra.com";
const API = "http://backend:8000";

const site: AeoSite = {
  name: "Rockstar Blends",
  domain: "rockstarblends.com",
  summary: "Botanical blends for women in midlife, made in small batches.",
  contactEmail: "heather@rockstarblends.com",
  pages: [
    { title: "About", path: "about" },
    { title: "[Draft] Notes", path: "notes" },
    { title: "Rockstar Woman", path: "shop/rockstar-woman" },
  ],
  feeds: [
    { title: "Rockstar Blends — all posts", path: "rss/blog" },
    { title: "Podcast", path: "rss/tag/podcast" },
  ],
  publicActions: { purchase: true, subscribe: true },
};

const bare: AeoSite = {
  ...site,
  summary: null,
  contactEmail: null,
  feeds: [],
  publicActions: { purchase: false, subscribe: false },
};

function all(s: AeoSite): string[] {
  return [buildLlmsTxt(s), buildAgentsMd(s), buildSkillMd(s), buildAgentPermissions(s)];
}

describe("buildLlmsTxt", () => {
  it("opens with the site's own summary, not platform boilerplate", () => {
    const txt = buildLlmsTxt(site);
    expect(txt.startsWith("# Rockstar Blends\n\n> Botanical blends for women")).toBe(true);
    expect(txt).not.toMatch(/Tailor|JHC|built and delivered/);
  });

  it("omits the summary line when the home page has no description — never a generic one", () => {
    expect(buildLlmsTxt(bare)).not.toContain("\n> ");
  });

  it("lists every page and feed as a Markdown link, escaping brackets in titles", () => {
    const txt = buildLlmsTxt(site);
    expect(txt).toContain("- [About](https://rockstarblends.com/about)");
    expect(txt).toContain("- [\\[Draft\\] Notes](https://rockstarblends.com/notes)");
    expect(txt).toContain("## Feeds (RSS)\n- [Rockstar Blends — all posts](https://rockstarblends.com/rss/blog)");
    expect(txt).toContain("- [Podcast](https://rockstarblends.com/rss/tag/podcast)");
  });

  it("has no Feeds section when no feed has items", () => {
    expect(buildLlmsTxt(bare)).not.toContain("## Feeds");
  });

  it("links the other three artifacts", () => {
    const txt = buildLlmsTxt(site);
    for (const f of ["AGENTS.md", "skill.md", "agent-permissions.json"]) {
      expect(txt).toContain(`(https://rockstarblends.com/${f})`);
    }
  });
});

describe("the contact line", () => {
  it("is the site's contact email in every artifact that carries one", () => {
    expect(buildLlmsTxt(site)).toContain("## Contact\n- heather@rockstarblends.com");
    expect(buildAgentsMd(site)).toContain("- Contact: heather@rockstarblends.com");
    expect(JSON.parse(buildAgentPermissions(site)).contact).toBe("heather@rockstarblends.com");
  });

  it("is absent — not a fallback — when the site has no contact email", () => {
    for (const out of all(bare)) {
      expect(out).not.toMatch(/contact/i);
      expect(out).not.toContain("@");
    }
  });
});

describe("skill.md and agent-permissions.json", () => {
  it("skill.md claims read, search and feeds, and that editing needs a signed-in account", () => {
    const md = buildSkillMd(site);
    expect(md).toContain("# Rockstar Blends Capabilities");
    expect(md).toContain("GET https://rockstarblends.com/api/search?q={query}");
    expect(md).toContain("Follow new content");
    expect(buildSkillMd(bare)).not.toContain("Follow new content");
    expect(md).toContain("Edit content or manage accounts: requires a signed-in site account");
    expect(md).not.toContain("not available to agents");
  });

  it("agent-permissions.json is valid JSON and declares no rate limit it does not enforce", () => {
    const doc = JSON.parse(buildAgentPermissions(site));
    expect(doc.allow_agents).toBe(true);
    expect(doc.allowed_operations).toEqual(["read", "search", "purchase", "subscribe"]);
    expect(doc.restricted_operations).toEqual(["write", "delete"]);
    expect(doc).not.toHaveProperty("rate_limit");
  });
});

// BACKLOG-0241 — the artifacts state only what the site enforces. Guest checkout (Ecom) and the
// newsletter signup (Email) take no account, so on an instance that installs them neither may be
// called "restricted", and "every write requires an account" is false. One case per combination.
describe("agent-facing statements follow the installed modules (BACKLOG-0241)", () => {
  const combos: Array<[string, string[], { purchase: boolean; subscribe: boolean }]> = [
    ["core only", [], { purchase: false, subscribe: false }],
    ["email (always installed, ADR-0068)", ["email"], { purchase: false, subscribe: true }],
    ["ecom without email", ["ecom"], { purchase: true, subscribe: false }],
    ["blog + email + ecom + providers", ["blog", "email", "ecom", "providers"], { purchase: true, subscribe: true }],
  ];

  it.each(combos)("%s → the derived public actions", (_label, keys, want) => {
    expect(publicActionsFor(keys)).toEqual(want);
  });

  it.each(combos)("%s → agent-permissions.json says exactly that", (_label, keys, want) => {
    const doc = JSON.parse(buildAgentPermissions({ ...site, publicActions: publicActionsFor(keys) }));
    expect(doc.restricted_operations).not.toContain("purchase");
    expect(doc.allowed_operations.includes("purchase")).toBe(want.purchase);
    expect(doc.allowed_operations.includes("subscribe")).toBe(want.subscribe);
    expect(doc.authentication.includes("guest checkout")).toBe(want.purchase);
    expect(doc.authentication.includes("newsletter signup")).toBe(want.subscribe);
    expect(doc.authentication).toContain("editing content and managing accounts require a signed-in site account");
    expect(doc.authentication).not.toMatch(/write operations require/);
  });

  it.each(combos)("%s → skill.md names each public action only when it exists", (_label, keys, want) => {
    const md = buildSkillMd({ ...site, publicActions: publicActionsFor(keys) });
    expect(md.includes("guest checkout; no account is needed")).toBe(want.purchase);
    expect(md.includes("newsletter signup form is public")).toBe(want.subscribe);
    expect(md).not.toMatch(/purchase[^\n]*not available/i);
  });

  it("the authentication line reads as prose for one, two and three no-account actions", () => {
    const one = JSON.parse(buildAgentPermissions(bare)).authentication;
    expect(one.startsWith("none for read and search;")).toBe(true);
    const three = JSON.parse(buildAgentPermissions(site)).authentication;
    expect(three.startsWith("none for read, search, guest checkout and newsletter signup;")).toBe(true);
  });
});

// A fake backend: an RSB-like site whose product tag has pages but an empty feed. It answers
// both the per-tag feed reads (what the pre-0236 loader made) and the one summary read, so the
// same test can be run against either loader and count what each asks for.
function stubBackend(
  settings: Record<string, unknown>,
  opts: { extraTags?: number; fail?: Record<string, number | "throw"> } = {},
) {
  const tags = [
    { slug: "podcast", name: "Podcast", items: 1 },
    { slug: "rockstar-woman", name: "Rockstar Woman", items: 0 },
    ...Array.from({ length: opts.extraTags ?? 0 }, (_, i) => ({ slug: `t${i}`, name: `T${i}`, items: 0 })),
  ];
  const routes: Record<string, unknown> = {
    "/api/site-settings": settings,
    "/api/pages": [
      { slug: "home", title: "Home", is_home: true, parent_slug: null, meta_description: "  Botanical blends.  " },
      { slug: "about", title: "About", is_home: false, parent_slug: null },
      { slug: "rockstar-woman", title: "Rockstar Woman", is_home: false, parent_slug: "shop" },
    ],
    "/api/modules/blog/feed": { items: [{ title: "p1" }] },
    "/api/tags": tags.map(({ slug, name }) => ({ slug, name })),
    "/api/feeds/tags": tags.map(({ slug, name, items }) => ({ slug, name, item_count: items })),
  };
  for (const t of tags) routes[`/api/feeds/tag/${t.slug}`] = { items: Array(t.items).fill({ title: "e" }) };
  const fetchMock = vi.fn(async (input: string) => {
    const path = input.replace(API, "");
    const f = opts.fail?.[path];
    if (f === "throw") throw new Error("The operation was aborted due to timeout");
    if (typeof f === "number") return new Response("x", { status: f });
    if (!(path in routes)) return new Response("nope", { status: 404 });
    return new Response(JSON.stringify(routes[path]), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetAeoCacheForTest();
});

describe("loadAeoSite", () => {
  const env = {
    PUBLIC_SITE_NAME: "Rockstar",
    PUBLIC_SITE_DOMAIN: "rockstarblends.com",
    PUBLIC_ADMIN_EMAIL: ADMIN,
  };

  it("takes summary from the home description, contact from site settings, and only non-empty feeds", async () => {
    stubBackend({ site_title: "Rockstar", site_subtitle: "Blends", contact_email: "heather@rockstarblends.com" });
    const s = await loadAeoSite(API, env);
    expect(s.name).toBe("Rockstar Blends");
    expect(s.summary).toBe("Botanical blends.");
    expect(s.contactEmail).toBe("heather@rockstarblends.com");
    expect(s.pages).toEqual([
      { title: "About", path: "about" },
      { title: "Rockstar Woman", path: "shop/rockstar-woman" },
    ]);
    expect(s.feeds.map((f) => f.path)).toEqual(["rss/blog", "rss/tag/podcast"]);
    // BACKLOG-0241: the public actions come from the installed-module registry, not a fetch. The
    // template's registry is empty (a scaffold injects rows), so the template states neither.
    expect(s.publicActions).toEqual({ purchase: false, subscribe: false });
  });

  // BACKLOG-0236 AC-3 replaced the old rule here ("degrades to the env name and nothing else").
  // That degradation is what served RSB a 377-byte llms.txt with 200 and a one-hour cache.
  it("refuses to build — never a stub — when the API is down", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    await expect(loadAeoSite(API, env)).rejects.toBeInstanceOf(AeoUnavailable);
  });

  // THE AC: no instance built for a client emits the JHC admin address in any public artifact.
  it("never emits the admin account's address, with or without a site contact", async () => {
    for (const contact of ["heather@rockstarblends.com", null]) {
      stubBackend({ site_title: "Rockstar Blends", contact_email: contact });
      const s = await loadAeoSite(API, env);
      for (const out of all(s)) expect(out).not.toContain(ADMIN);
    }
  });

  it("no AEO route reads PUBLIC_ADMIN_EMAIL (source guard)", () => {
    for (const f of ["llms.tsx", "agents.tsx", "skill.tsx", "agent-permissions.tsx"]) {
      const src = readFileSync(fileURLToPath(new URL(`../routes/${f}`, import.meta.url)), "utf8");
      expect(src).not.toContain("PUBLIC_ADMIN_EMAIL");
    }
    const lib = readFileSync(fileURLToPath(new URL("./aeo-artifacts.server.ts", import.meta.url)), "utf8");
    expect(lib.replace(/\/\/.*$/gm, "")).not.toContain("PUBLIC_ADMIN_EMAIL");
  });
});

// BACKLOG-0236 — the AEO artifacts exhausted the DB pool: ~27 backend reads per request, rebuilt
// on every request, and a failed read served as an empty 200 with a one-hour cache.
describe("loadAeoSite under load (BACKLOG-0236)", () => {
  const env = { PUBLIC_SITE_NAME: "Rockstar", PUBLIC_SITE_DOMAIN: "rockstarblends.com" };
  const settings = { site_title: "Rockstar Blends", contact_email: "heather@rockstarblends.com" };

  it("AC-1: the four artifacts fetched together cost ONE build (single-flight)", async () => {
    const f = stubBackend(settings, { extraTags: 21 });
    const sites = await Promise.all(Array.from({ length: 8 }, () => loadAeoSite(API, env)));
    expect(f).toHaveBeenCalledTimes(4);
    for (const s of sites) expect(s).toBe(sites[0]);
  });

  it("AC-1: a built description is reused inside the window and rebuilt after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = stubBackend(settings);
    await loadAeoSite(API, env);
    vi.setSystemTime(Date.now() + AEO_CACHE_MS - 1_000);
    await loadAeoSite(API, env);
    expect(f).toHaveBeenCalledTimes(4);
    vi.setSystemTime(Date.now() + 2_000);
    await loadAeoSite(API, env);
    expect(f).toHaveBeenCalledTimes(8);
  });

  it("AC-2: the number of backend reads per build does not grow with the number of tags", async () => {
    const few = stubBackend(settings, { extraTags: 0 });
    await loadAeoSite(API, env);
    const fewCalls = few.mock.calls.length;
    resetAeoCacheForTest();
    const many = stubBackend(settings, { extraTags: 40 });
    const s = await loadAeoSite(API, env);
    expect(many.mock.calls.length).toBe(fewCalls);
    expect(fewCalls).toBe(4);
    expect(s.feeds.map((x) => x.path)).toEqual(["rss/blog", "rss/tag/podcast"]);
  });

  it.each([
    ["/api/site-settings", 500],
    ["/api/pages", "throw"],
    ["/api/feeds/tags", 503],
    ["/api/modules/blog/feed", "throw"],
  ] as const)("AC-3: %s failing (%s) makes the build unavailable, not partial", async (path, how) => {
    stubBackend(settings, { fail: { [path]: how } });
    await expect(loadAeoSite(API, env)).rejects.toBeInstanceOf(AeoUnavailable);
  });

  it("AC-3: a blog feed that is absent (404: no Blog module) is not a failure", async () => {
    stubBackend(settings, { fail: { "/api/modules/blog/feed": 404 } });
    const s = await loadAeoSite(API, env);
    expect(s.feeds.map((x) => x.path)).toEqual(["rss/tag/podcast"]);
  });

  it("AC-3: a failed build is not cached — the next request tries again", async () => {
    stubBackend(settings, { fail: { "/api/pages": 500 } });
    await expect(loadAeoSite(API, env)).rejects.toBeInstanceOf(AeoUnavailable);
    const f = stubBackend(settings);
    await expect(loadAeoSite(API, env)).resolves.toMatchObject({ summary: "Botanical blends." });
    expect(f).toHaveBeenCalledTimes(4);
  });

  it("AC-3: the artifact is 503 no-store when the description cannot be built, 200 cached when it can", async () => {
    stubBackend(settings, { fail: { "/api/site-settings": "throw" } });
    const down = await aeoArtifactResponse(API, env, buildLlmsTxt, "text/plain; charset=utf-8");
    expect(down.status).toBe(503);
    expect(down.headers.get("cache-control")).toBe("no-store");
    expect(await down.text()).not.toContain("Rockstar");

    stubBackend(settings);
    const up = await aeoArtifactResponse(API, env, buildLlmsTxt, "text/plain; charset=utf-8");
    expect(up.status).toBe(200);
    expect(up.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await up.text()).toContain("Botanical blends.");
  });

  it("every AEO route serves through the shared response (source guard)", () => {
    for (const f of ["llms.tsx", "agents.tsx", "skill.tsx", "agent-permissions.tsx"]) {
      const src = readFileSync(fileURLToPath(new URL(`../routes/${f}`, import.meta.url)), "utf8");
      expect(src).toContain("aeoArtifactResponse(");
      expect(src).not.toContain("loadAeoSite(");
    }
  });
});
