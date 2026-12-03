import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { SidePanel } from "./SidePanel";
import { ImageUpload } from "./ImageUpload";
import { TextInput } from "./TextInput";
import { Textarea } from "./Textarea";
import { Button } from "./Button";
import { Label } from "./Label";
import { MediaCard } from "./MediaCard";
import mediaCardStyles from "./MediaCard.module.scss";
import {
  altCaptionConflict,
  MAX_IMAGE_ALT_LEN,
  MAX_IMAGE_TITLE_LEN,
  MAX_IMAGE_CAPTION_LEN,
} from "../../lib/section/image-block";
import { useTextFilter } from "../../lib/useTextFilter";
import styles from "./ImagePicker.module.scss";
import { workbenchFetch } from "../../lib/session-expired";

// ImagePicker — the ONE image-selection surface for the whole editor. A right-docked
// SidePanel drawer (reusing the SidePanel primitive's slide/scrim/focus-trap) with two
// tabs: UPLOAD (single, or multiple with partial-accept) and CHOOSE EXISTING (a visual
// thumbnail grid — the honest replacement for the old by-filename `Select`: the hand
// expects to SEE the image, not read its name). Every image surface — hero, inline
// float, image block, gallery items, the Images library, a module logo — opens THIS,
// so the selection gesture, the upload path, and the a11y are built and tested once.
//
// Consumed through the promise-based `useImagePicker()` hook so call sites read
// linearly (`const r = await pick({ metadata: "full" })`) and no callback is stored in
// context (the requester's pending target lives in the awaiting closure). One shared
// instance is hosted by the editor layout via <ImagePickerProvider>.

// A library image, structurally (kept independent of the route's MediaItem so the
// primitive doesn't depend on a route module — MediaItem is a superset, assignable).
export interface PickerImage {
  id: string;
  url: string;
  filename: string;
}

// The upload seam the host threads down: where a multipart upload posts (the editor
// route action, which forwards the session cookie server-side — never browser→FastAPI
// direct, C-7/CSRF) + the page to attach to (may be "" for no attach, e.g. a module
// logo) + a merge callback so a fresh upload appears in the grid immediately (the
// single source of truth is the host's merged library, no loader revalidation).
export interface ImagePickerUpload {
  action: string;
  pageId: string;
  onUploaded: (item: PickerImage) => void;
}

// What the picker resolves with. `url`/`filename` ride along so a caller can preview
// instantly, before any revalidation. Metadata fields are present only for the modes
// that collect them (see MetadataMode).
export interface ImagePickResult {
  media_id: string;
  url: string;
  filename: string;
  alt?: string;
  title?: string;
  caption?: string;
}

// How much metadata the picker collects with the image:
//   "none" — just the image (hero, gallery item, logo). Alt/caption for a gallery item
//            are per-item overlay text edited in the gallery row, not here.
//   "alt"  — image + required alt (the inline float figure; the insertFigure gate).
//   "full" — image + alt + optional title + optional caption (the single-image block).
export type MetadataMode = "none" | "alt" | "full";

export interface PickOptions {
  metadata?: MetadataMode;
  multiple?: boolean;
  initial?: Partial<ImagePickResult>;
  title?: string;
}

// A per-file outcome for the multi (or single) upload loop — honest partial-accept:
// good files land, bad files are skipped WITH a reason (never a faked success, PQ-5).
type UploadOutcome =
  | { file: string; ok: true; media: PickerImage }
  | { file: string; ok: false; reason: string };

const ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
const ACCEPT_TYPES = new Set(ACCEPT.split(","));

// ── The promise-based context ────────────────────────────────────────────────
// Overloaded so callers get the right result shape: `multiple:true` → an array,
// otherwise a single result (both `| null` on cancel/close).
interface PickFn {
  (opts: PickOptions & { multiple: true }): Promise<ImagePickResult[] | null>;
  (opts?: PickOptions & { multiple?: false }): Promise<ImagePickResult | null>;
}

const ImagePickerContext = createContext<PickFn | null>(null);

export function useImagePicker(): PickFn {
  const pick = useContext(ImagePickerContext);
  if (!pick) throw new Error("useImagePicker must be used within an <ImagePickerProvider>.");
  return pick;
}

type Resolver = (r: ImagePickResult | ImagePickResult[] | null) => void;

