import { useMemo, useState } from "react";

// Lifts the ONE piece of `Table.tsx`'s `searchable` prop that a card grid can actually
// reuse — its filter logic (case-insensitive substring match against a computed search
// string, `useState<string>` + `useMemo`) — without the rest of Table's `<table>`/`ColumnDef`
// machinery, which a thumbnail grid has no use for (John/Nathan, 2026-09-01, workbench
// media/gallery/feed findability pass).
//
// `getSearchableText` is a function, not a key list, so a caller can combine fields (e.g. a
// gallery item's alt + caption) into one match target without this hook knowing the shape.
export function useTextFilter<T>(items: T[], getSearchableText: (item: T) => string) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => getSearchableText(item).toLowerCase().includes(q));
  }, [items, query, getSearchableText]);

  return { query, setQuery, filtered };
}
