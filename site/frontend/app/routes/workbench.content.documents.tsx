import { redirect } from "react-router";

import type { Route } from "./+types/workbench.content.documents";
import { SiteDocuments } from "../components/documents/SiteDocuments";
import { backendHeaders } from "../lib/api.server";
import type { SiteDocument } from "../lib/site-documents";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// /workbench/content/documents — BACKLOG-0155. PDFs a page links to, with an address that
// survives every rebuild. The list is read server-side so the first paint is the real list;
// upload and delete run from the browser (lib/site-documents.ts) and update it in place.

export async function loader({ request, context }: Route.LoaderArgs) {
  const res = await fetch(`${context.apiUrl}/api/documents`, {
    headers: backendHeaders(request),
    signal: boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect("/login?next=/workbench/content/documents");
  if (!res.ok) {
    return {
      documents: [] as SiteDocument[],
      loadError: `Couldn’t load the documents (HTTP ${res.status}).`,
    };
  }
  return { documents: (await res.json()) as SiteDocument[], loadError: null as string | null };
}

export function meta() {
  return [{ title: "Workbench · Documents" }];
}

export default function EditorSiteDocumentsTab({ loaderData }: Route.ComponentProps) {
  const { documents, loadError } = loaderData;
  if (loadError) {
    return <p role="alert" className="tlr-admin-error">{loadError}</p>;
  }
  return <SiteDocuments initial={documents} />;
}
