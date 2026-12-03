import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useOutletContext, useParams } from "react-router";

import {
  ConfirmModal,
  DeleteButton,
  Segmented,
  Tab,
  TextInput,
  useImagePicker,
  useToast,
  MediaCard,
} from "../components/primitives";
import {
  deleteMedia,
  fetchMediaInUse,
  type MediaReferrer,
} from "../lib/media-delete";
import { SiteGalleriesForm } from "../components/SiteGalleriesForm";
import { MediaAltField } from "../components/media/MediaAltField";
import { MediaCreditField } from "../components/media/MediaCreditField";
import { MediaAliasField } from "../components/media/MediaAliasField";
import type { MediaCredit } from "../lib/media-credit";
import mediaCardStyles from "../components/primitives/MediaCard.module.scss";
// The media-tab panel furniture (sticky pane headers, +actions, empty states) used below and
// by SiteGalleriesForm (BACKLOG-0136 — it was BindingReference, a read-only catalogue).
import "../components/media-split.scss";
import { mediaIdsInGalleries } from "../lib/placed-gallery-media";
import { useSiteBindings } from "../lib/useSiteBindings";
import { useTextFilter } from "../lib/useTextFilter";
import type { EditorOutletContext } from "./workbench.$slug";
import { imageSectionTabs } from "../lib/workbench-nav";

// Images tab (route: /workbench/:slug/media) — everything image, as two SECONDARY TABS
// (John, 2026-09-20: "use secondary tabs UI for images, galleries instead of the right hand
// seam UI. each tab should have fixed bar at top with 'on this page/all' plus text search box
// on the images tab, galleries scroll underneath"):
//   1. IMAGES  (/media/images)    = the image LIBRARY — PURE VIEW (John, 2026-09-01). Was also
//      a direct image<->page attach/detach surface; that action is gone (confirmed live: it read
//      as pointless while browsing the library from a page's own tab, and since BIND-01 moved
//      gallery membership to the site-wide registry it was the only per-image action left).
//      The "All / On this page" filter stays; it's a real view filter, not an action.
//   2. GALLERIES (/media, FIRST)  = the gallery binding editor. Galleries reuse images from
//      the library, so they belong with it. The bindings are the SITE registry (ADR-0095 /
//      BACKLOG-0136); the same `SiteGalleriesForm` the /workbench/content/galleries route renders,
//      ONE save path. Every galleries capability stays fully reachable (PP-8).
//
// ROUTES, not local state: each view is deep-linkable and the bar is the editor's own Tab
// primitive (route-driven tabs, FORMS-02). Each view is ONE pane: a sticky bar (the secondary
// tabs + that view's filter row) with its list scrolling underneath in the tab panel — the
// editor's scroll frame. No seam, no drag, no second scroll container. (Until 2026-09-20 the
// two sat side by side on a SeamBand, the galleries drawn in from the right.)
//
// Upload uses the SHARED multi-upload picker (John, 2026-07-09): the "+Images" header action
// (and the empty-state "Add your first images") open the ImagePicker in multi mode — select
// N files, partial-accept — the SAME flow galleries use. Each uploaded file merges into the
// library via the provider's onUploaded, so the grid updates in place (no local drawer).
//
// NOTE for whoever eventually revisits the removed action: the direct page_media
// attach/detach mechanism (independent of gallery membership) now has NO UI entry point
// anywhere in the app. Flagged to Cesar/Angela, not resolved here — either it's genuinely
// superseded by site-wide galleries and should be formally deprecated, or it needs a
// different home. Left in the backend untouched; just unreachable from this surface now.

export type MediaView = "images" | "galleries";

export default function EditorMediaTab() {
  return <MediaTab view="galleries" />;
}

