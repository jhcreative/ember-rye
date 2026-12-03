/**
 * What an autosaving form does when a save returns (BACKLOG-0264, BACKLOG-0285).
 *
 * THE BUG THIS CLOSES. Every autosaving form used to settle with
 * `const saved = { ...form.values }; form.reset(saved)` — the values on screen NOW became the
 * clean baseline. An edit typed while the PUT was in flight is on screen now but was never
 * sent, so it was marked clean, the debounce stopped, the "Saved" toast showed, and the edit
 * was lost unless the author happened to edit something else. 0264 reproduced it red on the
 * real stack for galleries; 0285 found the same line in the feeds form and the page editor,
 * and the sweep found it in Site → Contact (`useSiteSettingsForm`) and Fine print.
 *
 * THE RULE. The baseline is what was SENT (`useForm.markSaved`), and the screen is left
 * alone, so a newer edit stays dirty and the next debounce sends it.
 *
 * THE ONE WRINKLE: a save that CLEANS. The page editor drops a half-filled review at save
 * (`cleanFeedRowRecords`), and that drop must reach the screen too ("what you see is what
 * saved"). So the cleaned value is written back to the screen ONLY for a key the author did
 * not touch mid-save (`Object.is(screen[k], sent[k])`). A key edited mid-save keeps the
 * author's newer value, uncleaned; it is dirty, and its own save will clean it.
 *
 * Pure, and in `lib/`, because this tree's vitest runs in node: logic left inside a hook is
 * reachable only from a browser (the same reason `form-dom-reconcile` lives here).
 */
export interface Settled<T> {
  /** The new clean baseline: what was sent, cleaned. Hand it to `form.markSaved`. */
  baseline: T;
  /** Cleaned values to write back to the screen (`form.setValues`); `{}` when there are none. */
  patch: Partial<T>;
  /** True when the screen holds an edit the save did not carry — it will save next. */
  pending: boolean;
}

export function settleSave<T extends Record<string, unknown>>(
  sent: T,
  screen: T,
  clean: (values: T) => T = (values) => values,
): Settled<T> {
  const baseline = clean(sent);
  const patch: Partial<T> = {};
  let pending = false;
  for (const key of Object.keys(screen) as (keyof T)[]) {
    if (!Object.is(screen[key], sent[key])) {
      pending = true; // typed mid-save: the screen keeps it, and it stays dirty
    } else if (!Object.is(baseline[key], screen[key])) {
      patch[key] = baseline[key]; // untouched, and the save cleaned it: show what saved
    }
  }
  return { baseline, patch, pending };
}
