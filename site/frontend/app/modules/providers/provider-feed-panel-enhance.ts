// The client half of MOD-11 AC-06 — mounts `ProviderFeedPanel` and wires the delegated click
// that opens it, for every Providers-typed feed card on the page. Lazily imported by the
// module's `pageEnhance` hook (index.ts) only when the page's markup actually carries the
// trigger (BP-3) — a page with no Providers-bound feed gallery costs nothing.
//
// THE MARKUP CONTRACT WITH CORE. `openRecordFeedCard()` (`render-page.server.ts`, core, NOT
// this module) emits the trigger button for a Providers-typed item:
//
//   <button type="button" class="tlr-feed-info tlr-feed-info--provider"
//           data-tlr-provider-panel data-provider-slug="{slug}" data-provider-name="{name}"
//           data-provider-scope="{scope}">
//
// Core owns that markup and this file owns what happens when it's clicked — neither side
// reaches into the other's code, only this documented attribute contract, which is why both
// this comment and core's exist (whichever you're reading names the other).
//
// `data-provider-scope` (John, 2026-08-19) — present only when the feed this card came from
// is scoped (core's own `opts.scope`, e.g. `"service:autism-adhd-assessment"`); absent for an
// unscoped feed. Threaded through to `ProviderFeedPanel.open()` so the sidepanel's "Book with
// X" link can apply the SAME "scope matches this provider's featured service" decision
// `feeds.py`'s "THE LINK DECISION" already makes for the card's own CTA — before this, the
// sidepanel had no way to know it was opened from a scoped context at all, and its booking
// link always fell back to the plain profile link even when the card beside it correctly used
// the featured one.
//
// WHY REACT ISLAND, NOT MORE PLAIN DOM (cf. the cart drawer's cart-enhance.ts). SidePanel is
// a real component with real behaviour this story must not re-derive: focus trap, Escape-to-
// close, scroll lock, top-layer stacking — all `<dialog showModal>` gives it for free, and
// hand-building even a faithful copy in raw DOM is exactly the "second, plain-JS sidepanel"
// MOD-11's Fork 2 resolution explicitly ruled out. `PrimitiveLayer`
// (`app/lib/primitive-mount-enhance.ts`) is core's own precedent for exactly this move — a
// small persistent React root, mounted once, imperatively opened by a delegated click
// listener that survives every `dangerouslySetInnerHTML` re-sync. This is the same shape,
// as a MODULE's `pageEnhance` seam instead of a core one, because the panel's content
// (`ProviderDetailBody`, the fetch-by-slug) is Providers-module knowledge core does not have.
//
// WHY A DELEGATED LISTENER, AND WHY THE ROOT IS A SINGLETON. The trigger buttons live inside
// the page body core re-syncs via `dangerouslySetInnerHTML` — a listener bound directly to
// one is left holding a detached node the moment React swaps the container's children (the
// D-15 defect the cart drawer's own comment documents at length). Binding ONCE on `document`
// survives every swap; `ensureMounted`/`bound` below are what make re-application (core's
// `useModuleEnhancers` calls this again on every container mutation) an idempotent no-op
// rather than a second root or a second listener.
import { createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";

import { ProviderFeedPanel, type ProviderFeedPanelApi } from "./ProviderFeedPanel";

// NOT exported for index.ts's gate to import — that would pull this file's React dependency
// graph into the SYNCHRONOUS half of `pageEnhance`, defeating the lazy-import gate's whole
// point (BP-3, and the same reason ecom's own gate hardcodes `[data-tlr-line]` inline rather
// than importing it from `cart-enhance.ts`). index.ts hardcodes the identical selector string
// and says so; this constant is this file's own copy, used only by the delegated listener.
const PROVIDER_PANEL_TRIGGER_SELECTOR = "[data-tlr-provider-panel]";

const HOST_ID = "tlr-provider-feed-panel-host";

let root: Root | null = null;
const apiRef = createRef<ProviderFeedPanelApi>();
let clickBound = false;

function ensureMounted(): void {
  if (root) return;
  // Appended directly to <body>, not inside `[data-page]` — this panel carries no
  // page-scoped scss (its classes are the module's own CSS-Modules, global to the bundle),
  // so it has none of core's mount-host scoping constraint (`primitive-mount-enhance.ts`'s
  // `[data-page] > [data-tlr-mount-host]`). Same placement the ecom cart drawer already uses
  // for a persistent, page-independent UI surface.
  const host = document.createElement("div");
  host.id = HOST_ID;
  document.body.appendChild(host);
  root = createRoot(host);
  root.render(createElement(ProviderFeedPanel, { ref: apiRef }));
}

function bindDelegatedClick(doc: Document): void {
  if (clickBound) return;
  clickBound = true;
  doc.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const target = e.target as Element | null;
    const trigger = target?.closest?.(PROVIDER_PANEL_TRIGGER_SELECTOR);
    if (!(trigger instanceof HTMLElement)) return;
    const slug = trigger.getAttribute("data-provider-slug");
    if (!slug) return; // no slug, no lookup — the card itself omits the button in this case
    e.preventDefault();
    const name = trigger.getAttribute("data-provider-name") ?? "";
    const scope = trigger.getAttribute("data-provider-scope");
    apiRef.current?.open(slug, name, scope);
  });
}

/** The module `pageEnhance` half — called by `index.ts` once the marker gate hits. */
export function enhanceProviderFeedPanels(doc: Document): void {
  ensureMounted();
  bindDelegatedClick(doc);
}
