// The AEO artifact set (behavior-contract C-8, PQ-1): llms.txt, AGENTS.md, skill.md and
// agent-permissions.json, built from ONE description of the site so the four files cannot
// disagree with each other or with the pages they describe.
//
// BACKLOG-0210 (Madi, AC-8 audit of rsb-992, 2026-09-23). Until this module the two artifacts
// that existed were platform boilerplate: llms.txt opened "a site built and delivered by JHC on
// the Tailor platform" and both files named `PUBLIC_ADMIN_EMAIL` — the account that BUILT the
// site (create@johnhiemstra.com on every client build) — as the site's contact. The file an
// answer engine reads first sent Rockstar Blends' customers to the agency. The rules now:
//
//   - The contact is the site's own `contact_email` (Site tab), the same value the
//     Organization JSON-LD prints. No contact set → no contact line. The admin account is
//     never a fallback: a missing line is honest, the builder's inbox is not (PQ-5).
//   - The one-line summary is the HOME PAGE's meta description — the sentence the site
//     already says about itself in its own <meta name="description">. One source, so the
//     artifact follows every rewrite of the home description (Madi's F-3) with no second
//     field to keep in step. No description → no summary line, never a generic one.
//   - A feed is listed only when it has items. 17 of 23 advertised feeds on rsb-992 were
//     empty (product tags carry pages, not feed items), and a list of empty feeds tells an
//     agent the site publishes on topics it does not.
//
// Pure functions of `AeoSite`; the fetching lives in aeo-artifacts.server.ts.

/** One public page, titled, with its path relative to the site root (no leading slash). */
export type AeoPage = { title: string; path: string };

/** One syndication feed that has at least one item. */
export type AeoFeed = { title: string; path: string };

export type AeoSite = {
  /** The resolved wordmark (ADR-0069) — the name every page prints. */
  name: string;
  /** Bare domain (PUBLIC_SITE_DOMAIN), e.g. `rockstarblends.com`. */
  domain: string;
  /** The home page's meta description, trimmed; null when the site has none. */
  summary: string | null;
  /** `site_settings.contact_email`; null when unset. NEVER the admin account. */
  contactEmail: string | null;
  /** Published, non-home pages, sorted by the caller. */
  pages: AeoPage[];
  /** Feeds with at least one item, whole-blog first. */
  feeds: AeoFeed[];
  /** What a visitor may do without an account, from the installed modules (BACKLOG-0241). */
  publicActions: PublicActions;
};

/**
 * BACKLOG-0241 — the public actions this instance actually serves without an account. Guest
 * checkout exists when the Ecom module is installed (`POST /api/modules/ecom/checkout` and
 * `/pay` take no session); newsletter signup exists when Email is (`POST /api/modules/email/signup`,
 * rate-limited, no session). The artifacts used to call purchase "restricted" and every write
 * "account-only" on sites where a guest could do both — a statement the site did not enforce.
 */
export type PublicActions = { purchase: boolean; subscribe: boolean };

/** Derived from the installed-module keys (the frontend registry, `app/modules/index.ts`). */
export function publicActionsFor(moduleKeys: readonly string[]): PublicActions {
  return { purchase: moduleKeys.includes("ecom"), subscribe: moduleKeys.includes("email") };
}

function url(site: AeoSite, path: string): string {
  return `https://${site.domain}/${path}`;
}

// Markdown link text must not close its own bracket. A page titled "[Draft] Notes" would
// otherwise end the link early; the brackets are escaped, not stripped, so the title reads
// the same.
function linkText(s: string): string {
  return s.replace(/[[\]]/g, (c) => `\\${c}`);
}

/**
 * llms.txt — the Markdown orientation file. EVERY URL IS A MARKDOWN LINK (`- [Title](url)`):
 * a consumer parsing it as Markdown sees no links in the bare-URL form, and Lighthouse's
 * Agentic Browsing audit failed the file for exactly that (2026-07-29).
 */
