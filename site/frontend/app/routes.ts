import { type RouteConfig, index, route } from "@react-router/dev/routes";

// Route table mirrors the behavior contract's route set (day-0-behavior-contract.md).
// Static/literal routes outrank the dynamic ":slug" by React Router's ranking, so
// reserved slugs (login, workbench, ops, AEO artifacts) shadow the catch-all page route
// without special handling (behavior-contract C-1, reserved-slugs.ts).
export default [
  index("routes/home.tsx"),
  route("login", "routes/login.tsx"),
  route("logout", "routes/logout.tsx"),
  // Self-serve password reset (ADR-0026/0027) — deliberately TOP-LEVEL,
  // siblings of login/logout, NOT under editor(...) below. /workbench is a
  // gated prefix (app/lib/auth.ts GATED_PREFIXES); a logged-out visitor
  // clicking the emailed reset link must be able to reach this page.
  route("forgot-password", "routes/forgot-password.tsx"),
  route("reset-password", "routes/reset-password.tsx"),
  // The Workbench is a top-level TABBED layout (ADR-0105, John 2026-09-29): /workbench owns
  // the Content · Site · Users · Audience bar (workbench.tsx, rows in lib/workbench-nav.ts);
  // Content, Site and Audience are layouts with their own sticky secondary row (at most five
  // options each). /workbench itself forwards to Content → Pages. The literal children outrank
  // the dynamic "workbench/:slug" by React Router ranking, and each section name is a reserved
  // page slug (reserved-slugs.ts) so a real page can't shadow one.
  route("workbench", "routes/workbench.tsx", [
    index("routes/workbench.index.tsx"),
    // Content — everything a page is made of or places. Pages is the index, so
    // /workbench/content IS the page list. Feeds/Galleries/Documents are the site-level
    // registries (BIND-01, BACKLOG-0155) a page places by name; Tags left the Pages SeamBand.
    route("content", "routes/workbench.content.tsx", [
      index("routes/workbench.content.pages.tsx"),
      route("feeds", "routes/workbench.content.feeds.tsx"),
      route("galleries", "routes/workbench.content.galleries.tsx"),
      route("documents", "routes/workbench.content.documents.tsx"),
      route("tags", "routes/workbench.content.tags.tsx"),
    ]),
    // Site — the site's identity. The layout owns the settings form; Fine Print keeps its own
    // loader/action; Export saves nothing. /workbench/site forwards to Brand.
    route("site", "routes/workbench.site.tsx", [
      index("routes/workbench.site.index.tsx"),
      route("brand", "routes/workbench.site.brand.tsx"),
      route("contact", "routes/workbench.site.contact.tsx"),
      route("fine-print", "routes/workbench.site.fine-print.tsx"),
      route("export", "routes/workbench.site.export.tsx"),
    ]),
    route("users", "routes/workbench.users.tsx"),
    // Audience — the former Traffic tab's long scroll split into tabs, plus the former
    // Site → Audience settings. Every child is lazy (nothing in root imports one), so the
    // initial bundle is unchanged (C-16); each ledger tab ingests on open, on its own.
    route("audience", "routes/workbench.audience.tsx", [
      index("routes/workbench.audience.traffic.tsx"),
      route("crawlers", "routes/workbench.audience.crawlers.tsx"),
      route("not-found", "routes/workbench.audience.not-found.tsx"),
      route("statements", "routes/workbench.audience.statements.tsx"),
      route("settings", "routes/workbench.audience.settings.tsx"),
    ]),
    // BACKLOG-0265 S5 (Jony D-4) — one closed month. A sibling of the Audience layout, not a
    // child: the statement is a document (its own lazy chunk and budget, C-16) whose print
    // stylesheet takes the chrome away; the Audience tab stays lit by the Tab's longest match.
    route("audience/statements/:month", "routes/workbench.audience.statements.$month.tsx"),
    // BACKLOG-0265 S4 — the request explorer's rows, loaded by a fetcher when it is opened
    // (a resource route: loader only).
    route("audience/requests", "routes/workbench.audience.requests.tsx"),
    // Addresses from before ADR-0105 (bookmarks, links in docs and emails) forward to where
    // their view lives now — one module, mounted once per old address (distinct ids), the
    // table in lib/workbench-nav.ts `movedWorkbenchPath`.
    route("site-feeds", "routes/workbench.moved.tsx", { id: "moved-site-feeds" }),
    route("site-galleries", "routes/workbench.moved.tsx", { id: "moved-site-galleries" }),
    route("site-documents", "routes/workbench.moved.tsx", { id: "moved-site-documents" }),
    route("tags", "routes/workbench.moved.tsx", { id: "moved-tags" }),
    route("analytics", "routes/workbench.moved.tsx", { id: "moved-analytics" }),
    route("analytics/requests", "routes/workbench.moved.tsx", { id: "moved-analytics-requests" }),
    route("analytics/statements/:month", "routes/workbench.moved.tsx", {
      id: "moved-analytics-statement",
    }),
    route("commerce", "routes/workbench.commerce.tsx"),
    // A module's site-level surface can be one route DEEPER than its config panel
    // (ECOM-FRESH-M6b). Generic on purpose — `:moduleKey` is looked up in the registry and
    // `:view` in that entry's `siteConfigViews`, so core names no module here, exactly as
    // `x/:tab` does for page-editor tabs (ADR-0047). Hardcoding a module's own url segment in
    // core's route table is the coupling that seam exists to prevent.
    route("commerce/:moduleKey/:view", "routes/workbench.commerce.$moduleKey.$view.tsx"),
    // ALT-04 — the Alterations Ledger. Read-only: the record of how this site differs from
    // the house cut, and the surface that proves a rebuild carried it. Not a tab: a SidePanel
    // off Site → Brand opens it; this address stays for direct links.
    route("alterations", "routes/workbench.alterations.tsx"),
  ]),
  // The page editor is a TABBED layout (FORMS-02): editor/:slug owns the master
  // form + Tab bar + <Outlet/>, each tab is a lazily-loaded child route. The index
  // child is the Content tab (so /workbench/:slug lands on Content). State lives in
  // the layout, above the outlet, so it survives tab switches.
  route("workbench/:slug", "routes/workbench.$slug.tsx", [
    // Four-tab IA. The index child is the "Page" settings tab
    // (editor.$slug.content.tsx); the "Content" tab is now the /content path (renamed from
    // the legacy /code — the URL should read like the tab, John 2026-07-04; its file keeps
    // the .code.tsx name since .content.tsx is the index). media = "Images" (image library +
    // galleries), feeds = "Feeds".
    // Two routes are gone and neither capability was lost (PP-8): the standalone Galleries
    // route (its editor lives inside the Images tab) and the /video placeholder (it edited
    // nothing — a tab that only promises is chrome, John 2026-07-27).
    index("routes/workbench.$slug.content.tsx"),
    route("content", "routes/workbench.$slug.code.tsx"),
    route("feeds", "routes/workbench.$slug.feeds.tsx"),
    // ECOM-REV-02 — the Reviews tab of a page a module calls a review target (the same
    // predicate as "Add your review"); the layout appends the tab only then.
    route("reviews", "routes/workbench.$slug.reviews.tsx"),
    // Images: two SECONDARY route tabs (v0.9.83 item 4) — Galleries FIRST at /media (John,
    // 2026-09-20: "make the galleries tab come first"), the image library at /media/images.
    // Routes, not local state, so each view is deep-linkable and the bar is the same Tab
    // primitive as the editor's own (route-driven tabs, FORMS-02). The bar's first tab and
    // the Images tab's landing agree — the same rule the editor's own bar follows.
    route("media", "routes/workbench.$slug.media.tsx"),
    route("media/images", "routes/workbench.$slug.media.images.tsx"),
    // Module admin surface — shown only for a page_mode='module' page (ADR-0029).
    route("module", "routes/workbench.$slug.module.tsx"),
    // Module-contributed editor tabs (ADR-0046 §3) — ONE generic route for every
    // installed module's `editorTab`, resolved by `:tab` id from the registry. The
    // literal `x/` namespace keeps a module tab id from ever colliding with a core
    // tab path. No per-module route file; core names no module (ADR-0029).
    route("x/:tab", "routes/workbench.$slug.x.$tab.tsx"),
  ]),
  // BACKLOG-0450 AC-2 — any /workbench address the two branches above don't claim. Without it
  // the site-wide splat below drew the public 404 in Workbench chrome with no Workbench
  // stylesheet. A splat ranks below every literal and dynamic match, so it only takes misses.
  route("workbench/*", "routes/workbench.not-found.tsx"),
  // Resource route (no default export) for the ImagePicker's raw-fetch upload loop — returns
  // plain JSON, which a default-export route can't (see routes/media-upload.tsx). Literal, so
  // it outranks the dynamic page ":slug".
  route("media-upload", "routes/media-upload.tsx"),
  route("ops", "routes/ops.tsx"),
  // Design-language reference (gated under /ops — agency-only, not public
  // surface). Living demo of design language v1 (docs/design/base-model-design-language.md).
  route("ops/design", "routes/ops.design.tsx"),
  route("home", "routes/home-redirect.tsx"), // /home → 308 /
  route("robots.txt", "routes/robots.tsx"),
  route("sitemap.xml", "routes/sitemap.tsx"),
  route("rss/tag/:slug", "routes/rss.tag.$slug.tsx"), // outbound tag syndication (ADR-0034)
  route("rss/blog", "routes/rss.blog.tsx"), // whole-blog outbound feed (BLOG-08, ADR-0034)
  route("llms.txt", "routes/llms.tsx"),
  route("AGENTS.md", "routes/agents.tsx"),
  // BACKLOG-0210 — the other two PQ-1 artifacts. agent-permissions.json is mounted twice (root
  // and /.well-known/, where agents also look); a route file may be mounted more than once only
  // with a distinct `id`.
  route("skill.md", "routes/skill.tsx"),
  route("agent-permissions.json", "routes/agent-permissions.tsx"),
  route(".well-known/agent-permissions.json", "routes/agent-permissions.tsx", {
    id: "well-known-agent-permissions",
  }),
  // Tag hub (UPM-06 round-trip). Literal "tag" first segment outranks the
  // dynamic ":parentSlug/:childSlug" below; `tag` is a reserved page slug so it
  // never collides with real content.
  route("tag/:slug", "routes/tag.$slug.tsx"),
  // Child page route (UPM-03). Two segments — ranks independently of the
  // one-segment reserved statics and the one-segment ":slug" catch-all
  // (different segment counts never shadow each other, AC-UPM03.06).
  route(":parentSlug/:childSlug", "routes/page.child.tsx"),
  route(":slug", "routes/page.tsx"), // dynamic top-level page
  // BACKLOG-0184 — a path of THREE or more segments matched nothing above, so React Router
  // rendered its own 404 from the root boundary and the redirect resolver — which only the
  // page loaders call, on their own 404 — was never asked. Ten DropInBlog listing rules
  // (`/the-blog/category/science`, `/the-blog/page/2`) were stored, resolved, and unreachable.
  // The splat runs last, renders nothing, and does exactly what a page loader does on a
  // miss: ask the map, 301 on a hit, the same honest 404 otherwise.
  route("*", "routes/retired.tsx"),
] satisfies RouteConfig;
