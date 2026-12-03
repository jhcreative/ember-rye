import { Link, redirect, useParams } from "react-router";
import { AdminSurface } from "../modules/AdminSurface";

import type { Route } from "./+types/workbench.commerce.$moduleKey.$view";
import { backendHeaders } from "../lib/api.server";
import { moduleRegistry } from "../modules";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// /workbench/commerce/:moduleKey/:view — the generic mount for a module's site-level sub-view
// (ECOM-FRESH-M6b).
//
// CORE NAMES NO MODULE HERE, and that is the entire design. `:moduleKey` is looked up in the
// registry and `:view` in that entry's `siteConfigViews`; nothing in this file knows that
// `ecom` exists or that a payment-script report is a thing. The same seam serves the next
// module that needs one route more than a settings panel — an integration's delivery log, an
// analytics export — without a core change (ADR-0047).
//
// WHY A SUB-ROUTE RATHER THAN MORE OF THE COMMERCE TAB. The Commerce tab is a two-column
// settings template split by the saddle-stitch seam. A data grid dropped into the left column
// would fight the Stack's gap rhythm and force a horizontal scroll at that width (PQ-15), and
// a full-width third region under the columns would break the template the seam exists to
// express while putting a rarely-read table above content an operator uses daily (PQ-9). A
// document is not a dashboard: it earns its own page, reached from the panel that summarises it.
export function meta() {
  return [{ title: "Workbench · Commerce" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  // THIS ROUTE IS NOT NESTED UNDER THE COMMERCE TAB — `routes.ts` registers it as its own
  // sibling (`commerce/:moduleKey/:view`), so the tab's gate does not run for it. Without this
  // loader a lapsed session rendered the document's shell and reported "Couldn't load the
  // payment script evidence": a client-side 401 dressed as a data problem, on the one surface
  // whose entire purpose is to be a record you can trust (PQ-5).
  //
  // GATE ON `/api/auth/me`, NOT ON THE MODULE'S OWN DATA. The view fetches its evidence
  // client-side after render; by then the redirect has to happen inside a component. Ask the
  // one endpoint that requires a session before the shell exists.
  //
  // TWO THINGS HERE ARE LOAD-BEARING and both were learned the hard way (2026-08-04):
  //   * `request.signal` + a catch that treats failure as VALID. React Router aborts a
  //     navigation's loaders the moment a newer navigation starts — an ordinary second click.
  //     An uncaught AbortError escapes as an unhandled rejection ("signal is aborted without
  //     reason"), and redirecting on a result React Router is already discarding would bounce a
  //     signed-in editor to /login mid-click. We redirect only on a 401 we actually received.
  //   * The REDIRECT CONDITION is what caused ERR_TOO_MANY_REDIRECTS the first time this gate
  //     was attempted — not the encoding of `next`, which was the standing suspicion and is
  //     wrong. `searchParams.get()` DECODES, so a percent-encoded path still reaches
  //     `login.tsx`'s `safeNext` as "/workbench/…" and is honoured; `SessionTimeout`'s
  //     `loginHref()` has shipped `encodeURIComponent` on this exact parameter all along.
  //     The loop is this: redirect on ANY failure → /login → the session is in fact valid, so
  //     login's own loader redirects straight back to `next` → the loader fails again → round
  //     and round. Redirecting only on a 401 we actually received is what breaks it, which is
  //     the same rule the catch above states. `URL.pathname` is used because it is already the
  //     raw same-site absolute path, not because an encoded one would fail.
  let unauthenticated = false;
  try {
    const auth = await fetch(`${context.apiUrl}/api/auth/me`, {
      headers: backendHeaders(request),
      signal: boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS),
    });
    unauthenticated = auth.status === 401;
  } catch {
    unauthenticated = false;
  }
  if (unauthenticated) throw redirect(`/login?next=${new URL(request.url).pathname}`);
  return null;
}

export default function ModuleSiteConfigView() {
  const { moduleKey, view } = useParams();
  const entry = moduleKey ? moduleRegistry[moduleKey] : undefined;
  const View = entry && view ? entry.siteConfigViews?.[view] : undefined;

  // AN UNKNOWN VIEW SAYS SO, rather than rendering an empty shell. A module can be uninstalled
  // while a bookmark to one of its surfaces survives, and a blank page under a real-looking
  // heading reads as "this exists and has nothing in it" — which is a different and wrong
  // statement (PQ-5).
  if (!View) {
    return (
      <>
        <h1>Not available</h1>
        <p>
          That surface isn’t installed on this site.{" "}
          <Link to="/workbench/commerce">Back to Commerce</Link>
        </p>
      </>
    );
  }

  return (
    <AdminSurface>
      <View />
    </AdminSurface>
  );
}
