import { useEffect, useMemo, useRef, useState } from "react";
import { data, redirect, useFetcher, type ShouldRevalidateFunctionArgs, type SubmitTarget } from "react-router";

import type { Route } from "./+types/workbench.content.galleries";
import { SiteGalleriesForm } from "../components/SiteGalleriesForm";
import {
  backendErrorMessage,
  backendHeaders,
  type SiteSettingsRead,
  type SiteSettingsUpdate,
} from "../lib/api.server";
import { useToast, ImagePickerProvider, type ImagePickerUpload } from "../components/primitives";
import { galleryRowsToBindings, seedGalleryRow, type GalleryRow, type MediaItem } from "./workbench.$slug";
// GalleriesEditor's own furniture (the sticky pane header, "+Gallery"/"Add your first
// gallery" links, the empty state) — `media-split.scss` styles it, but this route reuses
// the component "VERBATIM" (see below) without the CSS import that comes along with it on
// the page editor's Media tab (workbench.$slug.media.tsx, the only other importer). Route-
// based code splitting means that file's CSS never reaches this route on its own, so
// `.tlr-media-panel-add` resolved to nothing here and every "+action" fell back to a raw,
// unstyled `<button>` (John, 2026-08-19) instead of the canon blue Roboto utility link
// every other "+X" control in the workbench uses.
import "../components/media-split.scss";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// /workbench/content/galleries — Content → Galleries (ADR-0105): the site-level gallery REGISTRY
// (BIND-01, 2026-08-17), listed as a Table like its Content siblings.
// Configure a gallery once here; a page places it by name via a {{gallery.NAME}} token or an
// Image block, exactly the way it already places a media item by id. Mirrors
// workbench.site-feeds.tsx exactly — same loader/action/debounced-autosave shape — and
// reuses GalleriesEditor VERBATIM (the same component the page editor's Images tab renders,
// generic since BIND-01) with no `pagePlacement`: there is no single page to filter "On this
// page" against here, so the editor shows every gallery under "All" and hides that toggle.
//
// Matches schemas/site_settings.py's MAX_SITE_GALLERIES — looser than a page's own
// MAX_GALLERY_ROWS cap (workbench.$slug.tsx) since this list is shared across every page.


export async function loader({ request, context }: Route.LoaderArgs) {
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
  if (unauthenticated) throw redirect("/login?next=/workbench/content/galleries");

  const headers = backendHeaders(request);
  const res = await fetch(`${context.apiUrl}/api/site-settings`, {
    headers,
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect("/login?next=/workbench/content/galleries");
  if (!res.ok) {
    return {
      settings: null as SiteSettingsRead | null,
      allImages: [] as MediaItem[],
      loadError: `Couldn’t load the gallery registry (HTTP ${res.status}).`,
    };
  }

  // The gallery editor's item picker needs the media library the same way the page
  // editor's does (ImagePickerProvider, below) — this route just isn't scoped to any one
  // page, so there's no `onPage`/attach concept here, only the full library.
  let allImages: MediaItem[] = [];
  try {
    const allRes = await fetch(`${context.apiUrl}/api/media`, {
      headers,
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (allRes.ok) allImages = (await allRes.json()) as MediaItem[];
  } catch {
    // leave empty — the picker's "Choose existing" tab is simply honest-empty
  }

  return {
    settings: (await res.json()) as SiteSettingsRead,
    allImages,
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
  if (res.status === 401) throw redirect("/login?next=/workbench/content/galleries");
  if (!res.ok) {
    return data<ActionResult>(
      { error: await backendErrorMessage(res, `Save failed (HTTP ${res.status}).`) },
      { status: res.status },
    );
  }
  return { error: null } satisfies ActionResult;
}

export function meta() {
  return [{ title: "Workbench · Galleries" }];
}

export function shouldRevalidate({
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
  if (formMethod && formMethod.toUpperCase() === "PUT") return false;
  return defaultShouldRevalidate;
}

export default function EditorSiteGalleriesTab({ loaderData }: Route.ComponentProps) {
  const { settings, allImages, loadError } = loaderData;

  // GalleriesEditor's item picker requires an <ImagePickerProvider> ancestor (the same one the
  // page editor's layout hosts for its own tabs) — this route has no such ancestor of its own,
  // since it sits at the top-level /workbench/* tab bar, not nested under the page editor.
  // Mirrors workbench.$slug.tsx's own construction exactly, minus the page-scoped
  // onPage/attach concept this route has no use for (pageId: "" — the same "no page to attach
  // to" case an ImagePicker consumer like a module logo already uses).
  // Newest first (John, 2026-09-01): `allImages` is already newest-first from the loader, a
  // fresh upload belongs ahead of it, and extraImages accumulates newest-first too.
  const [extraImages, setExtraImages] = useState<MediaItem[]>([]);
  const mergedImages = useMemo(() => {
    const seen = new Set(allImages.map((m) => m.id));
    return [...extraImages.filter((m) => !seen.has(m.id)), ...allImages];
  }, [allImages, extraImages]);
  const imageUpload = useMemo<ImagePickerUpload>(
    () => ({
      action: "/media-upload",
      pageId: "",
      onUploaded: (item) =>
        setExtraImages((prev) =>
          prev.some((x) => x.id === item.id) ? prev : [item as MediaItem, ...prev],
        ),
    }),
    [],
  );

  if (loadError) {
    return <p role="alert" className="tlr-admin-error">{loadError}</p>;
  }

  // BACKLOG-0136 — the editor is SiteGalleriesForm, rendered here and on every page's Images
  // tab, both submitting to THIS route's action. No `onSaved`: this route's own loader is the
  // source of truth here.
  return (
    <ImagePickerProvider allImages={mergedImages} upload={imageUpload}>
      <SiteGalleriesForm
        initialGalleries={settings?.galleries ?? []}
        action="/workbench/content/galleries"
        presentation="table"
      />
    </ImagePickerProvider>
  );
}
