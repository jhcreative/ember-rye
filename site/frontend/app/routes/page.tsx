import type { CSSProperties } from "react";
import { useRouteLoaderData } from "react-router";

import type { Route } from "./+types/page";
import { JsonLdScripts, PageBody, PageView } from "../components/page-view";
import { ModuleMount } from "../modules/ModuleMount";
import { moduleRegistry } from "../modules";
import { pageTitle } from "../lib/page-title";
import { errorPageMeta } from "../lib/error-meta";
import { moduleFeedAlternates, rssAlternates } from "../lib/rss-alternates";
import { PAGE_FIELDS, resolveInDocument, withholdInDocument } from "../lib/in-document";
import { renderPage } from "../lib/render-page.server";
import { socialMeta } from "../lib/social-meta";
import type { loader as rootLoader } from "../root";
import { PageErrorBoundary } from "../components/PageErrorBoundary";

// Dynamic page route (path ":slug"). Reserved slugs are shadowed by the
// literal routes ranked above this one (behavior-contract C-1). A 404 from the
// backend propagates as a 404 via renderPage's thrown Response → ErrorBoundary.
export async function loader({ params, context, request }: Route.LoaderArgs) {
  const page = await renderPage(context.apiUrl, params.slug, request);
  // BACKLOG-0205 — see home.tsx.
  return withholdInDocument(
    { ...page, cspNonce: context.cspNonce },
    PAGE_FIELDS,
    context.documentRequest,
  );
}

export function meta({ data, matches, location, error }: Route.MetaArgs) {
  // BACKLOG-0221 — no page, no canonical: a thrown 404 gets the error head, not this one.
  if (error) return errorPageMeta(error, matches);
  // BACKLOG-0207 — a module's filtered view (`/blog?tag=podcast`) presents as itself: its own
  // title, description and canonical path, as the module's `indexView` decided in the loader.
  // Absent → the page as authored, exactly as before.
  const view = data?.moduleIndexView;
  const title = view?.title ?? data?.title;
  const metaDescription = view?.description ?? data?.metaDescription;
  return [
    { title: pageTitle(title, matches) },
    // EDITOR-3P — the authored meta description when set (Madi's AEO surface), else fall
    // back to the title (the prior behaviour) so the tag is never empty for a real page.
    { name: "description", content: metaDescription || title || "" },
    // AC-BLOG02.09 — feed-discovery links for the page's tags (e.g. the /blog index's own
    // tags each map to /rss/tag/{slug}). Data-driven; an untagged page emits none.
    ...rssAlternates(data?.tags),
    // AC-08.04 (DOD-3 Finding A) — a MODULE-mode page's whole-index feed link (e.g. the blog
    // index's /rss/blog). Dispatched generically by the page's module_key: core asks the
    // installed module for its aggregate feed and NAMES NO MODULE. Empty for a non-module page,
    // a module without the seam, or a null return — data-driven, exactly like rssAlternates.
    ...(data ? moduleFeedAlternates(data) : []),
    // BACKLOG-0104 / BACKLOG-0105 — canonical + OG/Twitter, shared with home.tsx and
    // page.child.tsx so all three stay identical rather than drifting three ways.
    ...socialMeta({
      matches,
      // og:url = the view's canonical (BACKLOG-0207): a module that owns its canonical must not
      // have core's OG block name a different URL beside it.
      pathname: view?.canonicalPath ?? location.pathname,
      // A module mount whose query IS the content (the blog index's ?tag=/?page=) emits its
      // own canonical; core emitting a second, path-only one would contradict it.
      omitCanonical: data?.moduleKey
        ? moduleRegistry[data.moduleKey]?.ownsCanonical === true
        : false,
      title,
      // BACKLOG-0226 — the page's own share title; a module's filtered view presents as itself.
      // Only a view that names itself (a title) replaces it (0448: the shop's page-2 view names
      // only its canonical, and the shop keeps its share title).
      shareTitle: view?.title ? null : data?.ogTitle,
      metaDescription,
      heroMediaId: data?.heroMediaId,
      heroFocalX: data?.heroFocalX,
      heroFocalY: data?.heroFocalY,
      coverMediaId: data?.coverMediaId,
      shareImageAlt: data?.shareImageAlt,
      coverFocalX: data?.coverFocalX,
      coverFocalY: data?.coverFocalY,
      ogType: data?.ogType,
    }),
  ];
}

