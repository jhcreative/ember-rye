import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AdminSurface } from "../modules/AdminSurface";
import {
  data,
  Outlet,
  redirect,
  useFetcher,
  useLocation,
  type ShouldRevalidateFunctionArgs,
} from "react-router";

import type { Route } from "./+types/workbench.$slug";
import {
  backendErrorMessage,
  backendHeaders,
  type PageListItem,
  type ContentMode,
  type HeroLayout,
  type MediaRead,
  type PageBlock,
  type PageRead,
  type PageRenameRequest,
  type PageRenameResult,
  type PageUpdate,
  type SiteSettingsRead,
  type TagRead,
} from "../lib/api.server";
import { skipEditorRevalidation, skipTabNavigation } from "../lib/editor-revalidate";
import { renameEndpoint } from "../lib/page-rename";
import { claimedEditorTabs, isReviewTarget } from "../lib/module-editor-tab";
import { modulePlacedGalleryNames } from "../lib/module-placed-galleries.server";
import { fetchViewerFields } from "../lib/viewer-role.server";
import {
  itemCoreTabs,
  resolveItemEditor,
  type ItemEditorCalibration,
} from "../lib/module-item-editor";
import { decodePlacement, encodePlacement, parentOptions } from "../lib/page-tree";
import { bylinePatch } from "../lib/byline-patch";
import { publishedOnOf } from "../lib/published-date";
import { useSavedFields } from "../lib/saved-fields";
import { coverPatch } from "../lib/page-cover";
import { relativizeMediaUrls } from "../lib/media-url";
import { isCompleteFeedRow } from "../lib/feed-completeness";
import { galleryRowsToBindings } from "../lib/gallery-completeness";
import { heroTextFieldsOf, heroTextPatch } from "../lib/hero-text";
import { moduleRegistry } from "../modules/index";
import { PageSettingsLink, PageSettingsPanel } from "../components/PageSettingsPanel";
import { PageChangedNotice } from "../components/PageChangedNotice";
import { PAGE_CHANGED_LINE, pageChangedOf } from "../lib/page-changed";
import { usePageVersionGuard, type SaveAnswer } from "../lib/usePageVersionGuard";
import { Tab, ImagePickerProvider, useToast, type ImagePickerUpload } from "../components/primitives";
import { useForm, type UseForm } from "../components/forms/useForm";
import { required } from "../components/forms/validators";
import { coerceSectionBlocks, dropIncompleteOuterBlocks, savedBlockAtRisk } from "../lib/section/section-model";

// Workbench/auth chrome stylesheet (BACKLOG-0113).
//
// THIS IMPORT IS NOT REDUNDANT WITH routes/workbench.tsx. `routes.ts` declares TWO
// separate TOP-LEVEL workbench branches — `route("workbench", ...)` for the tabbed
// config layout, and `route("workbench/:slug", ...)` for the page editor. The second
// is NOT a child of the first, so a stylesheet imported by workbench.tsx never reaches
// this route or any of its six tabs. Caught by the Tier 3 instance e2e when
// /workbench/home lost its 24px admin gutter (`.tlr-admin-tabpanel` padding) while
// /workbench/site kept it — the two routes load different chunks.
import "../workbench.scss";

// /workbench/:slug — the page editor, now a TABBED layout (FORMS-02). This route is
// the LAYOUT: it owns the master useForm (the whole PUT body), the Tab bar, the
// single global Publish action, and the <Outlet/> that renders the active tab's
// fields. Each tab is a child route (content / code / feeds / media) that reads
// the master form from outlet context and binds its slice — so form state lives
// ABOVE the outlet and survives tab switches (the layout never unmounts while the
// :slug is unchanged).
//
// SAVE-ON-NAVIGATE (John's model): switching tabs IS saving. Leaving a tab fires
// a JSON PUT of the current body when there are valid changes; if the changes are
// invalid the errors surface and nothing is sent (the in-memory draft persists,
// so no work is lost). Publish is the ONLY global button, disabled unless the
// form is valid. There is no separate Save button.
//
// The master form is client-JSON submitted to THIS route's action (same-origin),
// never browser→FastAPI direct (C-7/CSRF). The action forwards the session cookie
// to the backend PUT (api.server.ts). Media stays action-based (multipart ≠ JSON)
// and lives in its own tab with its own fetchers.

// The shared library row (lib/media-item; re-exported so every import path stays).
import type { MediaItem } from "../lib/media-item";
export type { MediaItem } from "../lib/media-item";

// Max feed bindings editable per page (matches the backend MAX_FEEDS_PER_PAGE).
export const MAX_FEED_ROWS = 8;

