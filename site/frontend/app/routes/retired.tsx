import { redirect } from "react-router";

import type { Route } from "./+types/retired";
import { PageErrorBoundary } from "../components/PageErrorBoundary";
import { dataUrlPagePath } from "../lib/data-url-navigation";
import { errorPageMeta } from "../lib/error-meta";
import { resolveRedirect } from "../lib/render-page.server";

// BACKLOG-0184 — the splat: every path no other route claims. A migrated site's retired
// URLs are not all one or two segments deep — a blog's category, pagination and author
// listings are three — and REDIRECTS-01's "before an honest 404, ask whether this path was
// RETIRED" only ever ran inside the page loaders, which a deep path never reached.
//
// This is not a page. Its loader asks the redirects map exactly as `fetchPage` does on a
// 404 — the map is consulted only where no route matched, so a redirect can never shadow
// real content (AC-R1.03 holds by construction) — and 301s on a hit (equity transfers,
// AC-R1.02). A miss throws the same 404 the page loaders throw, rendered by the same
// boundary, so a visitor cannot tell a deep miss from a shallow one. Never redirect-to-home
// (AC-UPM03.04): only an exact stored rule redirects.
export async function loader({ context, request }: Route.LoaderArgs) {
  // BACKLOG-0450 AC-3, the client half: the hydrated router sitting on `<path>.data` fetches
  // `<path>.data.data`, which matches no page, only this splat. Send it on to the page (a
  // same-origin path, never a URL: lib/data-url-navigation.ts), before asking the map.
  const url = new URL(request.url);
  const page = dataUrlPagePath(url.pathname, url.search);
  if (page) throw redirect(page, 302);
  const target = await resolveRedirect(context.apiUrl, request);
  if (target) throw redirect(target, 301);
  throw new Response("Page not found", { status: 404 });
}

// BACKLOG-0221 — the loader always throws, so this head is only ever an error's: a title that
// says so and `noindex` (without it, the root's site-name title stood alone).
export function meta({ error, matches }: Route.MetaArgs) {
  return errorPageMeta(error, matches);
}

export default function Retired() {
  // Unreachable: the loader always throws. A component is required for the route to be a
  // route the boundary can render into.
  return null;
}

export function ErrorBoundary({ error }: { error: unknown }) {
  return <PageErrorBoundary error={error} />;
}
