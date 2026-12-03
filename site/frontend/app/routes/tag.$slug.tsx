import { redirect } from "react-router";

import type { Route } from "./+types/tag.$slug";
import { PageErrorBoundary } from "../components/PageErrorBoundary";
import { TaggedPages, type TaggedPage } from "../components/tagged-pages";
import { moduleRegistry } from "../modules";
import { pageTitle } from "../lib/page-title";
import { errorPageMeta } from "../lib/error-meta";
import { resolveRedirect } from "../lib/render-page.server";
import { jsonLdOrigin } from "../lib/render-page-common.server";
import { tagHubJsonLd } from "../lib/jsonld/site-nodes";
import { JsonLdScripts } from "../components/page-view";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { socialMeta } from "../lib/social-meta";
import { tagCollectionTarget, type TagHubPageRef } from "../lib/tag-collection";

// /tag/{slug} — the dynamic page for a tag: all pages carrying it (Component 2).
// Public, SSR. `tag` is a reserved slug (UPM-01) so it never collides with a
// page. The hub exists only when the tag meets the server-side minimum
// (TAG_HUB_MIN_PAGES, currently 1). It states itself as a CollectionPage (BACKLOG-0500).
//
// THREE ANSWERS, in this order:
//   1. No hub (unknown tag, or below the minimum → the backend 404s). BACKLOG-0202: ask the
//      redirect map for this exact path first — a migrated site's old tag URL, or a renamed tag
//      (`updates` → `news` on Rockstar), is a row an author wrote, and it answers with its own
//      301. No row → the honest 404, rendered by the same boundary every page route uses. This
//      used to be a 302 to home, which told a crawler "keep the old URL" and dropped the reader
//      somewhere they did not ask to go — and it answered before the map was ever consulted.
//      Never redirect-to-home (AC-UPM03.04): only an exact stored rule redirects.
//   2. A hub that duplicates a module's own tag collection (every page a post of one blog) →
//      301 to that collection (BACKLOG-0203, Madi's ruling in 0199 AC-5; the rule is in
//      `lib/tag-collection.ts`). One listing per tag is indexable, and it is the module's.
//   3. Anything else is the canonical listing for its pages: it renders and self-canonicals.
interface TagPagesResponse {
  tag: { slug: string; name: string; color: string | null };
  pages: (TaggedPage & TagHubPageRef)[];
}

export async function loader({ params, context, request }: Route.LoaderArgs) {
  let res: Response;
  try {
    res = await fetch(`${context.apiUrl}/api/tags/${params.slug}/pages`, {
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new Response("Could not reach the backend.", { status: 502 });
  }
  if (res.status === 404) {
    const target = await resolveRedirect(context.apiUrl, request);
    if (target) throw redirect(target, 301);
    throw new Response("Page not found", { status: 404 });
  }
  if (!res.ok) {
    throw new Response("Failed to load tag", { status: res.status });
  }
  const data = (await res.json()) as TagPagesResponse;
  const collection = tagCollectionTarget(data.pages, data.tag.slug, moduleRegistry);
  if (collection) throw redirect(collection, 301);
  // BACKLOG-0500 — the hub is a CollectionPage of the pages it lists (the list below, in its
  // order), built here because the origin is the server's (PUBLIC_SITE_DOMAIN).
  const origin = jsonLdOrigin();
  const path = `/tag/${encodeURIComponent(data.tag.slug)}`;
  const jsonLd = tagHubJsonLd(data.tag, data.pages, origin ? `${origin}${path}` : null, origin);
  return { ...data, jsonLd };
}

export function meta({ data, matches, location, error }: Route.MetaArgs) {
  // BACKLOG-0221 — a dead tag's 404 says so and is not indexed.
  if (error) return errorPageMeta(error, matches);
  const title = data ? `Tagged: ${data.tag.name}` : null;
  const description = data ? `Pages tagged ${data.tag.name}.` : "";
  return [
    { title: pageTitle(title ?? "Tag", matches) },
    { name: "description", content: description },
    // BACKLOG-0203 — a hub that renders IS the canonical listing for its pages (a posts-only
    // hub never gets here: the loader 301s it to the module's collection), so it names itself,
    // absolute, via the same helper every page route uses. Only when there is data: a 404
    // boundary must not claim a canonical URL for a page that does not exist.
    ...(data
      ? socialMeta({ matches, pathname: location.pathname, title, metaDescription: description })
      : []),
  ];
}

export default function TagHub({ loaderData }: Route.ComponentProps) {
  // Front-of-house canon: the tag hub sits in the established content column and its
  // title uses the shared .tlr-page-title-display treatment — identical to a public
  // page / About (John, 2026-06-26).
  return (
    <div className="tlr-page-column">
      <JsonLdScripts docs={loaderData.jsonLd ? [loaderData.jsonLd] : []} />
      <TaggedPages
        heading={`Tagged “${loaderData.tag.name}”`}
        pages={loaderData.pages}
        emptyMessage="No pages carry this tag yet."
      />
    </div>
  );
}

// The loader's 404 (no hub and no redirect row) and 502 render inside the site's chrome, with
// the status unchanged on the wire — the same boundary the page routes and the splat use.
export function ErrorBoundary({ error }: { error: unknown }) {
  return <PageErrorBoundary error={error} />;
}