export function buildLlmsTxt(site: AeoSite): string {
  const out: string[] = [`# ${site.name}`, ""];
  if (site.summary) out.push(`> ${site.summary}`, "");

  out.push("## Pages", `- [Home](${url(site, "")})`);
  for (const p of site.pages) out.push(`- [${linkText(p.title)}](${url(site, p.path)})`);
  out.push(`- [Sitemap](${url(site, "sitemap.xml")})`, "");

  if (site.feeds.length > 0) {
    out.push("## Feeds (RSS)");
    for (const f of site.feeds) out.push(`- [${linkText(f.title)}](${url(site, f.path)})`);
    out.push("");
  }

  out.push(
    "## For agents",
    `- [AGENTS.md](${url(site, "AGENTS.md")}): how to read this site`,
    `- [skill.md](${url(site, "skill.md")}): what an agent can do here`,
    `- [agent-permissions.json](${url(site, "agent-permissions.json")}): access rules`,
    "",
  );

  if (site.contactEmail) out.push("## Contact", `- ${site.contactEmail}`, "");
  return out.join("\n");
}

/** AGENTS.md — how an agent should read this site. */
export function buildAgentsMd(site: AeoSite): string {
  const out: string[] = [`# AGENTS.md — ${site.name}`, ""];
  if (site.summary) out.push(site.summary, "");
  out.push(
    "This site is server-rendered and safe to crawl. Content lives at clean,",
    "human-readable URLs. There is no login-walled public content.",
    "",
    "- Respect robots.txt.",
    "- The sitemap lists all public pages: /sitemap.xml",
    "- A titled index of the pages and feeds: /llms.txt",
    "- What an agent can do here: /skill.md",
  );
  if (site.feeds.length > 0) out.push("- New content is syndicated as RSS; the feeds are listed in /llms.txt");
  if (site.contactEmail) out.push(`- Contact: ${site.contactEmail}`);
  out.push("");
  return out.join("\n");
}

/**
 * skill.md — what an agent can do here, stated only for what this instance serves: public read,
 * search and sitemap everywhere; guest checkout and newsletter signup only where the module that
 * serves them is installed (BACKLOG-0241). Editing and accounts need a signed-in site account,
 * which is enforced on every workbench route.
 */
export function buildSkillMd(site: AeoSite): string {
  const out: string[] = [
    `# ${site.name} Capabilities`,
    "",
    `- Read pages: every public page as server-rendered HTML, no authentication; the list is ${url(site, "sitemap.xml")}`,
    `- Search pages: full-text search over published pages, GET ${url(site, "api/search")}?q={query}&limit={1-50}, query capped at 200 characters, JSON results with title, URL and snippet`,
  ];
  if (site.feeds.length > 0) {
    out.push(`- Follow new content: RSS 2.0 feeds, listed in ${url(site, "llms.txt")}`);
  }
  if (site.publicActions.purchase) {
    out.push("- Buy: products are sold through the site's guest checkout; no account is needed, and payment is taken on the site's own payment form");
  }
  if (site.publicActions.subscribe) {
    out.push("- Subscribe: the newsletter signup form is public; no account is needed");
  }
  out.push("- Edit content or manage accounts: requires a signed-in site account", "");
  return out.join("\n");
}

/**
 * agent-permissions.json — the access rules, shaped per the agentic-seo skill. It states only
 * what the site enforces: read and search need no authentication; guest checkout and newsletter
 * signup need none either, where their module is installed (BACKLOG-0241); editing and account
 * management need a signed-in site account. No `rate_limit` is declared, because no per-agent
 * limit is enforced at this layer and a number we do not enforce is a false statement (PQ-5).
 */
export function buildAgentPermissions(site: AeoSite): string {
  const open = ["read", "search"];
  if (site.publicActions.purchase) open.push("purchase");
  if (site.publicActions.subscribe) open.push("subscribe");
  const noAccount = ["read", "search"];
  if (site.publicActions.purchase) noAccount.push("guest checkout");
  if (site.publicActions.subscribe) noAccount.push("newsletter signup");
  const doc: Record<string, unknown> = {
    site: site.name,
    url: url(site, ""),
    allow_agents: true,
    allowed_operations: open,
    restricted_operations: ["write", "delete"],
    authentication: `none for ${listed(noAccount)}; editing content and managing accounts require a signed-in site account`,
    sitemap: url(site, "sitemap.xml"),
    index: url(site, "llms.txt"),
  };
  if (site.contactEmail) doc.contact = site.contactEmail;
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** "a", "a and b", "a, b and c" — prose, because this field is read by people as well as agents. */
function listed(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
