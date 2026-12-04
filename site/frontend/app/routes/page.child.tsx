import { useRouteLoaderData } from "react-router";

import type { Route } from "./+types/page.child";
import { PageView } from "../components/page-view";
import { pageTitle } from "../lib/page-title";
import { errorPageMeta } from "../lib/error-meta";
import { rssAlternates } from "../lib/rss-alternates";
import { PAGE_FIELDS, resolveInDocument, withholdInDocument } from "../lib/in-document";
import { renderChildPage } from "../lib/render-page.server";
import { sectionLabelOf } from "../lib/section-label";
import { breadcrumbJsonLd } from "../lib/jsonld/site-nodes";
import { siteOrigin } from "../lib/site-url";
import { socialMeta } from "../lib/social-meta";
import type { loader as rootLoader } from "../root";
import { PageErrorBoundary } from "../components/PageErrorBoundary";

// Child page route (path ":parentSlug/:childSlug" — UPM-03 AC-UPM03.03). Two
// segments, so it ranks cleanly against the one-segment reserved statics and the
// one-segment ":slug" catch-all — different segment counts never shadow each
// other (AC-UPM03.06). Resolves via the hierarchical endpoint
// (GET /api/pages/{parent}/{child}); a non-resolving pair → backend 404 →
// thrown Response → ErrorBoundary with the 404 status propagated (AC-UPM03.04).
// The child renders scoped-in-chrome exactly like a normal page — it is NOT
// re-wrapped in the pillar's wrapper (flat under each pillar).
export async function loader({ params, context, request }: Route.LoaderArgs) {
  const page = await renderChildPage(
    context.apiUrl,
    params.parentSlug,
    params.childSlug,
    request,
  );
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
  return [
    { title: pageTitle(data?.title, matches) },
    { name: "description", content: data?.metaDescription || data?.title || "" },
    // AC-BLOG02.09 — one <link rel="alternate" rss> per tag on the page, pointing at that
    // tag's syndication feed (/rss/tag/{slug}). Data-driven: an untagged page advertises
    // no feed (honest — we never point at a feed the page has no items in). This is the
    // standard feed-discovery affordance a crawler/reader reads from the head.
    ...rssAlternates(data?.tags),
    // BACKLOG-0104 / BACKLOG-0105 — canonical + OG/Twitter, shared with home.tsx and
    // page.tsx so all three stay identical rather than drifting three ways.
    ...socialMeta({
      matches,
      pathname: location.pathname,
      title: data?.title,
      shareTitle: data?.ogTitle,
      metaDescription: data?.metaDescription,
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

export default function ChildPage({ loaderData: data }: Route.ComponentProps) {
  const loaderData = resolveInDocument(data, PAGE_FIELDS);
  // A module ITEM (a post under `/blog`) names its SECTION in the chrome line instead of
  // rolling its own title up there (John, 2026-07-30). The signal is `bodyModuleKey` — a
  // module owns this page's body — so core dispatches on a capability, never a module name
  // (ADR-0029), and an ordinary child page (an album child under `/our-story`) is untouched.
  // The label is the PILLAR PAGE'S OWN TITLE, read off the nav the root loader already
  // fetched (no extra request, and it cannot disagree with the nav); null — a pillar in no
  // nav set, or a blank title — falls back to the ordinary docked title rather than
  // inventing a name from the slug.
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const sectionLabel = loaderData.bodyModuleKey
    ? sectionLabelOf(loaderData.parentSlug, root?.menu, root?.footerMenu)
    : null;
  // BACKLOG-0500 — the trail Home, the pillar, this page, as a BreadcrumbList. The pillar's
  // name comes from the menus the page draws (the same lookup as the section label), so a
  // pillar in no menu gets no trail: structured data states only what the page shows (Madi).
  // Every child page, a blog post included; built here because only the root holds the menus.
  const crumbs = breadcrumbJsonLd({
    siteName: root?.siteName ?? "",
    origin: siteOrigin(root?.siteDomain),
    parent: {
      slug: loaderData.parentSlug ?? "",
      title: sectionLabelOf(loaderData.parentSlug, root?.menu, root?.footerMenu),
    },
    child: { slug: loaderData.slug, title: loaderData.title },
  });
  return (
    <PageView
      slug={loaderData.slug}
      title={loaderData.title}
      subtitle={loaderData.subtitle}
      sectionLabel={sectionLabel}
      html={loaderData.html}
      css={loaderData.css}
      iife={loaderData.iife}
      nonce={loaderData.cspNonce}
      jsonLd={crumbs ? [...loaderData.jsonLd, crumbs] : loaderData.jsonLd}
      heroLayout={loaderData.heroLayout}
      heroMediaId={loaderData.heroMediaId}
      heroFocalX={loaderData.heroFocalX}
      heroFocalY={loaderData.heroFocalY}
      heroPreview={loaderData.heroPreview}
      heroText={loaderData.heroText}
      heroCode={loaderData.heroCode}
      headInBody={loaderData.headInBody}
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
