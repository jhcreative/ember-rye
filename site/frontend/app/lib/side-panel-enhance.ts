// Authored side panels, in plain DOM (ALT-03 mount points; BACKLOG-0214, John 2026-10-02).
//
// WHY THIS REPLACED THE REACT LAYER. Until 1.0.1 a page that placed one `data-tlr-primitive`
// hydrated React (ADR-0093 ruling §1) so `primitive-mount-enhance` could `createRoot` a
// `<SidePanel>` per mount. On rockstarblends.com that was the whole cost of the home page: ten
// feed-card panels pulled in react-dom and the router client (113 KB) ahead of the LCP image,
// which is most of why the simulated LCP sat at ~2.8 s while a brochure home sat at ~1.8 s.
// Nothing a side panel does needs React. `showModal()`, the backdrop, Escape, focus return and
// inertness of the page behind are the native `<dialog>`'s. John's ruling, 2026-10-02: "rebuild
// those and remove React dep". So a page carrying a mount is a brochure document again
// (`lib/hydration.ts`), and this runs from `enhancePage` like every other public enhancer, on
// brochure and hydrated documents alike: one implementation, two triggers.
//
// THE SAME PANEL, NOT A LOOK-ALIKE. The markup below is `SidePanel.tsx`'s, element for element,
// and its classes come from the SAME CSS modules (`SidePanel.module.scss`, `Button.module.scss`),
// so the Workbench's React panel and a public panel cannot drift apart in style. Vite scopes a
// module class by file and name, so both builds resolve to the same class names; the public-
// enhance build splits CSS per chunk so this chunk's sheet is linked only on a page that mounts.
//
// THE CONTRACT IT KEEPS (from the React layer, unchanged):
// - Mounts are parsed by `primitive-mount.ts`. Every failure leaves the authored element as it
//   is, so the words the author wrote are what a visitor sees (AC-3.2). Never blank, never thrown.
// - First `data-tlr-id` in document order wins (AC-2.4); a duplicate keeps its content visible.
// - The authored element is hidden only once its panel exists, inline, and restored on teardown.
//   Its content therefore exists TWICE in the DOM (the hidden original, the panel's copy): never
//   put an `id` or `for` inside a mount.
// - Triggers are handled by ONE delegated listener on the document, never bound to the button
//   elements: a hydrated page's container swap replaces them (the D-15 defect).
// - BACKLOG-0248: a tap before this ran (recorded by EARLY_OPENS_INLINE) is opened as soon as the
//   panels exist, and a panel open when a re-application tears this down reopens on the same page.
// - Panels go into `[data-page] > [data-tlr-mount-host]`, a host authored HTML cannot reach.

import { describeFailure, parseMount, resolveTrigger, type SidePanelMountProps } from "./primitive-mount";
import { MOUNTED_ATTR, takePendingOpen } from "./early-opens";
import panelStyles from "../components/primitives/SidePanel.module.scss";
import buttonStyles from "../components/primitives/Button.module.scss";

// The child combinator is a security boundary (Orly, ALT-03 BP-6 review): authored HTML lives
// INSIDE the innerHTML container, so it can never be a direct child of `[data-page]`, and an
// authored `<div data-tlr-mount-host>` can never win this lookup.
const HOST_SELECTOR = "[data-page] > [data-tlr-mount-host]";
const MOUNT_SELECTOR = "[data-tlr-primitive]";
const TRIGGER_SELECTOR = "[data-tlr-opens]";
const CLOSE_GLYPH =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">' +
  '<path d="M4 4 L12 12 M12 4 L4 12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

interface Mount {
  id: string;
  props: SidePanelMountProps;
  el: HTMLElement;
}

// BACKLOG-0248 — the panel open when the previous application was torn down, keyed by page.
let carriedOpen: { path: string; id: string } | null = null;

function takeCarried(root: Document): string | null {
  const c = carriedOpen;
  carriedOpen = null;
  return c !== null && c.path === (root.location?.pathname ?? "") ? c.id : null;
}

let panelSeq = 0;

/** One `<dialog>`, built as `SidePanel.tsx` renders it. */
function buildPanel(root: Document, m: Mount): HTMLDialogElement {
  const dialog = root.createElement("dialog");
  const size = m.props.xwide ? panelStyles.xwide : m.props.wide ? panelStyles.wide : "";
  dialog.className = [panelStyles.panel, size].filter(Boolean).join(" ");
  const titleId = `tlr-side-panel-title-${++panelSeq}`;
  dialog.setAttribute("aria-labelledby", titleId);
  dialog.dataset.tlrPanelFor = m.id;

  const inner = root.createElement("div");
  inner.className = panelStyles.inner;

  const header = root.createElement("header");
  header.className = panelStyles.header;
  const titleGroup = root.createElement("div");
  titleGroup.className = panelStyles.titleGroup;
  const h2 = root.createElement("h2");
  h2.id = titleId;
  h2.className = panelStyles.title;
  h2.style.textTransform = m.props.titleTransform ?? "capitalize";
  h2.textContent = m.props.title;
  titleGroup.appendChild(h2);

  const close = root.createElement("button");
  close.type = "button";
  close.className = [buttonStyles.button, buttonStyles.icon].filter(Boolean).join(" ");
  close.setAttribute("aria-label", "Close panel");
  const glyph = root.createElement("span");
  glyph.className = buttonStyles.glyph;
  glyph.setAttribute("aria-hidden", "true");
  glyph.innerHTML = CLOSE_GLYPH;
  close.appendChild(glyph);
  close.addEventListener("click", () => dialog.close());
  header.append(titleGroup, close);

  const body = root.createElement("div");
  body.className = panelStyles.body;
  const content = root.createElement("div");
  // The authored mount's own HTML — the same trust as the page body it came from, and what the
  // React layer passed to `dangerouslySetInnerHTML`.
  content.innerHTML = m.el.innerHTML;
  body.appendChild(content);

  inner.append(header, body);
  dialog.appendChild(inner);
  // A click on the backdrop lands on the dialog itself (its content box is `inner`).
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  return dialog;
}

