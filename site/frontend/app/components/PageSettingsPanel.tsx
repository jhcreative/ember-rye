import { useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router";

import { SidePanel } from "./primitives";
import { PageSettingsBody } from "../routes/workbench.$slug.content";
import type { EditorOutletContext } from "../routes/workbench.$slug";

// A module pillar's page settings, in a SidePanel (BACKLOG-0283a). John, 2026-09-30:
// "'Page' moves out of tabs, 'Analytics' in. Page becomes blue text link in header which opens
// our side panel primitive". A pillar's Page tab held only its config (placement, status,
// title, the words), because the module draws the page, and it took a slot the module's own
// tabs need.
//
// The panel's state is the URL (`?panel=page`), like every other Workbench state: it can be
// linked to, and Back closes it. Closing it saves, by whatever route it closes (the ×, Escape,
// the backdrop, or Back), through the editor's own save-on-leave (`onLeave`), the same way
// switching tabs does.

export const PAGE_PANEL = "page";

export function PageSettingsPanel({
  ctx,
  onLeave,
}: {
  ctx: EditorOutletContext;
  onLeave: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const open = params.get("panel") === PAGE_PANEL;
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) onLeaveRef.current();
    wasOpen.current = open;
  }, [open]);

  function close() {
    if (!params.has("panel")) return; // Back already closed it; don't push another entry.
    const next = new URLSearchParams(params);
    next.delete("panel");
    setParams(next);
  }

  return (
    <SidePanel open={open} onClose={close} title="Page settings">
      <PageSettingsBody ctx={ctx} inPanel />
    </SidePanel>
  );
}

/** The header's link to the panel: link-blue utility text beside "‹ All pages". */
export function PageSettingsLink() {
  // Keeps the query already there (e.g. `?preview=1`) and only sets `panel` (review C-4).
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set("panel", PAGE_PANEL);
  return (
    <Link
      to={{ search: `?${next.toString()}` }}
      className="tlr-site-crumb-back tlr-site-crumb-settings"
    >
      Page settings
    </Link>
  );
}