interface ProviderProps {
  /** The host's merged library (the single source of truth — freshened on upload). */
  allImages: PickerImage[];
  /** The upload seam (post target + page + merge). */
  upload: ImagePickerUpload;
  children: ReactNode;
}

export function ImagePickerProvider({ allImages, upload, children }: ProviderProps) {
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<PickOptions | null>(null);
  const resolverRef = useRef<Resolver | null>(null);

  const pick = useCallback(((opts?: PickOptions) => {
    return new Promise<ImagePickResult | ImagePickResult[] | null>((resolve) => {
      resolverRef.current = resolve;
      setRequest(opts ?? {});
      setOpen(true);
    });
  }) as PickFn, []);

  // Every dismissal converges here: a choice resolves with the result, Escape/backdrop/
  // close resolves with null. The resolver fires exactly once (then cleared).
  const settle = useCallback((result: ImagePickResult | ImagePickResult[] | null) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setOpen(false);
    resolve?.(result);
  }, []);

  return (
    <ImagePickerContext.Provider value={pick}>
      {children}
      <ImagePickerPanel
        open={open}
        request={request}
        allImages={allImages}
        upload={upload}
        onChoose={settle}
        onClose={() => settle(null)}
      />
    </ImagePickerContext.Provider>
  );
}

// ── The panel ─────────────────────────────────────────────────────────────────
interface PanelProps {
  open: boolean;
  request: PickOptions | null;
  allImages: PickerImage[];
  upload: ImagePickerUpload;
  onChoose: (result: ImagePickResult | ImagePickResult[]) => void;
  onClose: () => void;
}

type PanelTab = "choose" | "upload";

