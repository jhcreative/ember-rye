// BACKLOG-0221 — the head of a page that does not exist.
//
// A route whose loader throws (a 404 from the backend, a dead `?tag=`, a deep retired path the
// redirects map does not know) still has its `meta()` called — with `data` undefined and the
// thrown value in `error`. Before this, the page routes built their head as if a page were
// there: a canonical and og:url naming the missing URL (asking search engines to index a page
// that does not exist, Madi F-19 — `/speaking` on rockstarblends.com) and a title of the site
// name alone.
//
// So an error document says what happened and asks not to be indexed: a title naming the
// failure, `noindex`, and NO canonical, og:url or other OG/Twitter tags. The status is not
// set here — the loader's thrown Response carries it (0202's rule: an honest 404, never a
// soft page, never a redirect home).
import { isRouteErrorResponse, type MetaDescriptor } from "react-router";

import { pageTitle } from "./page-title";

type RouteMatch = { readonly id: string; readonly data: unknown };

export function errorPageMeta(
  error: unknown,
  matches: readonly (RouteMatch | undefined)[],
): MetaDescriptor[] {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return [
    {
      title: pageTitle(
        notFound ? "Page not found" : "Something went wrong",
        matches,
      ),
    },
    { name: "robots", content: "noindex" },
  ];
}
