import { isRouteErrorResponse, Link, redirect } from "react-router";

import type { Route } from "./+types/workbench.not-found";
import { dataUrlPagePath } from "../lib/data-url-navigation";
import { errorPageMeta } from "../lib/error-meta";

// Workbench/auth chrome stylesheet (BACKLOG-0113). This route draws the Workbench chrome, so it
// loads the sheet like every other Workbench route (workbench-stylesheet.test.ts).
import "../workbench.scss";

// BACKLOG-0450 AC-2 — a not-found under /workbench/* is a Workbench page.
//
// An address under /workbench that no Workbench route claims (`/workbench/<slug>/nonsense`, a
// `.data` URL) used to fall through to the site-wide splat, `retired.tsx`. That drew the PUBLIC
// "Page not found" inside root.tsx's Workbench header and footer, without this route's
// stylesheet, so the footer's Tailor mark had no size and filled the window (John,
// rockstarblends.com, 2026-10-22). The choice made here, of AC-2's two: the Workbench chrome with
// a plain sentence and a link back to the Workbench home. The operator is inside a tool, so the
// way out is back into it. Gated like every /workbench address, by the root loader (C-7).
//
// Not asked of the redirects map (unlike retired.tsx): a migrated site's retired URLs are public
// addresses, and nothing under /workbench was ever one.
export function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  // AC-3, the client half: the hydrated router sitting on `<path>.data` fetches
  // `<path>.data.data`, which only this splat matches. Send it on to the page.
  const page = dataUrlPagePath(url.pathname, url.search);
  if (page) throw redirect(page, 302);
  throw new Response("Not found", { status: 404 });
}

export function meta({ error, matches }: Route.MetaArgs) {
  return errorPageMeta(error, matches);
}

export default function WorkbenchNotFound() {
  // Unreachable: the loader always throws. A route needs a component for its boundary to render.
  return null;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    // A <div>: this boundary renders through root.tsx's <Outlet/>, inside its <main>.
    <div className="tlr-admin-stub">
      <h1>{notFound ? "Nothing here" : "Something went wrong"}</h1>
      <p>
        {notFound
          ? "This Workbench address doesn’t lead to a page or a tab."
          : "This part of the Workbench didn’t load."}
      </p>
      <p>
        <Link to="/workbench">Back to the Workbench</Link>
      </p>
    </div>
  );
}
