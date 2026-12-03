// SellableFold — the FOLD editor, mounted by core in the Sellable tab's fold band
// (`ModuleEntry.ItemFold`, v0.9.83 item 2 — John, 2026-09-20: "product pages should have a
// product hero text dedicated block that goes next to the gallery … keep cover + pitch in the
// sellable tab"; then, on the first build: "add hero gallery selection and preview below those
// two … show all images in order as thumbs, not preview clickable gallery").
//
// Two things a buyer sees in the fold, authored where the cover already is:
//   · the PITCH beside the cover — the Section prose tool in its content-only variant, so the
//     words beside the picture are the same prose as any Section, whole, no budget (this
//     replaces ECOM-PDP-01's lead split, where the fold copy was the first 520 characters of
//     the lead Section and the rest of that Section rendered again below);
//   · the PRODUCT IMAGE GALLERY under both — which of the site's galleries the fold shows, its
//     images previewed in order as plain thumbnails. NOT a dropdown (John, 2026-09-20: "anti
//     pattern … blue link button '+Product Image Gallery' which opens our images tab from
//     right"): the same SidePanel-of-GallerySummary-rows the Image block's "Choose a gallery"
//     uses, opened from a util link. Moved here from the Commerce tab, whose select had been
//     reading the page's dead `galleries` field since BIND-01 and so offered nothing to choose
//     on any product imported or created since (the reason John could not find how to set one).
//
// Persistence follows the Commerce tab's discipline (FORMS-02): a 900ms debounce once the
// value differs from the last save, a flush on unmount (leaving the tab IS saving), a LOUD
// failure. One endpoint, `PUT /sellables/{id}/fold`, so this band and the Commerce tab can
// never restate each other's fields.

