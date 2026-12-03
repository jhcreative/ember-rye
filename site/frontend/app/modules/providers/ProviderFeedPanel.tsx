// The sidepanel a Providers-bound feed card's "i" opens (MOD-11 AC-06) — mounted, once per
// page, by `provider-feed-panel-enhance.ts`'s `pageEnhance` hook. ONE panel instance serves
// EVERY Providers-typed card on the page (any number of Feed-block galleries, per the
// story's site-wide scope): `open(slug, fallbackName)` swaps which provider it shows rather
// than a panel per card, the same "opening a second closes the first" posture
// `PrimitiveLayer` already uses for ALT-03 mounts — a visitor can only read one profile at a
// time regardless of how many "i" buttons a page carries.
//
// WHY A FETCH AND NOT DATA ALREADY ON THE PAGE. The feed record `openRecordFeedCard` renders
// from does NOT carry the untruncated bio's facets in a form this panel can reuse (AC-03
// drops the facet row from the card entirely) — and MOD-11's Fork 2 resolution is to reuse
// the SAME data-fetching path the directory page's own reveal is built on, not to invent a
// second shape for the same profile. `fetchProvider(slug)` is the existing `GET /{slug}`
// (`router.py::get_provider`) — no new endpoint.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from "react";

import { SidePanel } from "../../components/primitives/SidePanel";
import { fetchProvider, type ProviderRead } from "./providers-api";
import { ProviderDetailBody } from "./ProviderSearch";

// The site logo ahead of the provider's name (John, 2026-08-19). This panel mounts as its
// own React root OUTSIDE the router tree (provider-feed-panel-enhance.ts) — no router loader
// data, so no `contact.icon_mark` to read the way root.tsx's own header does. Reading the
// SAME logo `<img>` that header already rendered (`.tlr-site-logo`, root.tsx) is the
// primitive-reuse call (2026-08-19: "use primitives, improve types") over a second fetch of
// site-settings this component has no other reason to know about. Read once — the site's own
// logo cannot change within a page's lifetime.
function useSiteLogo(): { src: string; alt: string } | null {
  const [logo, setLogo] = useState<{ src: string; alt: string } | null>(null);
  useEffect(() => {
    const img = document.querySelector<HTMLImageElement>(".tlr-site-logo");
    if (img) setLogo({ src: img.src, alt: img.alt });
  }, []);
  return logo;
}

export interface ProviderFeedPanelApi {
  /** Open the panel for this provider. `fallbackName` is the feed card's own `item.title` —
   *  shown as the panel's header the instant it opens, before the fetch resolves, so AC-06's
   *  "fixed header" is never blank while the body loads. `scope` is the feed's own binding
   *  scope (`"service:{slug}"` / `"region:{code}"`), or `null`/absent for an unscoped feed —
   *  carried through unchanged to `ProviderDetailBody` so its booking link can apply the same
   *  scope-matches-featured-service decision the card's own CTA already makes (John,
   *  2026-08-19). */
  open: (slug: string, fallbackName: string, scope?: string | null) => void;
}

type PanelState =
  | { status: "loading"; name: string; scope: string | null }
  | { status: "loaded"; provider: ProviderRead; scope: string | null }
  | { status: "error"; name: string };

export const ProviderFeedPanel = forwardRef<ProviderFeedPanelApi>(function ProviderFeedPanel(
  _props,
  ref,
) {
  const [state, setState] = useState<PanelState | null>(null);
  const logo = useSiteLogo();

  const open = useCallback((slug: string, fallbackName: string, scope?: string | null) => {
    const resolvedScope = scope ?? null;
    setState({ status: "loading", name: fallbackName, scope: resolvedScope });
    fetchProvider(slug)
      .then((provider) =>
        setState((cur) => (cur ? { status: "loaded", provider, scope: resolvedScope } : cur)),
      )
      .catch(() => setState((cur) => (cur ? { status: "error", name: fallbackName } : cur)));
  }, []);

  useImperativeHandle(ref, () => ({ open }), [open]);

  const title =
    state === null ? "" : state.status === "loaded" ? state.provider.name : state.name;

  return (
    <SidePanel
      open={state !== null}
      onClose={() => setState(null)}
      title={title}
      titleIcon={logo ? <img src={logo.src} alt="" width={24} height={24} /> : null}
      // WIDER than the directory page's own ProviderDetailPanel (484px) — deliberate
      // divergence (John, 2026-08-19): this header now also carries the logo, and the panel
      // must stay wide enough that logo + the longest real provider name never wrap off the
      // title's one line. 560px checked live against "Maggie O'Connell, ANRP" (this
      // instance's longest real name) with the logo present — revisit if a future name is
      // meaningfully longer.
      panelWidthPx={560}
    >
      {state?.status === "loading" ? (
        // role="status" (not "alert"): a load in progress is not a failure, the same
        // distinction the ecom checkout's own "Taking payment…" note draws.
        <p role="status">Loading…</p>
      ) : state?.status === "error" ? (
        <p role="alert">Could not load this provider’s profile. Please try again.</p>
      ) : state?.status === "loaded" ? (
        <ProviderDetailBody provider={state.provider} scope={state.scope} />
      ) : null}
    </SidePanel>
  );
});
