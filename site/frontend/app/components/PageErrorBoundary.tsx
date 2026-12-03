import { isRouteErrorResponse, Link, useRouteLoaderData } from "react-router";

import { responsiveSrc } from "../lib/media-url";
import type { MenuNode } from "../lib/menu";
import { notFoundView } from "../lib/not-found";

/**
 * The error state for the three public page routes — `page`, `page.child`, `home`
 * (BACKLOG-0137).
 *
 * WHY A ROUTE-LEVEL BOUNDARY AND NOT ROOT'S. None of those three exported an `ErrorBoundary`,
 * so every failure bubbled to root's — and root's boundary REPLACES `App`, where the header,
 * the nav and the footer are rendered (`Layout` holds only `<html>`, `<body>` and the consent
 * strip). A visitor who hit a 404, or the 504 this ticket introduces, got a bare white page
 * carrying "Error 404" and one "Back to home" link. No site around it at all.
 *
 * Exported from the route instead, this renders in place of that route's element and INSIDE
 * `App`, so the site's header, navigation and footer stay on screen. The visitor is still on
 * the site they asked for, and they can navigate away with the nav they already know rather
 * than the one link we thought to give them (John, 2026-09-10).
 *
 * ONE HONEST LIMIT, worth stating because the 504 case is the one that will disappoint. When
 * the backend is hung, the root loader's own chrome reads time out too (BACKLOG-0108) and
 * degrade to their documented defaults — a home-only stub menu and no footer contact block.
 * So the frame is real but THIN. It is still strictly better than no frame, and pretending
 * otherwise would need a cache we do not have.
 *
 * THE STATUS CODE IS UNCHANGED BY ANY OF THIS. A thrown `Response` still sets the HTTP status;
 * a route-level boundary only decides what is drawn. A friendlier page served as 200 would be
 * a lie to every crawler and monitor that reads it (PQ-5) — the visitor gets a better page,
 * and the wire still says exactly what happened.
 *
 * Shared by all three routes rather than copied into each, for the same reason `socialMeta`
 * is (PQ-4): three copies of an error state drift, and the one that drifts is the one nobody
 * looks at until it is already wrong.
 */
export function PageErrorBoundary({ error }: { error: unknown }) {
  let heading = "Something went wrong";
  let detail = "An unexpected error occurred.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 404) {
      heading = "Page not found";
      detail = "The page you’re looking for doesn’t exist.";
    } else if (error.status === 504) {
      // Deliberately about the SITE, not about the visitor's request: they did nothing
      // wrong, the page they asked for exists, and the honest thing to tell them is that
      // it is worth trying again — which a 504, unlike a 500, genuinely is.
      heading = "This page didn’t load";
      detail =
        error.statusText ||
        "The site is taking too long to respond. Please try again in a moment.";
    } else {
      heading = `Error ${error.status}`;
      detail = error.statusText || detail;
    }
  } else if (import.meta.env.DEV && error instanceof Error) {
    detail = error.message;
  }

  // BACKLOG-0559 (NF1): a 404 is the site's own page: its picture (or a brand band), a sentence,
  // the site's primary action and Home. Other errors keep the plain frame below.
  const root = useRouteLoaderData("root") as
    | { menu?: MenuNode[]; contact?: { not_found_media_id?: string | null } | null }
    | undefined;
  if (isRouteErrorResponse(error) && error.status === 404) {
    const view = notFoundView(root?.menu, root?.contact?.not_found_media_id);
    return (
      <div className="tlr-error-page tlr-not-found">
        <div className="tlr-not-found__band">
          {view.imageId ? (
            <img
              className="tlr-not-found__img"
              src={responsiveSrc(view.imageId, 900)}
              srcSet={([400, 600, 900, 1600] as const)
                .map((w) => `${responsiveSrc(view.imageId!, w)} ${w}w`)
                .join(", ")}
              sizes="100vw"
              width={1600}
              height={900}
              alt=""
            />
          ) : null}
          <div className="tlr-not-found__words">
            <h1>{heading}</h1>
            <p>That page isn’t here. It may have moved, or the link may be old.</p>
            <p className="tlr-not-found__actions">
              {view.primary ? (
                <Link className="tlr-not-found__cta" to={view.primary.href}>
                  {view.primary.label}
                </Link>
              ) : null}
              <Link className="tlr-not-found__home" to="/">
                Back to home
              </Link>
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    // A <div>, NOT a <main>: this ROUTE boundary renders through the <Outlet/> INSIDE App's
    // <main> (root.tsx), so a second <main> here made every page-level 404 carry two main
    // landmarks — found by icon-set.spec's a11y scan tripping over `locator("main")` on a
    // cold instance (BACKLOG-0154). One landmark per document (PQ-6). The ROOT boundary is
    // the opposite case — it replaces App and keeps its <main>.
    <div className="tlr-error-page">
      <h1>{heading}</h1>
      <p>{detail}</p>
      <p>
        <Link to="/">Back to home</Link>
      </p>
    </div>
  );
}