export function enhanceSidePanels(root: Document): () => void {
  const host = root.querySelector(HOST_SELECTOR);
  const pending = takePendingOpen(root);
  const carried = takeCarried(root);
  if (!(host instanceof HTMLElement)) return () => {};

  const mounts: Mount[] = [];
  const seen = new Set<string>();
  for (const el of Array.from(root.querySelectorAll(MOUNT_SELECTOR))) {
    if (!(el instanceof HTMLElement)) continue;
    const parsed = parseMount(el.getAttribute("data-tlr-primitive") ?? "", el.getAttribute("data-tlr-props"));
    if (!parsed.ok) {
      console.error(describeFailure(parsed.failure), el);
      continue;
    }
    const id = el.getAttribute("data-tlr-id") ?? "";
    if (id === "") {
      console.error(
        "[ALT-03] a side-panel mount has no data-tlr-id, so no trigger can open it. Showing the authored content.",
        el,
      );
      continue;
    }
    // L-8 (v1.0.6 review): `tlr-note-*` belongs to the table renderer (cellNoteId). An authored
    // mount claiming one would win first-in-order, take a cell's button and leave the note's own
    // words hidden page-wide, so it is refused and the note's mount wins.
    if (id.startsWith("tlr-note-") && !el.closest(".tlr-ctable-notes")) {
      console.error(`[ALT-03] data-tlr-id "${id}" is reserved for a table cell's note. Showing the authored content.`, el);
      continue;
    }
    if (seen.has(id)) {
      console.error(
        `[ALT-03] duplicate data-tlr-id "${id}" — the first in document order is the one a ` +
          "trigger opens. Showing this one's authored content instead.",
        el,
      );
      continue;
    }
    seen.add(id);
    mounts.push({ id, props: parsed.props, el });
  }
  if (mounts.length === 0) return () => {};

  const ids = mounts.map((m) => m.id);
  const panels = new Map<string, HTMLDialogElement>();
  for (const m of mounts) {
    const dialog = buildPanel(root, m);
    host.appendChild(dialog);
    panels.set(m.id, dialog);
  }
  // Hide the originals only now that each has a panel. Inline and remembered, so teardown
  // restores exactly what was there.
  const priorDisplay = mounts.map((m) => m.el.style.display);
  for (const m of mounts) m.el.style.display = "none";

  const openId = (): string | null => {
    for (const [id, d] of panels) if (d.open) return id;
    return null;
  };
  // One panel at a time, as the React layer's single `openId` was.
  const open = (id: string) => {
    for (const [other, d] of panels) if (other !== id && d.open) d.close();
    const d = panels.get(id);
    if (d && !d.open) d.showModal();
  };

  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0) return;
    // BACKLOG-0374 — an in-page link inside a panel (a cite's [n] → the Sources list) leaves the
    // panel: close it, and let the link do its own navigation. A modal <dialog> holds the page
    // inert behind it, so without this the jump happened underneath and the reader saw nothing.
    // A plain click only; a modified click is the reader asking for something else.
    const inPage = (e.target as Element | null)?.closest?.('a[href^="#"]');
    if (inPage && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      const d = inPage.closest("dialog");
      const panel = [...panels.values()].find((p) => p === d && p.open);
      panel?.close();
      // L-10: closing hands focus back to the trigger, but the reader asked for the target, so
      // focus goes there (WCAG 2.4.3); the link's own navigation still does the scroll.
      const target = panel ? root.getElementById(inPage.getAttribute("href")?.slice(1) ?? "") : null;
      if (target) {
        if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
      }
    }
    const trigger = (e.target as Element | null)?.closest?.(TRIGGER_SELECTOR);
    if (!(trigger instanceof HTMLElement)) return;
    const wanted = trigger.getAttribute("data-tlr-opens") ?? "";
    const hit = resolveTrigger(wanted, ids);
    if (hit === null) {
      // A dead button that explains itself (PQ-5).
      console.error(
        `[ALT-03] data-tlr-opens="${wanted}" matches no mount point on this page. ` +
          `Available: ${ids.join(", ") || "(none)"}`,
        trigger,
      );
      return;
    }
    e.preventDefault();
    open(hit.id);
  };
  root.addEventListener("click", onClick);
  // From here the delegated listener owns every tap; EARLY_OPENS_INLINE stands aside.
  root.documentElement.setAttribute(MOUNTED_ATTR, "");

  // BACKLOG-0248 — the latest early tap wins over a panel carried across a re-application.
  const early = pending ?? carried;
  const earlyHit = early === null ? null : resolveTrigger(early, ids);
  if (earlyHit !== null) open(earlyHit.id);

  return () => {
    root.removeEventListener("click", onClick);
    const id = openId();
    carriedOpen = id === null ? null : { path: root.location?.pathname ?? "", id };
    root.documentElement.removeAttribute(MOUNTED_ATTR);
    for (const d of panels.values()) {
      if (d.open) d.close();
      d.remove();
    }
    mounts.forEach((m, i) => {
      m.el.style.display = priorDisplay[i];
    });
  };
}
