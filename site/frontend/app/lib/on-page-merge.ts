// BACKLOG-0316 — "On this page" freshened by this session, the way `extraImages` freshens the
// library: every editor upload carries this page's id, so the server has already linked it here.
// The loader is not revalidated mid-edit (it would reset the client-owned form).

export function onPageThisSession<M extends { id: string }>(
  loaderOnPage: M[],
  uploadedHere: M[],
  removed: ReadonlySet<string>,
): M[] {
  if (uploadedHere.length === 0 && removed.size === 0) return loaderOnPage;
  const listed = new Set(loaderOnPage.map((m) => m.id));
  return [...uploadedHere.filter((m) => !listed.has(m.id)), ...loaderOnPage].filter(
    (m) => !removed.has(m.id),
  );
}
