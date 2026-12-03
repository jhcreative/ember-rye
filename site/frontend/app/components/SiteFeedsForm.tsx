import { useEffect, useRef } from "react";
import { useFetcher, type SubmitTarget } from "react-router";

import type { SiteSettingsRead, SiteSettingsUpdate } from "../lib/api.server";
import { useToast } from "./primitives";
import { useForm } from "./forms/useForm";
import { FeedsEditor } from "./FeedsEditor";
import { isCompleteFeedRow } from "../lib/feed-completeness";
import { feedRowToBinding, seedFeedRow, type FeedRow } from "../routes/workbench.$slug";

/**
 * The site feed registry's editor — the whole of it: form state, debounced autosave, the
 * save toast and its Undo.
 *
 * WHY IT IS A COMPONENT AND NOT A ROUTE (ADR-0095, BACKLOG-0136). A feed is authored ONCE, at
 * site level, and is available to place on every page always. John's rule adds that an author
 * must be able to add one **without leaving the page they are using it on** — so this editor
 * has to render in two places: `/workbench/content/feeds`, and a page's own Feeds tab.
 *
 * ONE SAVE PATH, and that is the hard constraint rather than an implementation detail. Both
 * callers submit to `/workbench/content/feeds`'s action — the `action` prop below is not a
 * convenience, it is what stops there being two implementations of one rule (PQ-4). A second
 * action writing `site_settings.feeds` is exactly the fault family this ticket closes.
 *
 * It deliberately does NOT own the loader. The site route has one; the page tab reads the
 * registry from its parent's loader, which already fetches it. Adding a second fetch of
 * `/api/site-settings` would be a second source of truth for the same list.
 */
export const MAX_SITE_FEEDS = 24;

export type SiteFeedsFormValues = { feeds: FeedRow[] };

export function toSiteFeedsForm(feeds: SiteSettingsRead["feeds"]): SiteFeedsFormValues {
  return { feeds: (feeds ?? []).map((f) => seedFeedRow(f)) };
}

interface SiteFeedsFormProps {
  /** The registry as last loaded. The form owns it from mount; this is the seed, not a feed. */
  initialFeeds: SiteSettingsRead["feeds"];
  /** The route whose action performs the PUT. One action, two render sites. */
  action: string;
  /**
   * Called with the saved list after a successful PUT.
   *
   * The page editor passes `reportSiteFeeds` here: that route suppresses loader revalidation
   * on a PUT (it would reset the client-owned master form mid-edit), so without this a feed
   * created on page 23 would not reach page 23's own pickers until a reload. Same mechanism
   * and same reason as `reportPlacedGalleries`. The site route passes nothing — its own
   * loader is the source there.
   */
  onSaved?: (feeds: SiteSettingsRead["feeds"]) => void;
}

export function SiteFeedsForm({ initialFeeds, action, onSaved }: SiteFeedsFormProps) {
  const fetcher = useFetcher<{ error: string | null }>();
  const form = useForm<SiteFeedsFormValues>({ initial: toSiteFeedsForm(initialFeeds) });

  /** Only COMPLETE rows are sent (PQ-21) — a half-typed feed never reaches the registry. */
  function bindingsOf(values: SiteFeedsFormValues): NonNullable<SiteSettingsUpdate["feeds"]> {
    // NonNullable: `SiteSettingsUpdate.feeds` admits null to mean "unchanged", which this
    // editor never sends — every save is the complete current list. Narrowing it here is what
    // lets the saved list be handed to `onSaved` without a second cast at each call site.
    return values.feeds
      .filter(isCompleteFeedRow)
      .map((f) => feedRowToBinding(f)) as NonNullable<SiteSettingsUpdate["feeds"]>;
  }

  // What the last save SENT (BACKLOG-0285, the fix 0264 made in the galleries form). On success
  // this, not the screen, becomes the clean baseline, so an edit typed while the save was in
  // flight stays dirty and is saved next.
  const sentRef = useRef<SiteFeedsFormValues>(form.values);
  // Values that are dirty and not yet sent: set when the debounce starts, cleared when it fires.
  // If the form unmounts first (the author switched tab or left), they're sent on the way out.
  const pendingRef = useRef<SiteFeedsFormValues | null>(null);

  function put(values: SiteFeedsFormValues) {
    sentRef.current = values;
    pendingRef.current = null;
    // Full-replace PUT — only `feeds` is sent, so `feeds: null` (unchanged) semantics never
    // apply here; every save is the complete current list.
    const body: SiteSettingsUpdate = { feeds: bindingsOf(values) };
    fetcher.submit(body as unknown as SubmitTarget, {
      method: "put",
      encType: "application/json",
      action,
    });
  }

  useEffect(() => {
    // Clean again (an edit reverted, or a save landed): nothing is pending, so leaving sends
    // nothing.
    if (!form.dirty) {
      pendingRef.current = null;
      return;
    }
    pendingRef.current = form.values;
    const t = setTimeout(() => put(form.values), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- put is re-created every render; listing it would restart the 900ms debounce on unrelated renders (a fetcher state change mid-save)
  }, [form.values, form.dirty]);

  // SAVE ON LEAVE (BACKLOG-0285 AC-3, as 0264 AC-1 for galleries). Leaving the view within the
  // 900 ms debounce used to drop the edit: the cleanup above cleared the timer and nothing sent
  // it. On unmount, a pending edit is sent now. React Router keeps an in-flight fetcher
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
  const savedSnapshotRef = useRef<SiteFeedsFormValues>(form.values);
  const undoSaveRef = useRef(false);

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.error === null) {
      const previous = savedSnapshotRef.current;
      const wasUndo = undoSaveRef.current;
      undoSaveRef.current = false;
      // The baseline is what was SENT, and the screen is left alone (see sentRef).
      const saved = sentRef.current;
      form.markSaved(saved);
      savedSnapshotRef.current = saved;
      // Report what the registry now holds — the list that was sent, not a mid-save edit.
      onSaved?.(bindingsOf(saved));
      if (wasUndo) return;
      toast({
        dedupeKey: "site-feeds-save",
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
      toast({ dedupeKey: "site-feeds-save", tone: "error", message: fetcher.data.error });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per completed save; form, put, onSaved and toast change identity every render, and form.reset inside would re-trigger it
  }, [fetcher.state, fetcher.data]);

  return (
    <div className="tlr-admin">
      <FeedsEditor form={form} maxRows={MAX_SITE_FEEDS} />
    </div>
  );
}