// The Feeds row model and its mappers live in `lib/feed-row` (BACKLOG-0173 — extracted so
// they are testable; see that file). Re-exported here so the nine components that import
// them from the route keep their paths.
export {
  blankFeedRow,
  cleanFeedRowRecords,
  feedRowToBinding,
  seedFeedRow,
  type FeedKind,
  type FeedRecord,
  type FeedRecordValue,
  type FeedRow,
  type FeedType,
  type ReviewRow,
  type StaticFeedMeta,
} from "../lib/feed-row";
import { cleanFeedsOf, feedRowToBinding, seedFeedRow, type FeedRow } from "../lib/feed-row";
import { editorPath, landSave, settleKind } from "../lib/editor-settle";
import { PAGE_FETCH_TIMEOUT_MS, UPLOAD_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { sessionExpiredRedirect } from "../lib/editor-session.server";
import { seedGalleryRow, type GalleryRow } from "../lib/gallery-row";
import { onPageThisSession } from "../lib/on-page-merge";
import { pageFormExtrasOf, pageFormExtrasPatch, type PageFormExtras } from "../lib/page-form-extras";

// The gallery form rows (MAX_GALLERY_ROWS, GalleryItemRow, GalleryLayout, GalleryRow,
// seedGalleryRow) live in `lib/gallery-row.ts`, moved verbatim for the 0233 length ratchet, and
// are re-exported here so every `from "./workbench.$slug"` import keeps working.
export { MAX_GALLERY_ROWS, seedGalleryRow } from "../lib/gallery-row";
export type { GalleryItemRow, GalleryLayout, GalleryRow } from "../lib/gallery-row";

// Form GalleryRow[] → the PUT-body bindings (BIND-01): one policy for the page save and the
// site registry's, so an unnamed or itemless binding is dropped rather than saved half-finished
// in both. It lives in `lib/gallery-completeness.ts` (reachable from vitest; its docstring holds
// the silent-drop defect the split keeps testable), re-exported so `workbench.site-galleries.tsx`'s
// `from "./workbench.$slug"` import keeps working. The backend re-validates and 422s (C-3).
export { galleryRowsToBindings };

// The master form shape — the JSON PUT body, in form-friendly types (placement is
// a single token that decodes to parent_slug + nav_area on save). status is NOT in
// the form — it flips via the global Publish button, never autosaved on a tab switch.
// A `type` (not interface) so it satisfies useForm's `Record<string, unknown>`
// constraint and serializes as a JsonObject for the JSON submit — interfaces lack
// the implicit index signature both require (the same reason LoginRequest works).
// The page LAYOUT — which rendering template the page uses. INDEPENDENT of the
// parent/child NAV hierarchy (parent_slug): all four combinations of {layout} ×
// {has-parent} are valid. PageRead always carries a layout (server-defaults to
// 'child'), so the form's value is never absent.
export type PageLayout = "pillar" | "child";

export type EditorForm = {
  title: string;
  // FOOTERNAV: the placement TOKEN (see page-tree decodePlacement) — the single
  // "Placement" select's value. Decodes on save to the two contract fields
  // parent_slug (null = top-level) + nav_area ('header'|'footer'|'private').
  // Replaces the old bare-parent_slug field: the same control now also carries the
  // Footer/Private menu placements, not just the parent.
  placement: string;
  layout: PageLayout; // template choice — NOT nav placement (see placement)
  // HERO-01 Part B — the page's hero composition + the picked hero image. Both ride
  // the master save PUT (save-on-navigate); no separate hero endpoint. hero_media_id
  // is "" when no image is chosen (→ null on save); it's only meaningful for
  // hero_layout==="image_hero" but is kept across layout switches so switching away
  // and back reuses the same image (it's not deleted on switch).
  hero_layout: HeroLayout;
  hero_media_id: string; // "" = none
  // Hero focal point (D-08) — 0..1 fractions for the 4:5 mobile crop; null = auto-centre.
  hero_focal_x: number | null;
  hero_focal_y: number | null;
  // HERO-02 — the Hero Text composition, FLAT here because the master form is flat, and
  // projected into the nested `hero_text` at the save boundary (heroTextPatch, the same
  // idiom as coverPatch). Kept across layout switches like hero_media_id above, so
  // switching away and back reuses the copy.
  hero_eyebrow: string;
  hero_headline: string;
  hero_body: string;
  hero_cta_label: string;
  hero_cta_href: string;
  hero_code_html: string;
  hero_code_scss: string;
  hero_code_js: string;
  // ALBUM-04 — the page's CARD cover (its thumbnail in a parent's album grid) and the
  // focal point of its 4:3 crop. Distinct from the hero: the hero is a Panels composition,
  // the cover is page metadata that a code-mode page has too. "" = none → null on save,
  // and a focal never persists without an image (coverPatch, PQ-21).
  thumbnail_media_id: string; // "" = none
  thumbnail_focal_x: number | null;
  thumbnail_focal_y: number | null;
  search_phrase: string; // "" = no AEO target phrase → null on save
  meta_description: string; // "" = no meta description → null on save
  og_title: string; // BACKLOG-0226 — "" = use the title → null on save
  subtitle: string; // "" = no subtitle → null on save
  byline: string; // BACKLOG-0209 — "" = not set; sent only when changed (bylinePatch)
  published_on: string; // BACKLOG-0454 — YYYY-MM-DD, "" = none; sent only when changed
  tag_slugs: string[];
  html: string;
  scss: string;
  js: string;
  feeds: FeedRow[];
  galleries: GalleryRow[];
  // BLOCKS-03: the typed block stack + which surface is authoritative. In Code mode
  // the html/scss/js buffers are the source; in Blocks mode `blocks` is (ADR-0023).
  content_mode: ContentMode;
  blocks: PageBlock[];
} & PageFormExtras; // the fields kept in lib/page-form-extras.ts (0233's ceiling)

type LoadedPage = PageRead & { _parentForWrite: string | null };
type ParentOption = { slug: string; title: string };

// What every tab receives via useOutletContext. The form is the live master
// engine; the rest is loader data the tabs render (options, media library).
export interface EditorOutletContext {
  form: UseForm<EditorForm>;
  page: LoadedPage;
  allTags: TagRead[];
  parents: ParentOption[];
  onPage: MediaItem[];
  /** The MERGED media library: the loader's images + anything uploaded this session
   *  (the single source of truth every image surface reads). Freshened without a loader
   *  revalidation — see `imageUpload` below and the merge in EditorLayout. */
  allImages: MediaItem[];
  /** BACKLOG-0198 — an upload the Images tab deleted leaves every grid at once, without a
   *  loader revalidation (the same reason `extraImages` exists). */
  removeImage: (id: string) => void;
  saving: boolean;
  /** The last save error (verbatim backend message), or null. The Content tab renders
   *  the live save status inline after the mode toggle from this + `saving` + form state. */
  saveError: string | null;
  savedBlocks: { type: string }[]; // 0340: the last save's blocks — "Changes not saved" vs "Not saved yet"
  /** Save the page AND flip its publish status (the Page tab's draft↔published toggle).
   *  Publishing runs the publish gate — an incomplete Section 422s and `saveError` names it. */
  setStatus: (status: PageRead["status"]) => void;
  /** ADR-0047 §4 — the module item-editor calibration when this page is a module item
   *  (a child of a module pillar), else null. The Page tab reads `noun` to relabel its
   *  fields and hides the inert Style/Design layout options when it is non-null. */
  itemEditor: ItemEditorCalibration | null;
  /** ECOM-GAL-01 — gallery-binding names a MODULE renders on this page, so core's two
   *  "On this page" filters (Images, Galleries) count them as placed. Seeded by the loader
   *  from the module seam and kept live by `reportPlacedGalleries` below. */
  modulePlacedGalleries: string[];
  /** The SITE-level feed registry (BIND-01) — every block's `feed_name` actually resolves
   *  against this, not the page's own `feeds` field. Loader-sourced (not live-refetched
   *  mid-edit, same posture as `allTags`/`parents`): opening the Content tab right after
   *  creating a site feed in `workbench.site-feeds.tsx` needs a reload to see it, same as
   *  any other loader-sourced list here. */
  siteFeeds: SiteSettingsRead["feeds"];
  /** The SITE-level gallery registry (BIND-01) — every Image block's `gallery_name` actually
   *  resolves against this, not the page's own (now-dead) `galleries` field. Same loader-sourced
   *  posture as `siteFeeds` above (John, 2026-08-21). */
  siteGalleries: SiteSettingsRead["galleries"];
  /** A module editor tab reports the galleries it currently renders — its live answer,
   *  which replaces the loader's for as long as the editor is open. Necessary because the
   *  editor deliberately does NOT revalidate its loader mid-edit (that would reset the
   *  client-owned form), so a choice made on the module's tab would otherwise not reach
   *  the Images tab until a reload. Same shape as the `extraImages` merge above: loader
   *  gives the base, this session's activity freshens it. */
  reportPlacedGalleries: (names: string[]) => void;
  /** ADR-0095 / BACKLOG-0136 — the page's Feeds and Images tabs now EDIT the site registries,
   *  so they report the saved list upward and it replaces the loader's for as long as the
   *  editor is open. Identical mechanism and identical reason to `reportPlacedGalleries`
   *  above: this route deliberately does not revalidate its loader on a PUT (that would reset
   *  the client-owned master form mid-edit), so without this a feed created on page 23 would
   *  not reach page 23's own pickers until a reload — and John's rule is that you add one
   *  without leaving the page you are using it on. */
  reportSiteFeeds: (feeds: SiteSettingsRead["feeds"]) => void;
  reportSiteGalleries: (galleries: SiteSettingsRead["galleries"]) => void;
}

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const headers = backendHeaders(request);

  let listRes: Response;
  try {
    listRes = await fetch(`${context.apiUrl}/api/pages`, {
      headers,
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch {
    throw redirect("/workbench");
  }
  if (listRes.status === 401) await sessionExpiredRedirect(context.apiUrl, params.slug);
  if (!listRes.ok) throw redirect("/workbench");
  const pages = (await listRes.json()) as PageListItem[];

  const listItem = pages.find((p) => p.slug === params.slug);
  if (!listItem) throw redirect("/workbench");
  // A module pillar has no Page tab (BACKLOG-0283a): its bare address opens the console.
  const url = new URL(request.url);
  if (listItem.page_mode === "module" && !listItem.parent_slug && url.pathname.replace(/\/+$/, "") === `/workbench/${params.slug}`)
    throw redirect(`/workbench/${params.slug}/module${url.search}`);

  // ?preview=1 — the editor edits DRAFTS, so it opts into draft visibility explicitly (D-03).
  // The public read gate is `preview AND authenticated`; this request forwards the cookie, so
  // the two reveal the draft for editing while a plain public visit to the same URL 404s it.
  const detailUrl = listItem.parent_slug
    ? `${context.apiUrl}/api/pages/${listItem.parent_slug}/${params.slug}?preview=1`
    : `${context.apiUrl}/api/pages/${params.slug}?preview=1`;
  let res: Response;
  try {
    res = await fetch(detailUrl, { headers, signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS) });
  } catch {
    throw redirect("/workbench");
  }
  if (res.status === 401) await sessionExpiredRedirect(context.apiUrl, params.slug);
  if (res.status === 404 || !res.ok) throw redirect("/workbench");
  const page = (await res.json()) as PageRead;

  let allTags: TagRead[] = [];
  try {
    const tagRes = await fetch(`${context.apiUrl}/api/tags`, {
      headers,
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (tagRes.ok) allTags = (await tagRes.json()) as TagRead[];
  } catch {
    // leave allTags empty
  }

  // The SITE-level feed registry (BIND-01, 2026-08-17) — a second source alongside this
  // page's own `feeds` field below. The Panel/Media block "Replace" picker (BlockStack →
  // PanelBlockEditor/MediaBlockEditor) predates BIND-01 and only offered the page's own
  // `feeds`, while a block's `feed_name` resolves against the SITE registry
  // (routers/integrations.py `get_feed_data` reads `site`, never `page`). A page with none of
  // its own — the normal case, BIND-01's point is one feed shared across pages — showed "no
  // feeds yet" with real site feeds one tab over (John, 2026-08-18).
  //
  // `siteGalleries` rides the same fetch (one `/api/site-settings` call answers both): the
  // Image block's gallery picker had the IDENTICAL bug, reading only this page's own (dead
  // since BIND-01) `page.galleries`, so a gallery created after 2026-08-17 never appeared in
  // the picker though it renders fine on the public page (John, 2026-08-21).
  let siteFeeds: SiteSettingsRead["feeds"] = [];
  let siteGalleries: SiteSettingsRead["galleries"] = [];
  try {
    const siteSettingsRes = await fetch(`${context.apiUrl}/api/site-settings`, {
      headers,
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (siteSettingsRes.ok) {
      const settings = (await siteSettingsRes.json()) as SiteSettingsRead;
      siteFeeds = settings.feeds ?? [];
      siteGalleries = settings.galleries ?? [];
    }
  } catch {
    // leave siteFeeds/siteGalleries empty — the picker still shows the page's own, if any
  }

  const parents = parentOptions(pages).filter((p) => p.slug !== params.slug);

  // ADR-0047 §4 (MOD-ADMIN-02) — is this page one of a module's ITEMS (a child of a module
  // pillar)? If so, resolve the module's item-editor calibration (noun + tab set + the
  // console back target) from the page list + the module registry. Null for a normal page /
  // a module pillar itself → the generic editor. Generic: no module name here (the resolver
  // keys on the parent pillar's page_mode + module_key). Serialised into loader data so both
  // the root breadcrumb and the Page tab read the same calibration.
  const itemEditor = resolveItemEditor(moduleRegistry, pages, listItem);

  let onPage: MediaItem[] = [];
  let allImages: MediaItem[] = [];
  let opRes: Response | null = null;
  let allRes: Response | null = null;
  try {
    [opRes, allRes] = await Promise.all([
      fetch(`${context.apiUrl}/api/media/by-page/${page.id}`, {
        headers,
        signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
      }),
      fetch(`${context.apiUrl}/api/media`, { headers, signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS) }),
    ]);
  } catch {
    // unreachable backend — leave both empty (the panel's empty state; nothing else can render)
  }
  // A DEAD SESSION IS NOT AN EMPTY LIBRARY (BACKLOG-0161, PQ-5). A 401 here used to be
  // kept as `[]`, and the Images tab said "No images uploaded yet" over 133 photographs —
  // the most alarming thing a CMS can tell an owner, under chrome that looked signed in.
  // The page list eighty lines up already does this; the media reads simply did not.
  if (opRes?.status === 401 || allRes?.status === 401) {
    await sessionExpiredRedirect(context.apiUrl, params.slug);
  }
  if (opRes?.ok) onPage = (await opRes.json()) as MediaItem[];
  if (allRes?.ok) allImages = (await allRes.json()) as MediaItem[];

  // ECOM-GAL-01 — galleries a MODULE renders on this page. Core sees the ones it places
  // itself (an Image block, a {{gallery.NAME}} token); a module that owns the page's body
  // places one from config core cannot read, so it declares it. Both "On this page" filters
  // below union this in, and a module that reports nothing (or none is installed) leaves
  // them exactly as they were.
  const modulePlacedGalleries = await modulePlacedGalleryNames(
    moduleRegistry,
    { ...page, _parentForWrite: listItem.parent_slug ?? null },
    request,
    context.apiUrl,
  );

  return {
    page: { ...page, _parentForWrite: listItem.parent_slug ?? null } as LoadedPage,
    allTags,
    parents,
    onPage,
    allImages,
    itemEditor,
    modulePlacedGalleries,
    siteFeeds,
    siteGalleries,
    ...(await fetchViewerFields(context.apiUrl, request)), // 0441/0454: author fields read-only; 0462: whose drafts
  };
}

// The action's result: `error` is the verbatim backend message (null on success). `media` rides
// ONLY the hero-upload intent, which RETURNS the uploaded MediaRead (not a redirect) so the
// client sets hero_media_id + previews without a loader round-trip.
// BACKLOG-0456: a save also answers with the version it produced (the next save's base), or
// says by `code` that it was refused as stale (SaveAnswer).
type ActionResult = SaveAnswer & { media?: MediaRead };

// The JSON save payload: the master form + routing hints (which endpoint, an optional status flip).
type SavePayload = EditorForm & {
  current_parent: string;
  byline_initial: string; // BACKLOG-0209 — as loaded, so bylinePatch tells an edit from none
  base_updated_at: string; save_seq: number; // 0456: the version this edit is based on; its number, echoed
  published_at?: string | null; // BACKLOG-0454 — publishedAtPatch's fragment, made at submit
  status?: PageRead["status"];
};

// The autosave is a content-only PUT and the master form is the source of truth — there
// is nothing new to load after it. Re-running this loader (it re-fetches the page list,
// the page, tags, and media — 5 requests) on every autosave would re-render the whole
// editor mid-edit and disrupt the live session (focus, the section editor's imperative
// DOM sync, the active tab) — the "clicks bounce me back" symptom. So skip revalidation
// after our own PUT saves, and on a tab change within this page (a GET that keeps the slug):
// the master form is the source of truth, and a reload forced by a PUT in flight (React Router's
// interrupted loads) would 404 on a post renamed meanwhile and throw the author out (4th review
// #2). Slug changes and other mutations (media attach/detach, which 0456 reads) still revalidate.
//
// BACKLOG-0253 — a first publish can replace the `+Post` placeholder slug. The action answers the
// new slug as data and the editor navigates there itself (usePageVersionGuard `renamed`), a plain
// navigation, which reloads; the slug check below stays as the rule for any address change, so
// the editor never sits on a new URL holding the OLD page (old Address block, old title).
export function shouldRevalidate({ formMethod, currentParams, nextParams, currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs): boolean {
  if (skipEditorRevalidation(formMethod, currentParams.slug, nextParams.slug)) return false;
  if (skipTabNavigation(formMethod, currentParams.slug, nextParams.slug, currentUrl.pathname, nextUrl.pathname)) return false;
  return defaultShouldRevalidate;
}

export async function action({ request, context, params }: Route.ActionArgs) {
  const contentType = request.headers.get("content-type") ?? "";

  // JSON → the master-form save (PUT). This is the save-on-navigate + Publish path.
  if (contentType.includes("application/json")) {
    const payload = (await request.json()) as SavePayload;
    // In Blocks mode the html/scss/js buffers are NOT client source — `html` is the
    // system render cache, and the backend 422s a non-empty `html` presented as source
    // (Code↔Blocks exclusivity, AC-7 / OQ-1). So send empty buffers in Blocks mode: an
    // already-Blocks page autosaves cleanly, and the Code→Blocks switch retains the old
    // html as a recoverable artifact server-side (the form keeps it for flip-back too).
    const blocksMode = payload.content_mode === "blocks";
    // FOOTERNAV: decode the placement token back into the two contract fields.
    // parent_slug re-points the page (one-level rule); nav_area moves it between the
    // header/footer/private menus. Both ride every save — the backend only re-checks
    // the pillar cap on a TRANSITION into the pillar set (pages.py §921), so a plain
    // content autosave of an unchanged placement is a safe no-op.
    const placement = decodePlacement(payload.placement);
    const body: PageUpdate = {
      title: payload.title,
      html: blocksMode ? "" : payload.html,
      scss: blocksMode ? "" : payload.scss,
      js: blocksMode ? "" : payload.js,
      parent_slug: placement.parent_slug,
      nav_area: placement.nav_area,
      // BLOCKS-03/ADR-0023: which surface is authoritative + the typed block stack.
      // The backend enforces Code↔Blocks exclusivity at the edge; in Blocks mode it
      // treats `html` as compiled output, not source. The blocks array is the typed
      // tree (never a freeform-html string) — AC-1.
      content_mode: payload.content_mode,
      // Drop not-yet-persistable image/media blocks at the save boundary — a freshly
      // added (empty) image or feed block would 422 the "exactly one source" gate on
      // every autosave. Same posture as the incomplete feeds/galleries drops below.
      blocks: dropIncompleteOuterBlocks(payload.blocks),
      // Layout is the rendering template only — independent of parent_slug above.
      layout: payload.layout,
      // HERO-01 Part B — the hero composition + the picked image ride the master save.
      // "" → null: no chosen image stores an honest null (only image_hero uses it, but
      // it's persisted regardless so a switch away-and-back reuses the same image).
      hero_layout: payload.hero_layout,
      hero_media_id: payload.hero_media_id || null,
      hero_focal_x: payload.hero_focal_x,
      hero_focal_y: payload.hero_focal_y,
      // HERO-02 — the flat hero fields projected into the nested composition. Prunes to
      // null when blank (PQ-21), and — load-bearing — omits an EMPTY code slot entirely:
      // its mere presence demands editor tier, so always sending one would 403 every
      // save an `author` makes on a Text Hero page.
      ...heroTextPatch(payload),
      // ALBUM-04 — the card cover, projected at the save boundary: no image means both
      // focals go out as null too, so a focal can never persist against an absent cover
      // (PQ-21). One function owns that rule; the UI does not restate it.
      ...coverPatch(payload),
      // "" → null: an empty search phrase stores an honest null, not a blank.
      search_phrase: payload.search_phrase.trim() || null,
      // "" → null: an empty meta description stores an honest null, not a blank.
      meta_description: payload.meta_description.trim() || null,
      og_title: payload.og_title.trim() || null,
    subtitle: payload.subtitle.trim() || null,
      // BACKLOG-0209 — only when the editor changed it; changing it is editor-tier, so an
      // untouched field must never ride an author's save.
      ...bylinePatch(payload.byline ?? "", payload.byline_initial ?? ""),
      ...("published_at" in payload ? { published_at: payload.published_at } : {}), // 0454
      tag_slugs: payload.tag_slugs,
      // Drop incomplete feeds at the save boundary — a half-added feed would 422 on
      // every autosave. Kind-aware (FEEDS-03b): an rss feed needs a name AND a url; a
      // static feed needs a name AND records — an empty static feed is unusable, so it is
      // dropped rather than saved (John, 2026-07-11: no saving unusable entries). The
      // upload that seeds records lives in the New Feed panel, so this is not a surprise.
      //
      // MODULE feeds have no `url` and never will: the items come from an in-process
      // provider the module registered, with no outbound fetch at all (FEEDS-03d,
      // ADR-0034 §3). This predicate knew two kinds while `feedRowToBinding` below knew
      // three, so every module binding failed the `url` test and was dropped **on every
      // save** — silently, because a filter cannot 422. The author bound the Providers
      // feed, saved, and the binding was gone; the Feed block referencing it survived
      // (blocks are not pruned here), so the page kept a reference to a binding that no
      // longer existed and rendered honest-empty forever. Found on bih-4's
      // /mental-health, 2026-08-10 (John).
      //
      // The lesson worth keeping: this predicate and the mapper under it enumerate the
      // SAME union and must be extended together. FEEDS-03d extended one of them.
      //
      // The predicate now lives in `lib/feed-completeness` — extracted so it is reachable
      // from vitest. Inline here it was ungated (node-only test tooling, no component
      // runner), which is why it stayed wrong without a single red run.
      feeds: payload.feeds
        .filter(isCompleteFeedRow)
        // feedRowToBinding emits the open PUT shape; the backend re-validates each
        // binding against the FeedBinding discriminated union (422s verbatim on a bad
        // shape), so the cast to the wire type here is honest.
        .map((f) => feedRowToBinding(f)) as PageUpdate["feeds"],
      // Reconcile galleries to the full set — galleryRowsToBindings (BIND-01, shared with
      // the site-level registry) drops an unnamed or itemless binding and normalizes ""
      // to omitted so optional fields store as null (honest, not blank). Backend
      // re-validates each binding (alt≠caption, safe href, caps) and 422s verbatim (C-3).
      galleries: galleryRowsToBindings(payload.galleries) as PageUpdate["galleries"],
      ...pageFormExtrasPatch(payload),
    };
    if (payload.status === "published" || payload.status === "draft") {
      body.status = payload.status;
    }
    // BACKLOG-0456 AC-1 — so the server refuses this edit when the page moved since it loaded.
    if (payload.base_updated_at) body.base_updated_at = payload.base_updated_at;
    const url = payload.current_parent
      ? `${context.apiUrl}/api/pages/${payload.current_parent}/${params.slug}`
      : `${context.apiUrl}/api/pages/${params.slug}`;
    const res = await fetch(url, {
      method: "PUT",
      headers: backendHeaders(request, true),
      // BACKLOG-0215 — the one save boundary for page content: a pasted absolute media URL on a
      // dev host or on this instance's own host goes out relative, whichever field it is in
      // (a Code block's html, a code-mode page's buffers, a Section body). A dev address saved
      // here would ride the export to production as a broken image.
      body: JSON.stringify(
        relativizeMediaUrls(body, [
          new URL(request.url).host,
          process.env.PUBLIC_SITE_DOMAIN ?? "",
        ]),
      ),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    // A save 401 means the session died (expired, or — in dev — the JWT secret rotated on
    // rescaffold). The autosave is a background fetcher, but the honest response is still
    // to leave the editor: a dead session must not keep "saving". sessionExpiredRedirect
    // clears the cookies (so /login doesn't bounce back) and navigates to login; the
    // form's persistKey kept the draft, so re-auth restores it. Replaces the old inline
    // "keep saving" message, which implied editing could continue in a dead session.
    if (res.status === 401) await sessionExpiredRedirect(context.apiUrl, params.slug);
    // 0456 AC-2 — refused as stale, nothing written. Keyed on the code: the editor's line says
    // what it KEPT, which only the editor knows.
    if (res.status === 409 && pageChangedOf(await res.clone().json().catch(() => null)) !== null)
      return data({ error: PAGE_CHANGED_LINE, code: "PAGE_CHANGED", seq: payload.save_seq } satisfies ActionResult, { status: 409 });
    if (!res.ok) {
      // Backend 422 surfaced verbatim (illegal reparent, bad feed, unknown tag — C-3).
      return data({ error: await backendErrorMessage(res, `Save failed (HTTP ${res.status}).`), seq: payload.save_seq }, { status: res.status });
    }
    // BACKLOG-0253 — a post's FIRST publish replaces the `+Post` placeholder slug with the title's.
    // ANSWERED as data, never a redirect: React Router drops a fetcher redirect when a navigation
    // starts during the PUT, and the editor then saved to the dead address. It follows `slug` itself.
    const saved = (await res.json()) as { slug?: string; updated_at?: string };
    const renamed = saved.slug && saved.slug !== params.slug ? { slug: saved.slug } : {}; // only a save that RENAMED says so
    return { error: null, updated_at: saved.updated_at, seq: payload.save_seq, ...renamed } satisfies ActionResult;
  }

  // Otherwise → multipart/urlencoded media intents (upload / attach / detach),
  // each its own immediate write. These belong to the Media tab.
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  if (intent === "upload") {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return data({ error: "Choose an image to upload." }, { status: 400 });
    }
    const forwarded = new FormData();
    forwarded.append("file", file, file.name);
    forwarded.append("page_id", String(form.get("page_id") ?? ""));
    forwarded.append("name", String(form.get("name") ?? ""));
    const res = await fetch(`${context.apiUrl}/api/media`, {
      method: "POST",
      headers: backendHeaders(request),
      body: forwarded,
      signal: AbortSignal.timeout(UPLOAD_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) await sessionExpiredRedirect(context.apiUrl, params.slug);
    if (!res.ok) {
      return data({ error: await backendErrorMessage(res, `Upload failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    return redirect(`/workbench/${params.slug}/media`);
  }

  // HERO-01 Part B — the Page-tab hero upload. SAME multipart POST to /api/media as the
  // library `upload` intent, but on success it RETURNS the new MediaRead instead of
  // redirecting: the Page tab is the client-owned master form, so the client takes the
  // media id → sets hero_media_id + hero_layout="image_hero" + shows the preview, with no
  // loader revalidation (a redirect would lose that client state). No new endpoint.
  if (intent === "upload-hero") {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return data({ error: "Choose an image to upload." }, { status: 400 });
    }
    const forwarded = new FormData();
    forwarded.append("file", file, file.name);
    forwarded.append("page_id", String(form.get("page_id") ?? ""));
    forwarded.append("name", String(form.get("name") ?? ""));
    const res = await fetch(`${context.apiUrl}/api/media`, {
      method: "POST",
      headers: backendHeaders(request),
      body: forwarded,
      signal: AbortSignal.timeout(UPLOAD_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) await sessionExpiredRedirect(context.apiUrl, params.slug);
    if (!res.ok) {
      return data({ error: await backendErrorMessage(res, `Upload failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    return { error: null, media: (await res.json()) as MediaRead } satisfies ActionResult;
  }

  // RENAME-01 — the Page tab's explicit "Rename" action (never autosaved: a rename
  // relocates the live URL and writes a redirect, so it is its own deliberate submit,
  // not folded into the JSON master-form PUT above). `current_parent` is the page's
  // CURRENT parent slug ("" for top-level) — a rename never moves a page between
  // sibling groups, so it picks the same endpoint the master PUT already targets with.
  if (intent === "rename") {
    const newSlug = String(form.get("new_slug") ?? "").trim();
    const currentParentRaw = String(form.get("current_parent") ?? "");
    const currentParent = currentParentRaw || null;
    if (!newSlug) return data({ error: "Enter a new slug." }, { status: 400 });
    const body: PageRenameRequest = { new_slug: newSlug };
    const res = await fetch(`${context.apiUrl}${renameEndpoint(currentParent, params.slug)}`, {
      method: "POST",
      headers: backendHeaders(request, true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) await sessionExpiredRedirect(context.apiUrl, params.slug);
    if (!res.ok) {
      // Surfaces the backend's own message verbatim (C-3): 422 on a bad/reserved/
      // colliding/no-op slug, 409 HOME_PAGE_PROTECTED, 409 REDIRECT_CONFLICT (the
      // AppError message names exactly which redirect chained and why).
      return data(
        { error: await backendErrorMessage(res, `Rename failed (HTTP ${res.status}).`) },
        { status: res.status },
      );
    }
    const result = (await res.json()) as PageRenameResult;
    // The slug IS the route param — a successful rename relocates the editor to the
    // NEW address so the browser's URL and the page's real slug never disagree (the
    // same "don't strand the user on a stale route" rule the create flow follows).
    return redirect(`/workbench/${result.page.slug}`);
  }

  if (intent === "attach" || intent === "detach") {
    const pageId = String(form.get("page_id") ?? "");
    const mediaId = String(form.get("media_id") ?? "");
    const res =
      intent === "attach"
        ? await fetch(`${context.apiUrl}/api/media/by-page/${pageId}`, {
            method: "POST",
            headers: backendHeaders(request, true),
            body: JSON.stringify({ media_id: mediaId }),
            signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
          })
        : await fetch(`${context.apiUrl}/api/media/by-page/${pageId}/${mediaId}`, {
            method: "DELETE",
            headers: backendHeaders(request),
            signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
          });
    if (res.status === 401) await sessionExpiredRedirect(context.apiUrl, params.slug);
    if (!res.ok) {
      return data({ error: await backendErrorMessage(res, `Image update failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    return redirect(`/workbench/${params.slug}/media`);
  }

  return data({ error: "Unknown action." }, { status: 400 });
}

export function meta({ params }: Route.MetaArgs) {
  return [{ title: `Edit: ${params.slug}` }];
}

// The /workbench/:slug route component. React Router REUSES this component instance across a
// change of :slug (a client SPA navigation from one page/item to another re-renders it with
// new loader data but does NOT remount) — so the master `useForm` below, which seeds from the
// loaded page ONCE at mount, would keep the PRIOR page's values until a hard reload. That was
// the +Product create-and-navigate bug: the new product's editor showed Shop's title/meta.
//
// Fix: key the real editor on `page.id`, forcing a remount when the page IDENTITY changes, so
// useForm re-initialises to the new page. A TAB navigation within the SAME page keeps the same
// id → the same key → NO remount, so save-on-navigate + in-memory form state survive intra-page
// tab switches (which must never lose work). The key is the page's identity, nothing else.
export default function EditorLayout(props: Route.ComponentProps) {
  return <EditorLayoutInner key={props.loaderData.page.id} {...props} />;
}

function EditorLayoutInner({ loaderData, params }: Route.ComponentProps) {
  const { page, allTags, parents, onPage, allImages, itemEditor } = loaderData;

  // ECOM-GAL-01 — the loader's answer to "which galleries does a module render here?",
  // overridden by a module tab's LIVE answer while the editor is open. `null` means no
  // module has spoken this session, so the loader's value still stands; an empty ARRAY is
  // a real answer ("the module renders none now") and must outrank the loader's, which is
  // why this is not just a merge of two lists.
  const [reportedGalleries, setReportedGalleries] = useState<string[] | null>(null);
  const modulePlacedGalleries = reportedGalleries ?? loaderData.modulePlacedGalleries;

  // Same shape, same reason (BACKLOG-0136). An empty array is a real answer here too — the
  // author deleted the last feed — so it must outrank the loader's rather than merge with it.
  const [reportedSiteFeeds, setReportedSiteFeeds] = useState<SiteSettingsRead["feeds"] | null>(
    null,
  );
  const [reportedSiteGalleries, setReportedSiteGalleries] = useState<
    SiteSettingsRead["galleries"] | null
  >(null);

  // A tab's reported list wins over the loader's while the editor is open.
  const siteFeeds = reportedSiteFeeds ?? loaderData.siteFeeds;
  const siteGalleries = reportedSiteGalleries ?? loaderData.siteGalleries;

  // Media merge — lifted here from the Content tab so it's the ONE source of truth for
  // every image surface (hero, blocks, galleries, the shared ImagePicker, the Images
  // library). An image uploaded from any of them lands in `extraImages` and appears in
  // every grid immediately, surviving re-opening a form — WITHOUT a loader revalidation
  // (which would reset the client-owned form/DOM mid-edit; shouldRevalidate skips our PUT).
  const [extraImages, setExtraImages] = useState<MediaItem[]>([]);
  // BACKLOG-0198 — deleted this session. Filtered out of the merge below, so the card is
  // gone from every grid the instant the server says 204, and stays gone if a form re-opens.
  const [removedImages, setRemovedImages] = useState<Set<string>>(new Set());
  const removeImage = useCallback(
    (id: string) => setRemovedImages((prev) => new Set(prev).add(id)),
    [],
  );
  // Newest first (John, 2026-09-01): `allImages` arrives newest-first, and a fresh upload belongs
  // AHEAD of it — appended, it landed off-screen at the bottom of a 200-image grid ("just added
  // it, can't find it"). `extraImages` is built newest-first too (see setExtraImages below).
  const mergedImages = useMemo(() => {
    const seen = new Set(allImages.map((m) => m.id));
    return [...extraImages.filter((m) => !seen.has(m.id)), ...allImages].filter(
      (m) => !removedImages.has(m.id),
    );
  }, [allImages, extraImages, removedImages]);
  // BACKLOG-0316 — every upload here carries page.id, so it is on this page for the session too.
  const mergedOnPage = useMemo(() => onPageThisSession(onPage, extraImages, removedImages), [onPage, extraImages, removedImages]);
  const imageUpload = useMemo<ImagePickerUpload>(
    () => ({
      // The picker uploads with a RAW fetch, so it must hit a RESOURCE route that returns
      // plain JSON (/media-upload) — NOT this default-export editor route, which would return
      // the re-rendered HTML document and break res.json() (John, 2026-07-09).
      action: `/media-upload`,
      pageId: page.id,
      // The picker/float always hand back the full server MediaRead here (the upload-hero
      // intent returns it), so this narrow PickerImage carries every MediaItem field at
      // runtime — the cast is honest.
      // Prepend, not append (John, 2026-09-01) — the newest upload this session belongs
      // first, matching mergedImages' own newest-first order above.
      onUploaded: (item) =>
        setExtraImages((prev) => (prev.some((x) => x.id === item.id) ? prev : [item as MediaItem, ...prev])),
    }),
    [page.id],
  );

  // The master form — the whole PUT body. persistKey makes a mid-edit 401 bounce
  // lossless (AC-FORMS01.14): the draft is restored when the admin returns.
  const form = useForm<EditorForm>({
    initial: {
      title: page.title,
      // Seed the placement token from the page's current parent + nav_area, so the
      // select opens on the page's real placement (a footer page shows "Footer").
      placement: encodePlacement(page._parentForWrite ?? null, page.nav_area ?? "header"),
      // PageRead always carries a layout (server default 'child'); fall back
      // defensively so the toggle is never seeded with undefined.
      layout: page.layout ?? "child",
      // HERO-01 Part B — seed the hero composition + chosen image from the page.
      // PageRead always carries a hero_layout (server default 'simple_text'); fall
      // back defensively. hero_media_id is "" (none) when null.
      hero_layout: (page.hero_layout as HeroLayout) ?? "simple_text",
      hero_media_id: page.hero_media_id ?? "",
      hero_focal_x: page.hero_focal_x ?? null,
      hero_focal_y: page.hero_focal_y ?? null,
      ...heroTextFieldsOf(page.hero_text),
      // ALBUM-04 — the page's card cover. Same "" = none shape as hero_media_id.
      thumbnail_media_id: page.thumbnail_media_id ?? "",
      thumbnail_focal_x: page.thumbnail_focal_x ?? null,
      thumbnail_focal_y: page.thumbnail_focal_y ?? null,
      search_phrase: page.search_phrase ?? "",
      meta_description: page.meta_description ?? "",
      og_title: page.og_title ?? "",
      subtitle: page.subtitle ?? "",
      byline: page.byline ?? "",
      published_on: publishedOnOf(page.published_at),
      tag_slugs: (page.tags ?? []).map((t) => t.slug),
      html: page.html,
      scss: page.scss,
      js: page.js,
      // Kind-aware seed (FEEDS-03b): rss bindings carry a url; static bindings carry
      // their reviews envelope (flattened for form binding) + records. Fields not
      // relevant to a kind stay empty and are dropped on save.
      feeds: (page.feeds ?? []).map((f) => seedFeedRow(f)),
      galleries: (page.galleries ?? []).map((g) => seedGalleryRow(g)),
      // BLOCKS-03: the block stack + authoritative-surface flag, seeded from the
      // page. A page with no blocks yet seeds an empty stack; content_mode defaults
      // to 'code' (every migrated page) until the author switches to Blocks.
      content_mode: page.content_mode ?? "code",
      // Coerce any legacy flat `nodes[]` Section to the named-field shape on load so
      // the editor renders it (and the save boundary coerces again — belt + braces).
      blocks: coerceSectionBlocks((page.blocks ?? []) as PageBlock[]),
      ...pageFormExtrasOf(page),
    },
    validators: {
      title: required("A title is required"),
    },
    persistKey: `editor:${params.slug}`,
  });

  const fetcher = useFetcher<ActionResult>();
  const saving = fetcher.state !== "idle";
  const toast = useToast();
  // The last CONFIRMED-saved body — the target an Undo restores. Seeded with the loaded
  // values so the first save's Undo returns the page to how it opened; re-pointed after each
  // successful save.
  const savedSnapshotRef = useRef<EditorForm>(form.values);
  // Set while an Undo's re-save is in flight so its settle raises NO toast — clicking Undo
  // must leave the screen clean, not spawn a fresh "Saved" card (John, 2026-07-20).
  const undoSaveRef = useRef(false);

  // PUT the current body as JSON. `status` flips only via Publish. Submit a fresh object literal
  // (mirrors login.tsx) so it types as a JsonObject. `sentRef` keeps what was SENT (BACKLOG-0285).
  const sentRef = useRef<EditorForm>(form.values);
  const mark = useRef({ seq: 0, handled: 0, sentTo: params.slug }); // the save out: its number, and the address it went to
  // BACKLOG-0456 — the version this tab is based on, one write at a time, and the latch when the
  // page moved underneath (lib/usePageVersionGuard). `put` decides; the guard says when `send` goes.
  const fields = useSavedFields(page);
  const guard = usePageVersionGuard<EditorForm, PageRead["status"]>({ pageId: page.id, slug: params.slug, parent: page._parentForWrite ?? null, loaded: page.updated_at, form, send, clean: cleanFeedsOf, owner: loaderData.viewerEmail });
  function put(values: EditorForm, status?: PageRead["status"]) {
    // 0340 (PQ-21/PQ-5): a PUT pruning a SAVED block deletes it — hold the save, keep it dirty, say why.
    const lastSaved = savedSnapshotRef.current.blocks ?? [];
    const atRisk = values.content_mode !== "code" && savedBlockAtRisk(values.blocks ?? [], lastSaved);
    if (atRisk) return void toast({ dedupeKey: "editor-save", tone: "error", message: atRisk });
    guard.schedule(values, status);
  }
  function send(values: EditorForm, status: PageRead["status"] | undefined, seq: number) {
    sentRef.current = values;
    mark.current = { ...mark.current, seq, sentTo: guard.at() };
    // Mode-coherent payload (the backend's Code↔Blocks exclusivity, pages.py §625+):
    // a page is EITHER the html buffer (Code) OR the blocks stack (Blocks), never both.
    // In Code mode the blocks stack must be empty; in Blocks mode the html buffer must be
    // empty (it's the SYSTEM render cache there, not client source). Sending the wrong
    // surface's payload 422s even when the content is valid — which is exactly what
    // toggling a (now blocks-default) page to Code hit. So zero the non-authoritative
    // surface for the target mode; the backend retains the other side as its artifact.
    const codeMode = values.content_mode === "code";
    fetcher.submit(
      {
        ...values,
        // Coerce any stale flat `nodes[]` Section to the named-field shape at the save
        // boundary, so a legacy DB block or a stale persisted draft can never 422
        // (extra="forbid" on `nodes`). A new-shape block passes through untouched.
        blocks: codeMode ? [] : coerceSectionBlocks(values.blocks ?? []),
        html: codeMode ? values.html : "",
        current_parent: page._parentForWrite ?? "",
        base_updated_at: guard.base(),
        save_seq: seq,
        ...fields.patch(values, status), // 0209/0454: only when changed from the SAVED state (lib/saved-fields)
        ...(status ? { status } : {}),
      },
      { method: "put", encType: "application/json", action: editorPath(guard.at()) }, // the guard's address: a renamed post's, mid-navigation too
    );
  }

  // On each settled save, (a) re-baseline the form + (b) raise the save toast. Every save
  // shows ONE coalesced toast (John, 2026-07-20): "Saved" (green) with an Undo, or the
  // backend error (red). Undo restores the pre-save snapshot and re-saves it — an
  // undo-last-save that also puts back a removed block (the block lived in that snapshot).
  useEffect(() => {
    const m = mark.current;
    const kind = settleKind({ idle: fetcher.state === "idle", sentSeq: m.seq, handledSeq: m.handled, answerSeq: fetcher.data?.seq });
    if (kind === "wait") return;
    mark.current = { ...m, handled: m.seq };
    if (kind === "lost" || !fetcher.data) return guard.lost(m.seq); // unknown (a dropped 401 redirect): the guard asks
    const answer = fetcher.data;
    if (guard.settled(answer, m.seq)) return; // 0456: refused as stale — the one line shows instead
    if (answer.error === null) {
      fields.landed(answer.updated_at);
      const wasUndo = undoSaveRef.current; undoSaveRef.current = false;
      // Baseline = what was SENT, in its saved shape (0285); the snapshot it replaces is the Undo target.
      const previous = landSave(form, sentRef.current, savedSnapshotRef, cleanFeedsOf);
      if (answer.slug) guard.renamed(m.sentTo, answer.slug, answer.updated_at ?? guard.base()); // 0253; ignored unless sent to where the guard is
      guard.flush();
      // An Undo's own re-save is SILENT — the click already dismissed the card, and a fresh
      // toast would just pile back up (John, 2026-07-20).
      if (wasUndo) return;
      toast({
        dedupeKey: "editor-save",
        tone: "success",
        message: "Saved",
        action: {
          label: "Undo",
          onClick: () => {
            undoSaveRef.current = true;
            savedSnapshotRef.current = previous;
            form.reset(previous);
            put(previous);
          },
        },
      });
    } else {
      // A failed save must be LOUD (the old inline status is gone). No Undo — nothing changed.
      toast({ dedupeKey: "editor-save", tone: "error", message: answer.error });
      guard.flush();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per completed save; form, put, onSaved and toast change identity every render, and form.reset inside would re-trigger it
  }, [fetcher.state, fetcher.data, params.slug]);

  // Save-on-navigate: leaving a tab persists valid changes. handleSubmit touches
  // every field (so errors surface) and only PUTs when valid; navigation is NOT
  // blocked — the <Link> proceeds and the in-memory draft is never lost.
  const saveOnLeave = form.handleSubmit((json) => put(json));
  function handleNavigate() {
    if (form.dirty) saveOnLeave();
  }

  // Autosave (content-only). Debounced ~900ms after the last change; valid + dirty
  // content is PUT WITHOUT a status flip — the publish gate runs ONLY on an explicit
  // Publish, never on autosave, so an in-progress / incomplete Section saves freely
  // (the incompleteness note warns it can't be PUBLISHED yet). The live save status
  // is surfaced top-right, replacing the old sticky error toast.
  useEffect(() => {
    if (!form.dirty || !form.isValid) return;
    const t = setTimeout(() => put(form.values), 900);
    return () => clearTimeout(t);
    // Each keystroke restarts the debounce; a save clears dirty unless typed into mid-save (0285).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- put is re-created every render; listing it would restart the 900ms debounce on unrelated renders (a fetcher state change mid-save)
  }, [form.values, form.dirty, form.isValid]);

  // The last save error (verbatim backend message), passed to the Content tab which
  // renders the live save status inline after the mode toggle (John, 2026-06-25).
  // Not the 0456 refusal: its line shows at the top, and a second copy would be a second line.
  const saveError = fetcher.data?.code === "PAGE_CHANGED" ? null : (fetcher.data?.error ?? null);

  // Publish / Unpublish — the only global action. Saves the body AND flips status.
  const publish = (status: PageRead["status"]) => form.handleSubmit((json) => put(json, status));
  // The Page tab's status toggle calls this (publish-when-ready / unpublish-if-required).
  const setStatus = (status: PageRead["status"]) => publish(status)();

  // Four-tab IA: Page · Content · Images · Feeds (order reversed, John 2026-08-17 — see the
  // comment on the tab list below). The route paths are kept stable so deep-links and the
  // save-on-navigate flow are unchanged; only the labels + what each surface holds were
  // re-homed:
  //   • Page    = the page meta (title / parent / tags)        — the index route.
  //   • Content = the html/scss/js buffers (was "Code"), now fronted by a
  //               Code|Blocks mode toggle (Blocks disabled — coming next).
  //   • Images  = the image library (was "Media") PLUS galleries folded in under it.
  //   • Feeds   = RSS feed bindings + the per-feed item composer (FEEDS-02).
  // Two tabs are gone and neither capability was lost (PP-8): "Galleries" (its editor now
  // lives inside Images) and "Video" — an inert placeholder that edited nothing. A tab that
  // only promises is chrome, and the client pays for it on every page (John, 2026-07-27).
  // A module page (ADR-0029) has no authored content buffers — the installed module
  // owns everything below the title. So its editor shows just the Page (settings) tab
  // and the module's own admin surface; the Content/Images/Feeds tabs (which edit
  // html/js/scss/blocks/media/feeds) do not apply and are omitted.
  const moduleEntry = page.module_key ? moduleRegistry[page.module_key] : undefined;
  const coreTabs = itemEditor
    ? // ADR-0047 §4 — a module ITEM (a product/post): the module's declared tab set, with the
      // settings tab relabelled to the item noun (Product/Post) and Feeds dropped. The
      // module's own Commerce tab is still appended below via claimedEditorTabs. Generic —
      // the SET + noun come from the module, not from core.
      itemCoreTabs(itemEditor, params.slug)
    : page.page_mode === "module"
      ? [
          // A module pillar's bar is its own: the console LEADS (John, 2026-07-28), the module's
          // tabs follow, and there is no Page tab (BACKLOG-0283a, John 2026-09-30): its config
          // opens in the header's "Page settings" SidePanel, and the bare /workbench/:slug
          // redirects to the console (the loader). Core never names the console: the label is
          // the module's `adminLabel`.
          {
            id: "module",
            label: moduleEntry?.adminLabel ?? "Module",
            to: `/workbench/${params.slug}/module`,
          },
        ]
      : [
          // Page leads the bar (John, 2026-08-17 — reverses D-12, 2026-07-16). Page
          // (settings: title/parent/tags) is where a row-activate lands too
          // (workbench.pages.tsx's editorHref) — the bar's first tab and the table's
          // destination agree, the same rule the module-pillar shape above already
          // followed. Page stays the bare-route index tab; only its position in the
          // bar moved.
          { id: "page", label: "Page", to: `/workbench/${params.slug}` },
          { id: "content", label: "Content", to: `/workbench/${params.slug}/content` },
          { id: "images", label: "Images", to: `/workbench/${params.slug}/media` },
          { id: "feeds", label: "Feeds", to: `/workbench/${params.slug}/feeds` },
        ];

  // ADR-0046 §3 — a module that OWNS this page contributes its own editor tab. Core
  // appends every installed module's `editorTab` whose `claims(page)` is true (the
  // canonical claim is the pillar predicate: a child of the module's mount pillar), and
  // the generic `x/:tab` route mounts it. Zero module-specific code lives here: core
  // never names a module, a tab id, or an extension table — the same seam serves the
  // next extension-table module without touching this file.
  const claimedTabs = claimedEditorTabs(moduleRegistry, page).map((t) => ({
    id: t.id,
    label: t.label,
    to: `/workbench/${params.slug}/x/${t.id}`,
  }));
  // ECOM-REV-02 (John, 2026-09-18): a page a module calls a review target — the same
  // predicate that puts "Add your review" on it — gets a Reviews tab, LAST: after the
  // module's own tab, so a sellable reads Content · Sellable · Images · Commerce · Reviews.
  // Core's tab (reviews are core, `feed_review_submissions`), gated by the module's word.
  const reviewsTab = isReviewTarget(moduleRegistry, page)
    ? [{ id: "reviews", label: "Reviews", to: `/workbench/${params.slug}/reviews` }]
    : [];
  // A module PILLAR reads Sellables · Coupons · Shipping & Tax · Orders · Page — the
  // module's own tabs between its console and the page's own settings, Page LAST (John,
  // 2026-09-09). An item keeps its declared order with the module's tabs appended.
  const tabs =
    !itemEditor && page.page_mode === "module"
      ? [coreTabs[0], ...claimedTabs, ...coreTabs.slice(1)]
      : [...coreTabs, ...claimedTabs, ...reviewsTab];

  const context: EditorOutletContext = { form, page, allTags, parents, onPage: mergedOnPage, allImages: mergedImages, removeImage, saving, saveError, savedBlocks: savedSnapshotRef.current.blocks ?? [], setStatus, itemEditor, modulePlacedGalleries, reportPlacedGalleries: setReportedGalleries, siteFeeds, siteGalleries, reportSiteFeeds: setReportedSiteFeeds, reportSiteGalleries: setReportedSiteGalleries };

  // BLOG-11 — the owning module's optional item ADVISORY aside (the Blog optimization score).
  // Rendered ONLY for a module item whose module DECLARES an `ItemAside` (Blog does; Ecom does
  // not), so a product editor shows nothing — scoped to blog posts by construction (AC-11.05),
  // with no module name in core (ADR-0046 isolation). The panel receives a LIVE, read-only
  // projection of the master form; it never writes back (advisory only, AC-11.03).
  const owner = itemEditor ? moduleRegistry[itemEditor.moduleKey] : undefined;
  const ItemAside = owner?.ItemAside;
  const itemContent = ItemAside
    ? {
        title: form.values.title,
        metaDescription: form.values.meta_description,
        searchPhrase: form.values.search_phrase,
        slug: page.slug,
        tagSlugs: form.values.tag_slugs,
        hasHeroImage: Boolean(form.values.hero_media_id),
        contentMode: form.values.content_mode,
        blocks: form.values.blocks,
      }
    : null;

  // The aside rides the SETTINGS tab ONLY (John, 2026-07-28) — the tab whose fields its advice
  // is about (title, meta, focus term, tags). It used to be mounted at this LAYOUT level, so it
  // rode every tab of the item and stole 300px from the writing surface on Content, where the
  // author is composing and the block editor wants its measure. Rendering it per-tab instead of
  // collapsing it there is the honest version: the width is not merely handed back, the panel
  // is simply not part of that screen.
  //
  // Compared against the bare index route because that IS the settings tab (CORE_TAB_ROUTE maps
  // `page` to ""), independent of where the module orders it in the bar. Trailing slash trimmed
  // so `/workbench/x/` matches `/workbench/x`.
  const pathname = useLocation().pathname.replace(/\/+$/, "");
  const onSettingsTab = pathname === `/workbench/${params.slug}`;

  // The active tab renders here, reading the master form from context. The shared ImagePicker
  // is hosted ONCE around the Outlet — every image surface opens it via useImagePicker().
  const tabPanel = (
    <div className="tlr-admin-tabpanel">
      <ImagePickerProvider allImages={mergedImages} upload={imageUpload}>
        <Outlet context={context} />
        {page.page_mode === "module" && !itemEditor ? <PageSettingsPanel ctx={context} onLeave={handleNavigate} /> : null}
      </ImagePickerProvider>
    </div>
  );

  return (
    <div className="tlr-admin tlr-admin-tabbed tlr-workbench-page">
      {/* The View ↗ link moved into the Content tab's mode row, inline after the save
          status (John, 2026-06-26); the Page status toggle lives in the Page tab. So the
          old absolute top-right header is gone — the tab bar is the first element. */}

      {/* Tab bar — save-on-navigate via onNavigate. Switching tabs saves. The
          accessible name is distinct from the top-level Editor nav so the two
          <nav> landmarks don't collide for assistive tech. */}
      {/* The tabs, then a module pillar's "Page settings" right AFTER them (John, 2026-10-01:
          "move the page setting link in nav to after the tabs instead of before"; BACKLOG-0299).
          A sibling of the nav, not a sixth link in it: the bar keeps its max five (ADR-0105) and
          the settings link is not one of the page's sections. The row is what lifts into the
          header band at ≥ 1024px (workbench.scss). */}
      <div className="tlr-page-tabs-row">
        <Tab label="Page sections" items={tabs} onNavigate={handleNavigate} />
        {page.page_mode === "module" && !itemEditor ? <PageSettingsLink /> : null}
      </div>
      <PageChangedNotice changed={guard.changed} kept={guard.keptOffer !== null} onRestore={guard.restoreKept} onDiscard={guard.discardKept} />

      {/* When a module contributes an item aside, the writing surface and the aside sit in a
          row (`tlr-workbench-lower`); otherwise the tabpanel stands alone exactly as before, so
          non-item editors are unchanged. The tabpanel keeps its own scroll frame either way. */}
      {ItemAside && itemContent && onSettingsTab ? (
        <div className="tlr-workbench-lower">
          {tabPanel}
          <AdminSurface>
            <ItemAside content={itemContent} itemSlug={params.slug} />
          </AdminSurface>
        </div>
      ) : (
        tabPanel
      )}
    </div>
  );
}
