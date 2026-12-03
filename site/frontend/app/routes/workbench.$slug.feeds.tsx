import { useOutletContext } from "react-router";

import { SiteFeedsForm } from "../components/SiteFeedsForm";
import type { EditorOutletContext } from "./workbench.$slug";

// Feeds tab (route: /workbench/:slug/feeds).
//
// ADR-0095 (John, 2026-09-10): "There is only one feeds tab — authored as site level always,
// any of them available at page level always." And: "if I'm editing page 23 and add a new feed
// to use in that page, I don't have to leave the page to do it, and once saved and I go to
// work on page 24 it's available to me there as well."
//
// So this tab IS the site registry's editor, not a pointer to it. It renders the same
// `SiteFeedsForm` that `/workbench/content/feeds` renders, and submits to that route's action —
// ONE save path, which is the hard constraint (PQ-4): a second action writing
// `site_settings.feeds` would be two implementations of one rule, and that is the fault family
// BACKLOG-0136 closes.
//
// WHAT THIS REPLACED, and why the replacement is not a regression. BIND-01 (2026-08-17) moved
// the DATA to the site registry and demoted this tab to `BindingReference` — a read-only
// catalogue — with sound reasoning at the time: the old page-scoped editor let an author "save"
// a feed the renderer would never show, which is a fake-success UI this house rejects. That
// reasoning is satisfied rather than overruled, because what this editor writes is the registry
// the renderer actually reads. The honest answer to "you can see it but not change it" was
// never a catalogue; it was an editor pointed at the right table.
//
// No loader of its own: the parent route already fetches the registry, and a second
// /api/site-settings read here would be a second source of truth for one list.
export default function EditorFeedsTab() {
  const { siteFeeds, reportSiteFeeds } = useOutletContext<EditorOutletContext>();

  // `reportSiteFeeds` is why a feed added here reaches THIS page's block pickers without a
  // reload: the parent deliberately suppresses loader revalidation on a PUT (it would reset
  // the client-owned master form mid-edit), so the saved list is handed upward instead. Same
  // mechanism, same reason, as `reportPlacedGalleries`.
  return (
    <SiteFeedsForm
      initialFeeds={siteFeeds}
      action="/workbench/content/feeds"
      onSaved={reportSiteFeeds}
    />
  );
}