export function MediaTab({ view }: { view: MediaView }) {
  const {
    form,
    onPage,
    allImages,
    modulePlacedGalleries,
    siteGalleries,
    reportSiteGalleries,
    itemEditor,
    removeImage,
  } = useOutletContext<EditorOutletContext>();
  const { slug } = useParams();
  const toast = useToast();
  // BACKLOG-0198 — what names each upload, ONE request (the same walk the delete consults):
  // a card nothing names offers Delete; a card something names says so instead. `null`
  // until the answer arrives — no Delete is offered on a guess.
  const [inUse, setInUse] = useState<Record<string, MediaReferrer[]> | null>(
    null,
  );
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    filename: string;
  } | null>(null);
  useEffect(() => {
    let live = true;
    void fetchMediaInUse().then((next) => live && setInUse(next));
    return () => {
      live = false;
    };
  }, []);
  async function confirmDelete() {
    const target = pendingDelete;
    setPendingDelete(null);
    if (!target) return;
    const result = await deleteMedia(target.id);
    if (result.ok) {
      removeImage(target.id);
      toast({ message: `Deleted ${target.filename}.`, tone: "success" });
    } else if (result.referrers) {
      // The walk moved under us (a page saved since the list loaded): show what it named
      // and mark the card so Delete is not offered again on stale knowledge.
      setInUse((prev) => ({
        ...(prev ?? {}),
        [target.id]: result.referrers ?? [],
      }));
      toast({ message: result.message, tone: "error" });
    } else {
      toast({ message: result.message, tone: "error" });
    }
  }
  // Galleries leads (John, 2026-09-20): on a page, the galleries ARE the working set — an
  // image reaches the page through one — and the library is what you go to for more.
  // The row lives in lib/workbench-nav.ts with every other Workbench row, where the max-five
  // test counts it (ADR-0105).
  const secondaryTabs = imageSectionTabs(slug ?? "");
  // Upload goes through the shared MULTI-upload picker — the same flow galleries use; each
  // uploaded file merges into the library via the provider's onUploaded (John, 2026-07-09).
  const pickImage = useImagePicker();
  const uploadImages = () =>
    void pickImage({
      multiple: true,
      metadata: "none",
      title: "Upload images",
    });
  const onPageIds = new Set(onPage.map((m) => m.id));
  // "On this page" for IMAGES is the union of two different facts (ECOM-GAL-01): the media
  // LINK ROWS above (an explicit attach made right here), and the images used by a gallery
  // a MODULE renders on this page — a product's fold gallery, whose photographs are as
  // genuinely on the page as anything attached by hand.
  //
  // Deliberately a filter-time union and NOT an implicit attach: writing link rows on
  // gallery membership would be an invisible write, and would orphan rows the moment an
  // image left the gallery. So `onPageIds` — which drives the attach/detach ACTION below —
  // stays exactly what it was, and only what the filter SHOWS widens.
  //
  // BIND-01 (2026-08-17): the galleries to search within are now the SITE registry, not
  // `form.values.galleries` — that page field is inert leftover storage post-migration
  // (nothing writes it anymore), so reading it here would silently stop surfacing a
  // module-placed gallery's photos the moment a live instance's pre-migration data aged
  // out. `modulePlacedGalleries` (the NAMES to filter to) is untouched — that's still
  // genuinely page-specific, reported live by the module's own editor tab.
  const siteBindings = useSiteBindings();
  const shownOnPageIds = new Set([
    ...onPageIds,
    ...mediaIdsInGalleries(siteBindings?.galleries, modulePlacedGalleries),
  ]);

  // Library filter — All vs just the images on THIS page. Local view state (both sets are
  // already in context), driven by the header's Segmented toggle.
  //
  // A module ITEM (a product, a post) opens on "On this page" (John, 2026-09-20): an author
  // on one product wants that product's photographs, not the whole library. A pillar or a
  // plain page still opens on All — there the library IS the working set.
  const [imageFilter, setImageFilter] = useState<"all" | "page">(
    itemEditor ? "page" : "all",
  );
  const imageFilterOptions = [
    { value: "all" as const, label: "All" },
    { value: "page" as const, label: "On this page" },
  ];

  // The image LIBRARY surface — the left pane. A sticky header (display-face "Images" title, an
  // All | On-this-page toggle, then the "+Image" add action) pins to the top; ONE unified
  // grid of image cards scrolls underneath (John, 2026-07-09). No by-list split, no snippet.
  const shownImages =
    imageFilter === "page"
      ? allImages.filter((m) => shownOnPageIds.has(m.id))
      : allImages;
  // Filter-as-you-type (John/Nathan, 2026-09-01) — narrows further, after the All/On-this-page
  // toggle above. ALWAYS in the bar since 2026-09-20 (John: the fixed bar carries the search
  // box); ImagePicker keeps its own show-above-a-threshold rule.
  // BACKLOG-0251 — alt edits saved on this screen, so the search finds an image by the
  // description just written, not only by the loader's copy.
  const [altEdits, setAltEdits] = useState<Record<string, string | null>>({});
  // BACKLOG-0342 (cold review S1) — the same for each picture's caption and credit, so a card that
  // remounts (filtered out and back) shows what was saved, not the loader's older copy.
  const [creditEdits, setCreditEdits] = useState<Record<string, MediaCredit>>({});
  // BACKLOG-0511 — and each picture's stable name, for the same reason.
  const [aliasEdits, setAliasEdits] = useState<Record<string, string | null>>({});
  const altOf = (m: { id: string; alt?: string | null }) =>
    m.id in altEdits ? altEdits[m.id] : (m.alt ?? null);
  const {
    query: imageQuery,
    setQuery: setImageQuery,
    filtered: searchedImages,
  } = useTextFilter(shownImages, (m) => `${m.filename} ${altOf(m) ?? ""}`);
  const imagesLibrary = (
    <>
      <header className="tlr-media-panel-header">
        <h3 className="tlr-media-panel-title">Images</h3>
        <Segmented
          label="Show"
          hideLabel
          options={imageFilterOptions}
          value={imageFilter}
          onChange={setImageFilter}
        />
        <TextInput
          id="tlr-images-search"
          type="search"
          label="Search images"
          hideLabel
          placeholder="Search by filename or alt text…"
          value={imageQuery}
          onChange={setImageQuery}
        />
        <button
          type="button"
          className="tlr-media-panel-add"
          onClick={uploadImages}
          // BACKLOG-0158 — two controls read "+Images" on one screen (this one and each
          // gallery's); the accessible name says which library this one feeds.
          aria-label="Add images to library"
        >
          +Images
        </button>
      </header>
      <div className="tlr-media-panel-body">
        {allImages.length === 0 ? (
          <div className="tlr-media-empty">
            <p>No images uploaded yet.</p>
            <button
              type="button"
              className="tlr-media-panel-add"
              onClick={uploadImages}
            >
              Add your first images
            </button>
          </div>
        ) : shownImages.length === 0 ? (
          <div className="tlr-media-empty">
            <p>No images on this page yet.</p>
            <button
              type="button"
              className="tlr-media-panel-add"
              onClick={() => setImageFilter("all")}
            >
              Show all images
            </button>
          </div>
        ) : searchedImages.length === 0 ? (
          <div className="tlr-media-empty">
            <p>No images match “{imageQuery}”.</p>
            <button
              type="button"
              className="tlr-media-panel-add"
              onClick={() => setImageQuery("")}
            >
              Clear search
            </button>
          </div>
        ) : (
          // Pure view (John, 2026-09-01) — MediaCard rendered with no onClick, matching the
          // page-comment above: nothing here is a pick target anymore, just a thumbnail +
          // title, honest about doing nothing when clicked (no hover highlight suggesting
          // otherwise, no leftover button/popover from the removed attach/detach action).
          // The one action that returned (BACKLOG-0198) sits UNDER the card, not on it.
          <>
            <ul className="tlr-admin-image-grid">
              {searchedImages.map((m) => {
                const refs = inUse?.[m.id];
                return (
                  <li key={m.id} className={mediaCardStyles.gridItem}>
                    <MediaCard image={m} />
                    <MediaAltField
                      mediaId={m.id}
                      filename={m.filename}
                      alt={altOf(m)}
                      onSaved={(alt) => setAltEdits((prev) => ({ ...prev, [m.id]: alt }))}
                    />
                    <MediaCreditField
                      mediaId={m.id}
                      filename={m.filename}
                      initial={
                        creditEdits[m.id] ?? {
                          caption: m.caption ?? null,
                          credit: m.credit ?? null,
                          credit_url: m.credit_url ?? null,
                        }
                      }
                      onSaved={(saved) => setCreditEdits((prev) => ({ ...prev, [m.id]: saved }))}
                    />
                    <MediaAliasField
                      mediaId={m.id}
                      filename={m.filename}
                      initial={m.id in aliasEdits ? aliasEdits[m.id] : (m.alias ?? null)}
                      onSaved={(saved) => setAliasEdits((prev) => ({ ...prev, [m.id]: saved }))}
                    />
                    {/* BACKLOG-0198 — Delete only where nothing names the upload; otherwise the
                      places that do, each a way there. The server refuses either way; this
                      just does not offer a button that would be refused. */}
                    <div className="tlr-media-card-foot">
                      {inUse === null ? null : refs && refs.length > 0 ? (
                        // The places, each a way there (PQ-26) — a tooltip is invisible on touch.
                        <details className="tlr-media-card-uses">
                          <summary className="tlr-admin-hint">
                            In use: {refs.length}{" "}
                            {refs.length === 1 ? "place" : "places"}
                          </summary>
                          <ul>
                            {refs.map((r, i) => (
                              <li key={i}>
                                {r.href ? (
                                  <Link to={r.href}>{r.label}</Link>
                                ) : (
                                  r.label
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : (
                        <DeleteButton
                          label={`Delete ${m.filename}`}
                          onClick={() =>
                            setPendingDelete({ id: m.id, filename: m.filename })
                          }
                        />
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <ConfirmModal
              open={pendingDelete !== null}
              title={
                pendingDelete
                  ? `Delete “${pendingDelete.filename}”?`
                  : "Delete image?"
              }
              message="The file and every size of it are removed from this site. An export taken before now still carries it."
              confirmLabel="Delete"
              destructive
              onCancel={() => setPendingDelete(null)}
              onConfirm={() => void confirmDelete()}
            />
          </>
        )}
      </div>
    </>
  );

  // The galleries view — the SAME `SiteGalleriesForm` the /workbench/content/galleries route
  // renders, submitting to that route's action (ADR-0095 / BACKLOG-0136: add a gallery without
  // leaving the page you are using it on; ONE save path). `reportSiteGalleries` is what makes a
  // gallery added here reach THIS page's own block pickers without a reload. `pagePlacement`
  // gives its bar the same All / On this page toggle the Images bar has. It sits inside the
  // page editor's <ImagePickerProvider>, which is why the form does not build one.
  const galleriesPane = (
    <SiteGalleriesForm
      initialGalleries={siteGalleries}
      action="/workbench/content/galleries"
      onSaved={reportSiteGalleries}
      pagePlacement={{
        contentMode: form.values.content_mode,
        html: form.values.html,
        blocks: form.values.blocks,
        modulePlacedGalleries,
        // Same rule as the Images filter above: a module item opens on "On this page".
        defaultFilter: itemEditor ? "page" : "all",
      }}
    />
  );

  // ONE pane per view. The secondary bar is sticky at the top of the tab panel; each view's
  // own `.tlr-media-panel-header` (its filter row) sticks directly beneath it, and the list
  // scrolls under both — the tab panel is the editor's scroll frame, so nothing here needs a
  // second one.
  // The filter row sticks directly UNDER the secondary bar, so it needs the bar's height as
  // its `top`. Measured, not guessed: the Tab primitive's height is rem-derived and would drift
  // from any px constant the moment the type scale moved. One ResizeObserver, one CSS var.
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const bar = barRef.current;
    if (!root || !bar) return;
    const apply = () =>
      root.style.setProperty("--tlr-media-tabs-bar-h", `${bar.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={rootRef} className="tlr-media-tabs" data-view={view}>
      <div ref={barRef} className="tlr-media-tabs-bar">
        <Tab items={secondaryTabs} label="Image sections" />
      </div>
      {view === "images" ? imagesLibrary : galleriesPane}
    </div>
  );
}