export default function Page({ loaderData: data }: Route.ComponentProps) {
  // Resolved BEFORE the branch below reads `html` — the light data's body is empty.
  const loaderData = resolveInDocument(data, PAGE_FIELDS);
  // Site identity from the root loader (siteName = the editable Site Title;
  // siteDomain = PUBLIC_SITE_DOMAIN). A module surface roots its absolute URLs +
  // JSON-LD publisher on these (BLOG-04). Fallbacks keep a module page rendering
  // even if root data is momentarily absent (ErrorBoundary path).
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const siteName = root?.siteName ?? "";
  const siteDomain = root?.siteDomain ?? "";
  // ADR-0029 — a module-mode page mounts the installed module's surface under the
  // canonical page title (PQ-9: the title is the top-of-screen content), instead
  // of the authored html body. The module owns everything below the title.
  //
  // MOD-07 — the title gets the SAME treatment as a core no-hero page
  // (.tlr-page-title-display → in the column, centred; MOD-07's docked variant was
  // rescinded 2026-08-11), so a module page reads as a Tailor page, not a bolted-on
  // surface. The air below the title is `.tlr-page-title-display`'s OWN margin, not a
  // wrapper class (BACKLOG-0109 — the wrapper carried no rule of its own); the h1 sits
  // OUTSIDE the module's [data-page] scope so module CSS can't restyle the title (core
  // parity, AC-MOD07.04). Reuses the core classes — no module-scoped copy of the header
  // CSS (PQ-4).
  if (loaderData.moduleKey) {
    // A <div> (not <main>) — the root layout already provides the single <main> landmark,
    // and the core PageView returns a div into it; a nested <main> here is invalid + a
    // duplicate landmark. Mirror PageView exactly.
    const mount = (
      <ModuleMount
        moduleKey={loaderData.moduleKey}
        pageSlug={loaderData.slug}
        childPages={loaderData.moduleChildren}
        childPagesTotal={loaderData.moduleChildrenTotal}
        childPageSize={loaderData.moduleChildrenPageSize}
        childNavTags={loaderData.moduleChildrenNavTags}
        indexData={loaderData.moduleIndexData}
        siteName={siteName}
        siteDomain={siteDomain}
      />
    );
    // ModuleEntry.pageWidth — a module whose surface is a GRID rather than prose may
    // declare its own content measure (Providers' three-across card row wants 1680px,
    // derived from its card geometry). Applied as an inline custom property that
    // app.scss's column rule reads, with $tlr-content-max as the fallback: an inline
    // property beats every selector, so a module never has to out-specify core to be
    // the width it needs. Absent → the property is never set and the column keeps the
    // reading measure, which is the right default for a prose page.
    //
    // Core reads a number off the entry and never learns the module's name (ADR-0029).
    const pageWidth = moduleRegistry[loaderData.moduleKey]?.pageWidth;
    const columnStyle = pageWidth
      ? ({ "--tlr-page-max": `${pageWidth}px` } as CSSProperties)
      : undefined;
    return (
      <div className="tlr-page-column tlr-page-column--module" style={columnStyle}>
        <h1 className="tlr-page-title-display">
          {loaderData.moduleIndexView?.title ?? loaderData.title}
        </h1>
        {/* MOD-09 — the pillar's OWN authored copy, above the module's index. The editor has
            always accepted content on `/shop` and `/blog`; until this it was saved, reported
            as saved, and rendered nowhere (PQ-5). Rendered through the same PageBody every
            other page uses, so its enhancers, scoping and nonce cannot drift from theirs.

            The module surface goes INSIDE PageBody's wrapper rather than beside it: that
            wrapper carries `[data-page]`, and two elements with the same anchor silently
            capture the author's IIFE and the slider enhancer (see lib/scope). One anchor.

            With nothing authored the page renders exactly the wrapper it renders today — no
            PageBody, no empty <style>, no empty <script>. That is what keeps this a fix for
            the pages that need it rather than a change to every instance. */}
        {loaderData.html ? (
          <PageBody
            slug={loaderData.slug}
            html={loaderData.html}
            css={loaderData.css}
            iife={loaderData.iife}
            nonce={loaderData.cspNonce}
            jsonLd={loaderData.jsonLd}
          >
            {mount}
          </PageBody>
        ) : (
          // BACKLOG-0175 — the structured data renders on THIS branch too. A mount with
          // nothing authored is the common case (/shop on a real store), and it used to
          // drop every node PageBody would have carried.
          <div data-page={loaderData.slug}>
            {mount}
            <JsonLdScripts docs={loaderData.jsonLd} />
          </div>
        )}
      </div>
    );
  }
  return (
    <PageView
      slug={loaderData.slug}
      title={loaderData.title}
      subtitle={loaderData.subtitle}
      html={loaderData.html}
      css={loaderData.css}
      iife={loaderData.iife}
      nonce={loaderData.cspNonce}
      jsonLd={loaderData.jsonLd}
      heroLayout={loaderData.heroLayout}
      heroMediaId={loaderData.heroMediaId}
      heroFocalX={loaderData.heroFocalX}
      heroFocalY={loaderData.heroFocalY}
      heroPreview={loaderData.heroPreview}
      heroText={loaderData.heroText}
      heroCode={loaderData.heroCode}
    />
  );
}

// BACKLOG-0137 — renders INSIDE App, so the site's header, nav and footer stay on screen.
// Without this the failure bubbled to root's boundary, which replaces App entirely and left
// a visitor on a bare page with no site around it. Shared across the three public page
// routes so the three cannot drift.
export function ErrorBoundary({ error }: { error: unknown }) {
  return <PageErrorBoundary error={error} />;
}
