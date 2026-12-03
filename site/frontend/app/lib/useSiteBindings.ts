import { useEffect, useState } from "react";

import type { components } from "./api/types.gen";
import { workbenchFetch } from "./session-expired";

// No single named `FeedBinding` schema exists — it's the same discriminated union
// SiteSettingsRead itself carries (schemas/feeds.py's FeedBinding never got its own
// top-level OpenAPI name, only its three member kinds did).
type FeedBinding =
  | components["schemas"]["RssFeedBinding"]
  | components["schemas"]["StaticFeedBinding"]
  | components["schemas"]["ModuleFeedBinding"];
type GalleryBinding = components["schemas"]["GalleryBinding"];

/** The site-level feed/gallery registry (BIND-01), fetched client-side. `null` while
 *  loading; an honest-empty `{feeds: [], galleries: []}` on any failure — the same posture
 *  FeedsEditor's own module-sources fetch already takes, never a thrown error the caller
 *  has to guard against. Shared by BindingReference (the page tabs' read-only catalog) and
 *  the Images tab's "on this page" media widening, so the two can't read the registry two
 *  different ways. */
export function useSiteBindings(): { feeds: FeedBinding[]; galleries: GalleryBinding[] } | null {
  const [bindings, setBindings] = useState<{ feeds: FeedBinding[]; galleries: GalleryBinding[] } | null>(
    null,
  );

  useEffect(() => {
    let alive = true;
    void workbenchFetch("/api/site-settings", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { feeds?: FeedBinding[]; galleries?: GalleryBinding[] } | null) => {
        if (alive) setBindings({ feeds: body?.feeds ?? [], galleries: body?.galleries ?? [] });
      })
      .catch(() => {
        if (alive) setBindings({ feeds: [], galleries: [] });
      });
    return () => {
      alive = false;
    };
  }, []);

  return bindings;
}
