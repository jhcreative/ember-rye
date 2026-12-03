import { redirect } from "react-router";

import type { Route } from "./+types/workbench.moved";
import { movedWorkbenchPath } from "../lib/workbench-nav";

// Addresses from before ADR-0105 — /workbench/site-feeds, /site-galleries, /site-documents,
// /tags, /analytics (and its statements and requests) — forward to where their view lives now,
// query kept. Permanent (301): the IA moved, the old address will not come back. An address
// routed here that the table doesn't know is a routing mistake, and says so as a 404.
export function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const to = movedWorkbenchPath(url.pathname, url.search);
  if (to) throw redirect(to, 301);
  throw new Response("Not found", { status: 404 });
}

// A form posted to an old address (a page open across the deploy) is sent on too; 308 keeps
// the method, so the write reaches the route that owns it now.
export function action({ request }: Route.ActionArgs) {
  const url = new URL(request.url);
  const to = movedWorkbenchPath(url.pathname, url.search);
  if (to) throw redirect(to, 308);
  throw new Response("Not found", { status: 404 });
}

export default function Moved() {
  return null;
}
