import { useEffect, useRef } from "react";
import { useFetcher, type SubmitTarget } from "react-router";

import type { SiteSettingsRead, SiteSettingsUpdate } from "../lib/api.server";
import { useToast } from "./primitives";
import { useForm } from "./forms/useForm";
import { GalleriesEditor, type GalleriesEditorPagePlacement } from "./GalleriesEditor";
import { galleryRowsToBindings, seedGalleryRow, type GalleryRow } from "../routes/workbench.$slug";
import { gallerySaveAck, storedGalleryRows } from "../lib/gallery-save-ack";

/**
 * The site gallery registry's editor. The gallery twin of `SiteFeedsForm`, for the same reason
 * and under the same rule (ADR-0095, BACKLOG-0136): a gallery is authored once at site level,
 * is available on every page always, and an author must be able to add one **without leaving
 * the page they are using it on**.
 *
 * ONE SAVE PATH. Both render sites — `/workbench/content/galleries` and a page's Images tab —
 * submit to the site route's action via the `action` prop. Two actions writing
 * `site_settings.galleries` would be two implementations of one rule (PQ-4).
 *
 * IT DOES NOT PROVIDE THE IMAGE PICKER. `GalleriesEditor`'s item picker needs an
 * `<ImagePickerProvider>` ancestor, and the two callers already have one for different
 * reasons: the page editor's layout hosts one for all its tabs, and the site route builds its
 * own because it sits on the top-level tab bar with no page to attach uploads to. Moving that
 * construction in here would mean this component had to know which of those two worlds it is
 * in, which is precisely the knowledge it should not have.
 */
export const MAX_SITE_GALLERIES = 20;

export type SiteGalleriesFormValues = { galleries: GalleryRow[] };

interface SiteGalleriesFormProps {
  /** The registry as last loaded. The form owns it from mount; this is the seed, not a feed. */
  initialGalleries: SiteSettingsRead["galleries"];
  /** The route whose action performs the PUT. One action, two render sites. */
  action: string;
  /** See `SiteFeedsForm.onSaved` — the page editor reports upward because it suppresses
   *  loader revalidation on a PUT; the site route's own loader is the source there. */
  onSaved?: (galleries: SiteSettingsRead["galleries"]) => void;
  /** The page editor's "On this page" context for the galleries filter (v0.9.83 item 4) —
   *  passed straight through to `GalleriesEditor`. Absent on the site-level route, where
   *  there is no page to filter against and the toggle does not render. */
  pagePlacement?: GalleriesEditorPagePlacement;
  /** "table" on Content → Galleries (ADR-0105); the page editor keeps the card overview. */
  presentation?: "cards" | "table";
}

export function SiteGalleriesForm({
  initialGalleries,
  action,
  onSaved,
  pagePlacement,
  presentation,
}: SiteGalleriesFormProps) {
  const fetcher = useFetcher<{ error: string | null }>();
  const form = useForm<SiteGalleriesFormValues>({
    initial: { galleries: (initialGalleries ?? []).map((g) => seedGalleryRow(g)) },
    // BACKLOG-0317 AC-3: a gallery held back for missing alt stays dirty, so this draft keeps
    // it through leaving the view or a reload, the same floor the page form's draft gives.
    persistKey: "site-galleries",
  });

  /** Only COMPLETE rows reach the registry (PQ-21) — `galleryRowsToBindings` prunes. */
  function bindingsOf(
    values: SiteGalleriesFormValues,
  ): NonNullable<SiteSettingsUpdate["galleries"]> {
    return galleryRowsToBindings(values.galleries) as NonNullable<
      SiteSettingsUpdate["galleries"]
    >;
  }

  // What the last save SENT (BACKLOG-0264). On success this, not the screen, becomes the clean
  // baseline, so an edit typed while the save was in flight stays dirty and is saved next.
  const sentRef = useRef<SiteGalleriesFormValues>(form.values);
  // Values that are dirty and not yet sent: set when the debounce starts, cleared when it fires.
  // If the form unmounts first (the author switched tab or left), they're sent on the way out.
  const pendingRef = useRef<SiteGalleriesFormValues | null>(null);

  function put(values: SiteGalleriesFormValues) {
    sentRef.current = values;
    pendingRef.current = null;
    const body: SiteSettingsUpdate = { galleries: bindingsOf(values) };
    fetcher.submit(body as unknown as SubmitTarget, {
      method: "put",
      encType: "application/json",
      action,
    });
  }

  useEffect(() => {
    // Clean again (an edit reverted, or a save landed): nothing is pending, so leaving sends
    // nothing. Without this, an edit undone inside the debounce was still sent on unmount.
    if (!form.dirty) {
      pendingRef.current = null;
      return;
    }
    pendingRef.current = form.values;
    const t = setTimeout(() => put(form.values), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- put is re-created every render; listing it would restart the 900ms debounce on unrelated renders (a fetcher state change mid-save)
  }, [form.values, form.dirty]);

  // SAVE ON LEAVE (BACKLOG-0264 AC-1, the page form's FORMS-02 rule). Leaving the view within
  // the 900 ms debounce used to drop the edit: the cleanup above cleared the timer and nothing
  // sent it. On unmount, a pending edit is sent now. React Router keeps an in-flight fetcher
  // submission running after its component unmounts, so the PUT completes.
  const putRef = useRef(put);
  putRef.current = put;
  useEffect(
    () => () => {
      if (pendingRef.current) putRef.current(pendingRef.current);
    },
    [],
  );

  const toast = useToast();
  const savedSnapshotRef = useRef<SiteGalleriesFormValues>(form.values);
  const storedRef = useRef(bindingsOf(form.values));
  const undoSaveRef = useRef(false);

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.error === null) {
      const previous = savedSnapshotRef.current;
      const wasUndo = undoSaveRef.current;
      undoSaveRef.current = false;
      const sent = sentRef.current;
      const sentBindings = bindingsOf(sent);
      const ack = gallerySaveAck(sent.galleries, sentBindings, storedRef.current);
      storedRef.current = sentBindings;
      onSaved?.(sentBindings);
      // BACKLOG-0317: the baseline is what was STORED. Work the save pruned stays dirty, and
      // there is no Undo, since undoing to `previous` would also wipe the held work on screen.
      if (ack.kind === "held") {
        const stored = { galleries: storedGalleryRows(sent.galleries) };
        form.markSaved(stored);
        savedSnapshotRef.current = stored;
        if (!wasUndo) toast({ dedupeKey: "site-galleries-save", tone: "info", message: ack.message });
        return;
      }
      // The baseline is what was SENT, and the screen is left alone (see sentRef).
      form.markSaved(sent);
      savedSnapshotRef.current = sent;
      if (form.values === sent) form.clearPersisted();
      if (wasUndo || ack.kind === "noop") return;
      toast({
        dedupeKey: "site-galleries-save",
        tone: "success",
        message: "Saved",
        action: {
          label: "Undo",
          onClick: () => {
            undoSaveRef.current = true;
            savedSnapshotRef.current = previous;
            form.reset(previous);
            put(previous);
            onSaved?.(bindingsOf(previous));
          },
        },
      });
    } else {
      toast({ dedupeKey: "site-galleries-save", tone: "error", message: fetcher.data.error });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per completed save; form, put, onSaved and toast change identity every render, and form.reset inside would re-trigger it
  }, [fetcher.state, fetcher.data]);

  return (
    <GalleriesEditor
      form={form}
      maxRows={MAX_SITE_GALLERIES}
      pagePlacement={pagePlacement}
      presentation={presentation}
    />
  );
}