import { useCallback, useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router";

import { Button } from "../../components/primitives/Button";
import { Cluster } from "../../components/primitives/Cluster";
import { GallerySummary } from "../../components/primitives/GallerySummary";
import { Label } from "../../components/primitives/Label";
import { SidePanel } from "../../components/primitives/SidePanel";
import { useToast } from "../../components/primitives/Toast";
import { SectionEditor } from "../../components/section/SectionEditor";
import { responsiveSrc } from "../../lib/media-url";
import { headline, paragraph, type SectionBlock } from "../../lib/section/section-model";
import type { EditorOutletContext } from "../../routes/workbench.$slug";
import { DRAFT_KEYS, fetchSellableForEditor, putFold, type FoldWrite, type PitchNode } from "./ecom-api";
import { keepDraft, sessionIsExpired, takeDraft } from "../../lib/session-expired";

type LoadState =
  | { phase: "loading" }
  | { phase: "ready"; fold: FoldWrite; isSellable: boolean }
  | { phase: "error" };

/** The editor's block around a pitch: an empty, never-rendered headline; no image. */
function blockFor(pitch: PitchNode[]): SectionBlock {
  return {
    type: "section",
    headline: headline([]),
    content: pitch,
    image: null,
    keep_narrow: false,
  } as SectionBlock;
}

export function SellableFold() {
  const { page } = useOutletContext<EditorOutletContext>();
  const [state, setState] = useState<LoadState>({ phase: "loading" });

  useEffect(() => {
    let live = true;
    setState({ phase: "loading" });
    void fetchSellableForEditor(page.id).then(({ status, read }) => {
      if (!live) return;
      if (status === 200 && read) {
        // An empty pitch opens with ONE empty paragraph so there is a line to type into;
        // the editor dissolves it on blur if nothing is written, and `[]` is what saves.
        const pitch = read.pitch && read.pitch.length > 0 ? read.pitch : [paragraph([])];
        setState({
          phase: "ready",
          fold: { pitch, gallery_name: read.gallery_name },
          isSellable: true,
        });
        return;
      }
      if (status === 404) {
        // No sellable_ext row yet — Commerce has not been filled in. The fold has nowhere
        // to live until it has (the row is its home), so say that rather than offering
        // controls whose save would 404.
        setState({ phase: "ready", fold: { pitch: [], gallery_name: null }, isSellable: false });
        return;
      }
      setState({ phase: "error" });
    });
    return () => {
      live = false;
    };
  }, [page.id]);

  if (state.phase === "loading") {
    return <p className="tlr-admin-hint tlr-item-fold-beside">Loading the fold…</p>;
  }
  if (state.phase === "error") {
    return (
      <p className="tlr-admin-hint tlr-item-fold-beside" role="alert">
        The fold could not be loaded. Reload the page to try again.
      </p>
    );
  }
  if (!state.isSellable) {
    return (
      <div className="tlr-admin-field-stack tlr-item-fold-beside">
        <Label>Pitch</Label>
        <p className="tlr-admin-hint">
          Set the price and type on the Commerce tab first — the pitch and the product gallery
          live with them.
        </p>
      </div>
    );
  }
  return <FoldEditor key={page.id} pageId={page.id} initial={state.fold} />;
}

function FoldEditor({ pageId, initial }: { pageId: string; initial: FoldWrite }) {
  const { siteGalleries: registry, reportPlacedGalleries } =
    useOutletContext<EditorOutletContext>();
  const siteGalleries = registry ?? [];
  const toast = useToast();
  const [fold, setFold] = useState<FoldWrite>(initial);
  const [galleryError, setGalleryError] = useState<string | undefined>(undefined);
  // What the server holds (or held at load). Dirty = the live value is not this reference.
  const saved = useRef<FoldWrite>(initial);
  // The exact value last SENT — one attempt per distinct value, so a rejected save does not
  // re-PUT the same body every 900ms (the Commerce tab's `lastAttempt`).
  const lastAttempt = useRef<FoldWrite | null>(null);
  const latest = useRef<FoldWrite>(initial);
  latest.current = fold;

  // The words typed before a session died come back here (BACKLOG-0193): a draft kept by
  // the save below is taken once on mount, and because `saved` still holds the server's
  // value the autosave sees it as dirty and lands it as soon as the author is back.
  useEffect(() => {
    const draft = takeDraft<FoldWrite>(DRAFT_KEYS.fold(pageId));
    if (draft) setFold(draft);
  }, [pageId]);

  const save = useCallback(
    async (value: FoldWrite) => {
      lastAttempt.current = value;
      const result = await putFold(pageId, value);
      if (result.ok) {
        saved.current = value;
        setGalleryError(undefined);
        toast({ dedupeKey: "fold-save", tone: "success", message: "Saved" });
        return;
      }
      if (sessionIsExpired()) {
        // The seam is sending the page to /login; keep the words, show nothing.
        keepDraft(DRAFT_KEYS.fold(pageId), value);
        return;
      }
      // A refused gallery lands ON THE FIELD (PQ-12); everything else is the form-level word.
      setGalleryError(result.fieldErrors.gallery_name);
      toast({ dedupeKey: "fold-save", tone: "error", message: result.message });
    },
    [pageId, toast],
  );

  // Autosave, debounced, once the value has changed from what was saved (FORMS-02).
  useEffect(() => {
    if (fold === saved.current || fold === lastAttempt.current) return;
    const timer = setTimeout(() => void save(fold), 900);
    return () => clearTimeout(timer);
  }, [fold, save]);

  // Save-on-leave: unmount cancels the debounce above, so the pending change is flushed here.
  useEffect(
    () => () => {
      const value = latest.current;
      if (value !== saved.current && value !== lastAttempt.current) void save(value);
    },
    [save],
  );

  // Tell core which gallery this page renders, LIVE, so the Images tab's "On this page"
  // filters count it (core cannot read module config — ADR-0046). The live value, not the
  // last saved one: a filter that lagged the choice by one autosave would be its own small lie.
  const chosen = fold.gallery_name ?? "";
  useEffect(() => {
    reportPlacedGalleries(chosen ? [chosen] : []);
  }, [chosen, reportPlacedGalleries]);

  // The choices are the SITE registry (BIND-01) — what the renderer and the backend's
  // validator both resolve against — read live from the editor context, so a gallery added on
  // the Images tab is choosable here without a reload.
  const [choosing, setChoosing] = useState(false);
  const usable = siteGalleries.filter((g) => g.name.trim() !== "");
  const chosenGallery = usable.find((g) => g.name === chosen);
  const chosenItems = chosenGallery?.items ?? [];
  const choose = (name: string | null) => {
    setFold((f) => ({ ...f, gallery_name: name }));
    setChoosing(false);
  };

  return (
    <>
      <div className="tlr-admin-field-stack tlr-item-fold-beside">
        <Label>Pitch</Label>
        <SectionEditor
          variant="prose"
          block={blockFor(fold.pitch)}
          onChange={(next) => setFold((f) => ({ ...f, pitch: next.content ?? [] }))}
          band="desktop"
        />
      </div>
      <div className="tlr-admin-field-stack tlr-item-fold-below">
        <Label>Product image gallery</Label>
        {chosenGallery ? (
          <>
            {chosenItems.length > 0 ? (
              // A strip to READ, in the author's order — not a gallery to click. Plain thumbs,
              // no handler, no hover affordance (John, 2026-09-20). alt from the binding: the
              // same words a reader with a screen reader hears on the public page.
              <ul className="tlr-item-fold-thumbs" aria-label="Product gallery images, in order">
                {chosenItems.map((it, i) => (
                  <li key={`${it.media_id}-${i}`}>
                    <img src={responsiveSrc(it.media_id, 400)} alt={it.alt} loading="lazy" decoding="async" />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tlr-admin-hint">
                No images in this gallery yet — the cover image shows instead.
              </p>
            )}
            {/* The same two verbs as the cover control above it: Change, and remove. */}
            <Cluster gap="wide">
              <Button variant="text" className="tlr-view-link" onClick={() => setChoosing(true)}>
                Change
              </Button>
              <Button variant="text" className="tlr-view-link" onClick={() => choose(null)}>
                Remove
              </Button>
            </Cluster>
          </>
        ) : (
          <>
            {/* The "+" util link — the editor's add voice (the Images tab's +Gallery, the
                block stack's +Panel). `tlr-view-link` is the canon util-link skin (PQ-22) the
                cover's own Change wears; a bare text Button takes the theme's brand ink and
                the body face instead (John, 2026-09-20: "match those around it"). */}
            <Button variant="text" className="tlr-view-link" onClick={() => setChoosing(true)}>
              +Product Image Gallery
            </Button>
            <p className="tlr-admin-hint">
              {chosen
                ? "The gallery this product pointed at is no longer in the site's registry; the cover image shows instead."
                : "The cover image shows instead."}
            </p>
            {galleryError ? (
              <p className="tlr-admin-hint" role="alert">
                {galleryError}
              </p>
            ) : null}
          </>
        )}
      </div>

      {/* The chooser — the SAME GallerySummary rows as the Image block's "Choose a gallery"
          and the +Panel picker; click sets this product's gallery and closes. */}
      <SidePanel
        open={choosing}
        onClose={() => setChoosing(false)}
        title="Galleries"
        titleTransform="none"
      >
        {usable.length > 0 ? (
          <ul className="tlr-add-list">
            {usable.map((g) => {
              const ids = (g.items ?? []).map((it) => it.media_id).filter((id) => id.trim() !== "");
              return (
                <li key={g.name}>
                  <button
                    type="button"
                    className="tlr-add-choice tlr-add-choice--summary"
                    aria-current={g.name === chosen ? "true" : undefined}
                    onClick={() => choose(g.name)}
                  >
                    <GallerySummary
                      coverMediaId={ids[0] ?? null}
                      title={g.title?.trim() || g.name}
                      count={(g.items ?? []).length}
                      layout={g.layout}
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="tlr-admin-hint">
            No galleries yet — create one on the Images tab, then choose it here.
          </p>
        )}
      </SidePanel>
    </>
  );
}
