import { useEffect, useMemo, useState } from "react";
import { Outlet, data, redirect, useFetcher, type ShouldRevalidateFunctionArgs } from "react-router";

import type { Route } from "./+types/workbench.site";
import { backendErrorMessage, backendHeaders, type SiteSettingsRead } from "../lib/api.server";
import {
  Button,
  type ColorStatus,
  ImagePickerProvider,
  type ImagePickerUpload,
  ImageUpload,
  Segmented,
  SidePanel,
  Stack,
  TextInput,
} from "../components/primitives";
import type { MediaItem } from "../lib/media-item";
import { SectionTabs } from "../components/SectionTabs";
import type { UseForm } from "../components/forms/useForm";
import { contrastRatio } from "../lib/contrast";
import { PAGE_FETCH_TIMEOUT_MS, UPLOAD_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { AA_MIN, HEX_RE, useSiteSettingsForm, type ContactForm } from "../lib/site-settings-form";
import { loadSiteSettings, putSiteSettings } from "../lib/site-settings.server";
import { SITE_TABS } from "../lib/workbench-nav";

// /workbench/site — the Site tab. Published site-wide settings; this slice is the
// CONTACT INFO the public footer + structured data consume (Site tab phase B).
// Branding (logo → header + favicon) lands here next (phase C).
//
// The form is the master `useForm` over the contact fields, client-JSON submitted
// to THIS route's action (same-origin, ADR-0017), which forwards the cookie to the
// backend PUT. Gated by the root loader; a 401 here means the cookie lapsed.

// The ContactForm, its validators and its autosave live in lib/site-settings-form.ts (shared with
// Audience → Settings since ADR-0105); the read and the save in lib/site-settings.server.ts.

// The four brand-colour tokens (HERO-01 / ADR-0025), in display order. The labels
// and role notes are the editor's; the values live on site_settings and drive the
// whole runtime token system (root.tsx). The WCAG floor on body-text↔background is
// enforced here (live) and at the edge (422) — the engine, not a preference.
export type BrandKey = "brand_primary" | "brand_secondary" | "brand_background" | "brand_text";
export const BRAND_FIELDS: { key: BrandKey; label: string }[] = [
  { key: "brand_primary", label: "Primary" },
  { key: "brand_secondary", label: "Secondary" },
  { key: "brand_background", label: "Background" },
  { key: "brand_text", label: "Body text" },
];

export async function loader({ request, context }: Route.LoaderArgs) {
  const loaded = await loadSiteSettings(request, context.apiUrl, "/workbench/site");
  // BACKLOG-0511 — Brand's footer image is chosen through the shared ImagePicker, which reads the
  // media library the way the galleries registry's does. A failed read leaves the picker's
  // "Choose existing" tab honestly empty; uploading still works.
  let allImages: MediaItem[] = [];
  if (loaded.settings) {
    try {
      const res = await fetch(`${context.apiUrl}/api/media`, {
        headers: backendHeaders(request),
        signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
      });
      if (res.ok) allImages = (await res.json()) as MediaItem[];
    } catch {
      // leave empty
    }
  }
  return { ...loaded, allImages };
}

type ActionResult = { error: string | null };

export async function action({ request, context }: Route.ActionArgs) {
  // The contact form is a client-JSON submit (ADR-0017); the logo is multipart
  // (upload) or a discrete clear — its own immediate write, like the media tab.
  // Branch on content-type, mirroring the page editor's action.
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    return putSiteSettings(request, context.apiUrl, "/workbench/site");
  }

  // Icon-set operations (multipart) — their own immediate writes. We return
  // {error:null} (not a redirect) so react-router revalidates the loader for this POST
  // and the previews + header/favicon refresh from the real response.
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  if (intent === "delete-icon") {
    const res = await fetch(`${context.apiUrl}/api/site-settings/icon`, {
      method: "DELETE",
      headers: backendHeaders(request),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/site");
    if (!res.ok) {
      return data<ActionResult>(
        { error: await backendErrorMessage(res, `Couldn’t clear the icon (HTTP ${res.status}).`) },
        { status: res.status },
      );
    }
    return { error: null } satisfies ActionResult;
  }

  if (intent === "upload-icon") {
    const mark = form.get("mark");
    if (!(mark instanceof File) || mark.size === 0) {
      return data<ActionResult>({ error: "Choose an icon to upload." }, { status: 400 });
    }
    const forwarded = new FormData();
    forwarded.append("mark", mark, mark.name);
    // "generate" (derive favicon from the mark) | "upload" (a supplied SVG/.ico).
    const mode = String(form.get("favicon_mode") ?? "generate");
    forwarded.append("favicon_mode", mode);
    const favicon = form.get("favicon");
    if (mode === "upload" && favicon instanceof File && favicon.size > 0) {
      forwarded.append("favicon", favicon, favicon.name);
    }
    // Optional alt; blank → the backend defaults it to the site name.
    const alt = String(form.get("alt") ?? "").trim();
    if (alt) forwarded.append("alt", alt);
    const res = await fetch(`${context.apiUrl}/api/site-settings/icon`, {
      method: "POST",
      headers: backendHeaders(request),
      body: forwarded,
      signal: AbortSignal.timeout(UPLOAD_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/site");
    if (!res.ok) {
      // Backend 422 surfaced verbatim — too small / unsafe SVG / unrenderable (C-3).
      return data<ActionResult>(
        { error: await backendErrorMessage(res, `Icon upload failed (HTTP ${res.status}).`) },
        { status: res.status },
      );
    }
    return { error: null } satisfies ActionResult;
  }

  return data<ActionResult>({ error: "Unknown action." }, { status: 400 });
}

export function meta() {
  return [{ title: "Workbench · Site" }];
}

// Save-on-change PUTs revalidate the loader by default — which races the form's
// own re-baseline and leaves the status stuck on "Unsaved changes" after a saved
// edit. The form IS the source of truth post-save (it re-baselines on success), so
// suppress the revalidation for our PUT (mirrors the page editor, editor.$slug.tsx).
export function shouldRevalidate({
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
  if (formMethod && formMethod.toUpperCase() === "PUT") return false;
  return defaultShouldRevalidate;
}

// The per-field role / validation readout (John + Jony, 2026-06-27) — the `status`
// fed to each <ColorInput>:
//   • primary / secondary ALWAYS report their role — muted when the colour is dark
//     enough to read on the background (so it can carry display/headings/actions),
//     else danger "Accent Only". These NEVER block the save: a too-pale brand colour
//     simply falls back (link-blue for fills, the gated body text for headings).
//   • background / body text report ONLY the failing-pair message (danger) — that
//     pair is the WCAG save gate (sub-4.5:1 can't save, AC-2). A valid pair shows
//     nothing (no positive message, John). A malformed sibling stays quiet (it
//     reports its own hex error) so the pair message isn't misattributed.
export function brandFieldStatus(key: BrandKey, value: string, values: ContactForm): ColorStatus | null {
  if (!HEX_RE.test(value)) return { label: "Enter a 6-digit hex, e.g. #1E2A38.", tone: "danger" };
  const bg = values.brand_background;
  const text = values.brand_text;
  const readsOn = (c: string, on: string) => HEX_RE.test(on) && contrastRatio(c, on) >= AA_MIN;
  switch (key) {
    case "brand_primary":
      return readsOn(value, bg)
        ? { label: "Display, Headings & Primary Actions", tone: "muted" }
        : { label: "Accent Only", tone: "danger" };
    case "brand_secondary":
      return readsOn(value, bg)
        ? { label: "Secondary Actions & Accents", tone: "muted" }
        : { label: "Accent Only", tone: "danger" };
    case "brand_background":
      return !HEX_RE.test(text) || readsOn(text, value)
        ? null
        : { label: "Contrast too low for background", tone: "danger" };
    case "brand_text":
      return !HEX_RE.test(bg) || readsOn(value, bg)
        ? null
        : { label: "Contrast too low for body text", tone: "danger" };
  }
}


// What every Site section reads from the layout through the outlet (John, 2026-09-18: the
// three seamed columns became a SECONDARY TAB ROW — Brand · Contact · Fine Print · Export since
// ADR-0105). The layout owns the ONE settings form and its autosave; a section renders its
// fields inside its own <form onSubmit> (Enter still saves) and never holds form state of
// its own, so switching tabs loses nothing: the layout stays mounted across child routes,
// the debounce keeps ticking, and a half-typed Contact field is still there when you come
// back from Brand. Fine Print and Export are NOT in this form — the footer keeps its own
// PATCH route and Export saves nothing — so they read only what they need from here.
export interface SiteOutletContext {
  form: UseForm<ContactForm>;
  settings: SiteSettingsRead | null;
  /** Enter in any field saves immediately (handleSubmit surfaces errors first). */
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  /** Brand's icon tiles open the shared Site-icon SidePanel the layout renders. */
  openIconPanel: () => void;
}

export default function EditorSiteTab({ loaderData }: Route.ComponentProps) {
  const { settings, loadError, allImages } = loaderData;
  // The one settings form and its autosave (lib/site-settings-form.ts), saving through THIS
  // route's action.
  const { form, onSubmit } = useSiteSettingsForm(settings, "/workbench/site");

  // The icon set is a separate multipart path (its own fetcher) — not part of the
  // contact JSON form. It opens in a SidePanel from the Brand icon tiles. Alt prefills
  // from the saved value; blank → backend defaults it to the site name.
  const iconFetcher = useFetcher<ActionResult>();
  const iconBusy = iconFetcher.state !== "idle";
  const [alt, setAlt] = useState(settings?.icon_alt ?? "");
  const [panelOpen, setPanelOpen] = useState(false);
  const [faviconMode, setFaviconMode] = useState<"generate" | "upload">("generate");
  const hasIcon = Boolean(settings?.icon_mark);
  const markUrl = settings?.icon_mark ?? null;
  // Favicon preview: the crisp SVG when present, else the .ico (browsers render both in <img>).
  const faviconUrl = settings?.favicon_svg ?? settings?.favicon_ico ?? null;

  // The picker's library (BACKLOG-0511, the footer image): the loader's list plus anything
  // uploaded through the picker since, newest first, as the galleries registry builds it.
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
        setExtraImages((prev) => (prev.some((x) => x.id === item.id) ? prev : [item as MediaItem, ...prev])),
    }),
    [],
  );

  // Close the panel after a confirmed icon save/clear (the loader revalidates for the POST
  // and the tiles repaint from the real response).
  useEffect(() => {
    if (iconFetcher.state === "idle" && iconFetcher.data?.error === null) setPanelOpen(false);
  }, [iconFetcher.state, iconFetcher.data]);

  if (loadError) {
    return <p role="alert" className="tlr-admin-error">{loadError}</p>;
  }

  const context: SiteOutletContext = {
    form,
    settings,
    onSubmit,
    openIconPanel: () => setPanelOpen(true),
  };

  // The Site tab is a LAYOUT with a secondary tab row (John, 2026-09-18): Brand · Contact ·
  // Fine Print (the footer, no longer a top-level tab) · Export. It replaced the three
  // saddle-stitched columns + the Export SeamBand. Audience (Email, Analytics, Social), once
  // the row's first tab, is Audience → Settings since ADR-0105: a site's identity here, how it
  // reaches and measures people there. The row sticks (SectionTabs, shared with Content and
  // Audience), so the section's options never scroll away.
  //
  // WHY tabs, and why the seams and the band went together. Three columns behind two
  // seams asked the operator to scan the whole settings surface to change a phone number;
  // the row names the five things Site is FOR, and each screen is one calm column. Export
  // keeps every property the seam gave it — a deliberate gesture away, never in the reading
  // path of a routine edit (something LEAVES THE BUILDING there; PORT-04's own note) — as
  // the last tab rather than a plane that slides in from the right. Same idiom as the
  // page editor's own bar: a layout owning the form, children through the outlet, no
  // second implementation.
  //
  // No save-on-navigate. The page editor needs it because its children are separate
  // surfaces of one PUT; here the layout — and this one form — stays mounted while the
  // children swap, so the 900 ms autosave above carries across a tab switch untouched.

  return (
    <SectionTabs label="Site sections" items={SITE_TABS}>
      <ImagePickerProvider allImages={mergedImages} upload={imageUpload}>
        <Outlet context={context} />
      </ImagePickerProvider>

      {/* Site-icon editor — opened from either tile. Step 1 the mark (SVG/PNG), step 2 the
          favicon choice. Multipart fetcher; the panel closes on a confirmed save (effect). */}
      <SidePanel open={panelOpen} onClose={() => setPanelOpen(false)} title="Site icon">
        <Stack gap="medium">
          <iconFetcher.Form method="post" encType="multipart/form-data" action="/workbench/site">
            <input type="hidden" name="intent" value="upload-icon" />
            <input type="hidden" name="favicon_mode" value={faviconMode} />
            <Stack gap="medium">
              <ImageUpload
                id="icon-mark"
                name="mark"
                label={hasIcon ? "Replace icon" : "Your icon"}
                accept="image/svg+xml,image/png"
                hint="SVG, or PNG 300×300 or larger. Transparent is best."
                required
              />
              <Stack gap="narrow">
                <Segmented
                  label="Favicon"
                  options={[
                    { value: "generate", label: "Generate from my icon" },
                    { value: "upload", label: "Upload my own" },
                  ]}
                  value={faviconMode}
                  onChange={setFaviconMode}
                />
                {faviconMode === "upload" ? (
                  <ImageUpload
                    id="icon-favicon"
                    name="favicon"
                    label="Favicon file"
                    accept="image/svg+xml,.ico,image/x-icon,image/vnd.microsoft.icon"
                    hint="SVG or .ico"
                    required
                  />
                ) : null}
              </Stack>
              <TextInput
                id="icon-alt"
                name="alt"
                label="Icon alt text"
                value={alt}
                onChange={setAlt}
                placeholder="Defaults to your site name"
              />
              {iconFetcher.data?.error ? (
                <p role="alert" className="tlr-admin-error">{iconFetcher.data.error}</p>
              ) : null}
              <div className="tlr-admin-actions">
                <Button type="submit" disabled={iconBusy}>
                  {iconBusy ? "Saving…" : "Save icon"}
                </Button>
              </div>
            </Stack>
          </iconFetcher.Form>

          {hasIcon ? (
            <iconFetcher.Form method="post" encType="multipart/form-data" action="/workbench/site">
              <input type="hidden" name="intent" value="delete-icon" />
              <Button variant="text" type="submit" disabled={iconBusy}>
                Remove icon
              </Button>
            </iconFetcher.Form>
          ) : null}
        </Stack>
      </SidePanel>
    </SectionTabs>
  );
}
