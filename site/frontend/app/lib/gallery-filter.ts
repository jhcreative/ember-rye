// Which galleries the Galleries view shows under its filter (BACKLOG-0263).
//
// "On this page" keeps the galleries this page renders. A gallery the author has just added is
// placed nowhere yet (its name may still be empty), so a pure placement filter hid the row the
// moment +Gallery created it, and the pane went on saying "No galleries on this page yet."
//
// So a row the view didn't open with is shown whatever the filter says. It stays shown until
// the view is opened again, by which point it's either placed (and shown for that reason) or
// it isn't (and the filter hides it, which is then the truth).
//
// "Opened with" is by NAME: the stored registry's names are unique, non-empty slugs, and a new
// row starts with "". Row objects can't be the key, because every edit replaces its row.

export type GalleryFilter = "all" | "page";

export function galleryShown(
  name: string | undefined,
  filter: GalleryFilter,
  isPlaced: (name?: string) => boolean,
  openedWith: ReadonlySet<string>,
): boolean {
  if (filter === "all") return true;
  if (isPlaced(name)) return true;
  return !openedWith.has(name ?? "");
}
