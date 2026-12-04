import type { Route } from "./+types/home";
import { PageView } from "../components/page-view";
import { pageTitle } from "../lib/page-title";
import { PAGE_FIELDS, resolveInDocument, withholdInDocument } from "../lib/in-document";
import { renderPage } from "../lib/render-page.server";
import { socialMeta } from "../lib/social-meta";
import { PageErrorBoundary } from "../components/PageErrorBoundary";

export async function loader({ context, request }: Route.LoaderArgs) {
  const page = await renderPage(context.apiUrl, "home", request);
  // BACKLOG-0205 — on a document request the body, CSS, IIFE and JSON-LD ride in the markup
  // only, not a second time in the hydration data (lib/in-document).
  return withholdInDocument(
    { ...page, cspNonce: context.cspNonce },
    PAGE_FIELDS,
    context.documentRequest,
  );
}

export function meta({ data, matches, location }: Route.MetaArgs) {
  return [
    { title: pageTitle(data?.title ?? "Home", matches) },
    // BACKLOG-0103 — this used to read `data?.title`, silently discarding the authored
    // meta description. `metaDescription` first, title as the honest fallback, exactly
    // like every other route (EDITOR-3P on page.tsx).
    { name: "description", content: data?.metaDescription || data?.title || "" },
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

export default function Home({ loaderData: data }: Route.ComponentProps) {
  const loaderData = resolveInDocument(data, PAGE_FIELDS);
  // The home page renders its content full-width, exactly like every other page
  // (page.tsx / page.child.tsx) — no sidebar. The "Browse by tag" panel
  // (components/tag-list) is kept for reuse elsewhere later (John, 2026-06-25); it is
  // just no longer wired into the page template.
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
