import { useEffect, useRef } from "react";
import { data, redirect, useFetcher, type ShouldRevalidateFunctionArgs, type SubmitTarget } from "react-router";

import type { Route } from "./+types/workbench.content.feeds";
import { SiteFeedsForm } from "../components/SiteFeedsForm";
import {
  backendErrorMessage,
  backendHeaders,
  type SiteSettingsRead,
  type SiteSettingsUpdate,
} from "../lib/api.server";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// /workbench/content/feeds — Content → Feeds (ADR-0105): the site-level feed REGISTRY (BIND-01, 2026-08-17). Configure a
// feed once here; a page places it by name via a {{#feed.NAME}} token or a Media block,
// exactly the way it already places a media item by id. This route is the SiteFeedsForm
// mirror of workbench.site.tsx's ContactForm — same loader/action/debounced-autosave shape,
// one array field instead of a dozen strings, and it reuses FeedsEditor VERBATIM (the same
// component the page editor's Feeds tab renders) rather than a second implementation.
//
// Matches schemas/site_settings.py's MAX_SITE_FEEDS — looser than a page's own
// MAX_FEED_ROWS cap (workbench.$slug.tsx) since this list is shared across every page.

export async function loader({ request, context }: Route.LoaderArgs) {
  // Same gate as workbench.site.tsx: check a session-scoped endpoint, not the public
  // /api/site-settings (which answers 200 to anon and could never fire the redirect).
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
  if (unauthenticated) throw redirect("/login?next=/workbench/content/feeds");

  const res = await fetch(`${context.apiUrl}/api/site-settings`, {
    headers: backendHeaders(request),
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect("/login?next=/workbench/content/feeds");
  if (!res.ok) {
    return {
      settings: null as SiteSettingsRead | null,
      loadError: `Couldn’t load the feed registry (HTTP ${res.status}).`,
    };
  }
  return {
    settings: (await res.json()) as SiteSettingsRead,
    loadError: null as string | null,
  };
}

type ActionResult = { error: string | null };

export async function action({ request, context }: Route.ActionArgs) {
  const payload = (await request.json()) as SiteSettingsUpdate;
  const res = await fetch(`${context.apiUrl}/api/site-settings`, {
    method: "PUT",
    headers: backendHeaders(request, true),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect("/login?next=/workbench/content/feeds");
  if (!res.ok) {
    return data<ActionResult>(
      { error: await backendErrorMessage(res, `Save failed (HTTP ${res.status}).`) },
      { status: res.status },
    );
  }
  return { error: null } satisfies ActionResult;
}

export function meta() {
  return [{ title: "Workbench · Feeds" }];
}

// Same reasoning as workbench.site.tsx: the debounced PUT re-baselines the form itself, so
// suppress the loader revalidation it would otherwise race.
export function shouldRevalidate({
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
  if (formMethod && formMethod.toUpperCase() === "PUT") return false;
  return defaultShouldRevalidate;
}

export default function EditorSiteFeedsTab({ loaderData }: Route.ComponentProps) {
  const { settings, loadError } = loaderData;

  if (loadError) {
    return <p role="alert" className="tlr-admin-error">{loadError}</p>;
  }

  // BACKLOG-0136 — the editor is SiteFeedsForm, rendered here and on every page's Feeds tab.
  // `action` points at THIS route, so both render sites submit to the one action above. No
  // `onSaved`: this route's own loader is the source of truth here, so there is nothing to
  // report upward.
  return <SiteFeedsForm initialFeeds={settings?.feeds ?? []} action="/workbench/content/feeds" />;
}