function ImagePickerPanel({ open, request, allImages, upload, onChoose, onClose }: PanelProps) {
  const metadata: MetadataMode = request?.metadata ?? "none";
  const multiple = request?.multiple ?? false;

  const [tab, setTab] = useState<PanelTab>("choose");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [alt, setAlt] = useState("");
  const [title, setTitle] = useState("");
  const [caption, setCaption] = useState("");
  // The single-upload staging file (from ImageUpload's onSelect) + name.
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [outcomes, setOutcomes] = useState<UploadOutcome[]>([]);

  // Seed from the request each time the panel opens. A prior choice (`initial`) starts on
  // the Choose tab with the image selected + its metadata filled; an empty library opens
  // straight on Upload (there's nothing to choose yet).
  useEffect(() => {
    if (!open) return;
    const init = request?.initial;
    setSelectedIds(init?.media_id ? [init.media_id] : []);
    setAlt(init?.alt ?? "");
    setTitle(init?.title ?? "");
    setCaption(init?.caption ?? "");
    setPendingFile(null);
    setUploadName("");
    setUploading(false);
    setOutcomes([]);
    setTab(init?.media_id ? "choose" : allImages.length === 0 ? "upload" : "choose");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seeds once per open() (request identity changes per call); re-seeding on allImages would wipe the selection the moment an upload lands
  }, [open, request]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      if (multiple) return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      // Single: re-clicking the selected image DESELECTS it — in the collapsed metadata view
      // that reopens the full grid to choose another (John, 2026-07-10).
      return prev.includes(id) ? [] : [id];
    });
  }

  // Upload one-or-many, honest partial-accept. The type pre-check is cheap and client-
  // side; SIZE stays the backend's authority (a 413 comes back as a per-file reason), so
  // there's no hard-coded cap here to drift out of sync with the backend setting.
  async function runUpload(files: File[]) {
    if (files.length === 0) return;
    setUploading(true);
    const results: UploadOutcome[] = [];
    for (const file of files) {
      if (!ACCEPT_TYPES.has(file.type)) {
        results.push({ file: file.name, ok: false, reason: "Not a supported image (PNG, JPG, WebP, GIF)" });
        continue;
      }
      const fd = new FormData();
      // The upload-hero intent returns the new MediaRead as JSON (no redirect), so the
      // client owns the result — the coherent editor upload path (not browser→FastAPI).
      fd.append("intent", "upload-hero");
      fd.append("page_id", upload.pageId);
      fd.append("name", file.name.replace(/\.[^.]+$/, ""));
      fd.append("file", file, file.name);
      try {
        const res = await workbenchFetch(upload.action, { method: "POST", body: fd });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          const reason =
            body?.error ??
            (res.status === 413 ? "File too large" : res.status === 415 ? "Unsupported type" : `Upload failed (${res.status})`);
          results.push({ file: file.name, ok: false, reason });
          continue;
        }
        const media = ((await res.json()) as { media: PickerImage }).media;
        upload.onUploaded(media);
        results.push({ file: file.name, ok: true, media });
      } catch {
        results.push({ file: file.name, ok: false, reason: "Network error — not uploaded" });
      }
    }
    setUploading(false);
    setOutcomes(results);
    const okIds = results.filter((r): r is Extract<UploadOutcome, { ok: true }> => r.ok).map((r) => r.media.id);
    if (multiple) {
      setSelectedIds((prev) => [...new Set([...prev, ...okIds])]);
    } else if (okIds.length > 0) {
      setSelectedIds([okIds[0]]);
      setTab("choose"); // land on the chosen image so metadata + confirm are in view
    }
    setPendingFile(null);
    setUploadName("");
  }

  // ── Metadata validation (mirrors ImageBlockEditor / insertFigure, FORMS-02) ─────
  const altTrim = alt.trim();
  const titleTrim = title.trim();
  const captionTrim = caption.trim();
  let altError: string | undefined;
  if (metadata !== "none") {
    if (selectedIds.length === 1 && altTrim.length === 0) {
      altError =
        metadata === "full"
          ? "Required — describe image for screen readers & search."
          : "Alt text is required — describe the image for screen readers and search.";
    } else if (altTrim.length > MAX_IMAGE_ALT_LEN) {
      altError = `Alt text is too long (${altTrim.length}/${MAX_IMAGE_ALT_LEN} characters).`;
    } else if (metadata === "full" && altCaptionConflict(altTrim, captionTrim)) {
      altError =
        "Alt and caption should differ — the caption shows on the page; alt describes the image for screen readers.";
    }
  }
  const titleError =
    metadata === "full" && titleTrim.length > MAX_IMAGE_TITLE_LEN
      ? `Title is too long (${titleTrim.length}/${MAX_IMAGE_TITLE_LEN} characters).`
      : undefined;
  const captionError =
    metadata === "full" && captionTrim.length > MAX_IMAGE_CAPTION_LEN
      ? `Caption is too long (${captionTrim.length}/${MAX_IMAGE_CAPTION_LEN} characters).`
      : undefined;

  const hasSelection = selectedIds.length > 0;
  const metadataValid =
    metadata === "none" || (altTrim.length > 0 && !altError && !titleError && !captionError);
  const canConfirm = multiple ? hasSelection && !uploading : hasSelection && metadataValid && !uploading;

  // The single-image CONTENT BLOCK (metadata "full") gets a dedicated collapsed layout once an
  // image is chosen: the whole image (≤120px tall) beside its Alt field, with Display title +
  // Caption below (John, 2026-07-10). Scoped to "full" ONLY. "alt" mode (the inline float) keeps
  // the simpler grid-collapse (chosen image on top, alt below); "none" never collapses. Re-click
  // the image in either to reopen the grid.
  const collapseFull = !multiple && metadata === "full" && hasSelection;
  const collapseToChosen = !multiple && metadata === "alt" && hasSelection;
  const gridImages = collapseToChosen ? allImages.filter((m) => selectedIds.includes(m.id)) : allImages;
  const chosenImg = collapseFull ? allImages.find((m) => m.id === selectedIds[0]) : undefined;
  // Filter-as-you-type over the grid (John/Nathan, 2026-09-01) — only worth the extra field
  // once there's enough library to actually need filtering (PQ-2: no search box over a
  // 3-item list). Same threshold as GalleriesEditor/CustomFeedEditor below.
  const SEARCH_THRESHOLD = 12;
  const { query: imageQuery, setQuery: setImageQuery, filtered: shownGridImages } = useTextFilter(
    gridImages,
    (m) => m.filename,
  );

  function resultFor(id: string): ImagePickResult | null {
    const img = allImages.find((m) => m.id === id);
    if (!img) return null;
    const base: ImagePickResult = { media_id: img.id, url: img.url, filename: img.filename };
    if (metadata === "none") return base;
    base.alt = altTrim;
    if (metadata === "full") {
      base.title = titleTrim || undefined;
      base.caption = captionTrim || undefined;
    }
    return base;
  }

  function confirm() {
    if (multiple) {
      const results = selectedIds.map((id) => resultFor(id)).filter((r): r is ImagePickResult => r !== null);
      if (results.length > 0) onChoose(results);
      return;
    }
    const r = selectedIds[0] ? resultFor(selectedIds[0]) : null;
    if (r) onChoose(r);
  }

  const okCount = outcomes.filter((o) => o.ok).length;
  const skipCount = outcomes.length - okCount;

  return (
    <SidePanel
      open={open}
      onClose={onClose}
      title={request?.title ?? "Choose image"}
      wide
      toolbar={
        // THE PINNED BAR: search, then the two committing actions, inline (John,
        // 2026-09-11 — "move the select/cancel buttons into the header, inline after the
        // search input box so they are always visible in all states").
        //
        // The complaint it answers is specific and was reproducible: a freshly uploaded
        // image lands FIRST in the grid, correctly — and the button that accepts it sat
        // at the BOTTOM of the whole library, so choosing the image you just uploaded
        // meant scrolling past every other one to reach Select. Both controls now live
        // outside the scroll box, so neither the field nor the buttons can scroll away.
        //
        // The buttons are ALWAYS RENDERED, disabled state included. A confirm button that
        // appears only once a selection exists teaches nothing about what the panel wants
        // from you; a visible disabled one does, and its enabling is the feedback that the
        // click registered.
        <>
          {tab === "choose" && !collapseFull && gridImages.length > SEARCH_THRESHOLD ? (
            <div className={styles.toolbarSearch}>
              <TextInput
                id="tlr-picker-search"
                type="search"
                label="Search images"
                hideLabel
                placeholder="Search by filename…"
                value={imageQuery}
                onChange={setImageQuery}
              />
            </div>
          ) : null}
          <div className={styles.toolbarActions}>
            <Button className={styles.confirmBtn} onClick={confirm} disabled={!canConfirm}>
              {multiple
                ? `Add ${selectedIds.length || ""} image${selectedIds.length === 1 ? "" : "s"}`.replace("  ", " ")
                : "Use image"}
            </Button>
            <Button variant="text" type="button" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </>
      }
      headerExtra={
        // A state-driven tablist (same-DOM view switch, so the honest construct is
        // role="tablist" — NOT the router Tab), skinned to match the main editor tab bar
        // and docked on the header baseline (SidePanel.headerTabbed). "Select" reuses the
        // library; "Upload" adds new (John, 2026-07-08).
        <div className={styles.tabs} role="tablist" aria-label="Image source">
          {([
            { value: "choose", label: "Select" },
            { value: "upload", label: "Upload" },
          ] as const).map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              className={tab === t.value ? `${styles.tab} ${styles.tabActive}` : styles.tab}
              onClick={() => setTab(t.value)}
            >
              {t.label}
            </button>
          ))}
        </div>
      }
    >
      <div className={styles.picker}>
        {tab === "choose" ? (
          allImages.length === 0 ? (
            <p className="tlr-admin-hint">
              Your library is empty. Switch to <strong>Upload</strong> to add your first image.
            </p>
          ) : collapseFull && chosenImg ? (
            // The single-image content block's collapsed layout: the chosen image (whole, ≤120px
            // tall — click to reopen the grid) beside its Alt field, Display title + Caption
            // below. Fields go to 450px (John, 2026-07-10).
            <div className={styles.single}>
              <div className={styles.singleTop}>
                <button
                  type="button"
                  className={styles.singleCover}
                  onClick={() => toggleSelect(chosenImg.id)}
                  title="Selected — click to choose a different image"
                >
                  <img className={styles.singleCoverImg} src={chosenImg.url} alt="" />
                  <span className={styles.singleCoverName}>{chosenImg.filename}</span>
                </button>
                <div className={styles.singleAlt}>
                  <TextInput
                    id="tlr-picker-alt"
                    label="Alternate text"
                    value={alt}
                    onChange={setAlt}
                    error={altError}
                    placeholder="Describe the image for screen readers and search"
                  />
                </div>
              </div>
              <TextInput
                id="tlr-picker-title"
                label="Display title (optional - shows above image)"
                value={title}
                onChange={setTitle}
                error={titleError}
              />
              <Textarea
                id="tlr-picker-caption"
                label="Caption (optional — shows below image)"
                value={caption}
                onChange={setCaption}
                error={captionError}
                rows={2}
              />
            </div>
          ) : (
            // The search field is NOT here any more — it rides in the pinned toolbar
            // (John, 2026-09-11), so it stays put while the thumbnails scroll under it.
            <>
              <ul
                className={styles.grid}
                role="listbox"
                aria-label="Choose an image from the library"
                aria-multiselectable={multiple || undefined}
              >
                {shownGridImages.map((m) => {
                  const selected = selectedIds.includes(m.id);
                  return (
                    // role="none" is load-bearing, not decoration (BACKLOG-0018, 2026-08-06).
                    //
                    // `role="listbox"` on the <ul> REPLACES its implicit `list` role, which
                    // left these <li> with no list parent (axe `listitem`, serious) — and,
                    // worse, put a generic element between the listbox and its options, so
                    // the listbox had no `option` children and each option had no `listbox`
                    // parent (`aria-required-children` + `aria-required-parent`, both
                    // CRITICAL). To a screen reader this was a listbox that announced no
                    // options: three violations from one wrapper, on the surface every image
                    // in the product is chosen from.
                    //
                    // `role="none"` removes the `listitem` semantics and makes the <li>
                    // transparent, so listbox and option become adjacent in the accessibility
                    // tree while the DOM keeps the <li> the grid CSS needs. `Select.tsx` never
                    // had this bug — it puts role="option" on the <li> itself. Found the day
                    // the deleted axe net came back; it had been shipping unnoticed.
                    //
                    // MediaCard (2026-09-01) supplies the button/role="option"/thumb/name —
                    // the unified card shared with the page Images tab's static view.
                    <li key={m.id} role="none" className={mediaCardStyles.gridItem}>
                      <MediaCard
                        image={m}
                        selected={selected}
                        onClick={() => toggleSelect(m.id)}
                        title={collapseToChosen ? "Selected — click to choose a different image" : undefined}
                      />
                    </li>
                  );
                })}
              </ul>
            </>
          )
        ) : (
          <div className={styles.upload}>
            {multiple ? (
              <>
                <Label htmlFor="tlr-picker-multi">Upload images</Label>
                <input
                  id="tlr-picker-multi"
                  type="file"
                  multiple
                  accept={ACCEPT}
                  className={styles.multiInput}
                  disabled={uploading}
                  onChange={(e) => {
                    const files = Array.from(e.currentTarget.files ?? []);
                    e.currentTarget.value = ""; // allow re-selecting the same files
                    void runUpload(files);
                  }}
                />
                {uploading ? <p className="tlr-admin-hint">Uploading…</p> : null}
              </>
            ) : (
              <>
                <TextInput
                  id="tlr-picker-name"
                  label="Image name (for search / AEO)"
                  value={uploadName}
                  onChange={setUploadName}
                  placeholder="e.g. studio-hero"
                />
                <ImageUpload
                  id="tlr-picker-file"
                  label="Image file"
                  accept={ACCEPT}
                  onSelect={(f) => {
                    setPendingFile(f);
                    if (f && !uploadName) setUploadName(f.name.replace(/\.[^.]+$/, ""));
                  }}
                />
                <Button
                  className={styles.actionBtn}
                  onClick={() => pendingFile && runUpload([pendingFile])}
                  disabled={!pendingFile || uploading}
                >
                  {uploading ? "Uploading…" : "Upload"}
                </Button>
              </>
            )}

            {outcomes.length > 0 ? (
              <div className={styles.outcomes}>
                <ul className={styles.outcomeList}>
                  {outcomes.map((o, i) => (
                    <li key={i} className={o.ok ? styles.outcomeOk : styles.outcomeSkip}>
                      <span className={styles.outcomeMark} aria-hidden="true">{o.ok ? "✓" : "✗"}</span>
                      <span className={styles.outcomeFile}>{o.file}</span>
                      {!o.ok ? <span className={styles.outcomeReason}>{o.reason}</span> : null}
                    </li>
                  ))}
                </ul>
                <p className={styles.outcomeSummary}>
                  {okCount} added{skipCount > 0 ? `, ${skipCount} skipped` : ""}.
                </p>
              </div>
            ) : null}
          </div>
        )}

        {/* "alt" mode (the inline float) keeps its simple stacked field below the chosen image.
            "full" mode's fields live in the collapsed layout above; "none" collects nothing. */}
        {!multiple && metadata === "alt" && hasSelection ? (
          <div className={styles.meta}>
            <TextInput
              id="tlr-picker-alt"
              label="Alt text (required)"
              value={alt}
              onChange={setAlt}
              error={altError}
              placeholder="Describe the image for screen readers and search"
            />
          </div>
        ) : null}
      </div>
    </SidePanel>
  );
}
