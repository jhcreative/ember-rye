// The site nav's behaviour — the plain-DOM half of `SiteNav.tsx` (ADR-0093 / PERF-04 step 2).
//
// `SiteNav` renders the markup closed; this binds what used to be two `useState`s and an
// effect. It runs from `enhanceChrome` on every public document, hydrated or not, so the
// mobile drawer works on a brochure page that loads no React at all. ONE delegated listener
// per event on the `<nav>` root — nothing bound to a link, because on a hydrated document
// React re-renders the links' attributes on every navigation and a listener on a node that
// may be replaced is the D-15 lesson again.
//
// The four behaviours, each with the reason it exists:
//
//   1. OPEN / CLOSE. The toggle calls `showModal()` — the only way into the top layer — and
//      the close button, a backdrop click (a click on the <dialog> itself; content is in
//      `.inner`) and Escape (native) call `close()`. `aria-expanded` on the toggle mirrors the
//      dialog's `open`, from the dialog's own `close` event so every exit path agrees.
//   2. EXPAND A PILLAR. A `.tlr-nav-stack-toggle` flips its group's `[data-open]` + `inert`
//      (the animated collapse; `inert` keeps clipped links out of the tab order and off the
//      a11y tree) and its own `aria-expanded` + label. One open at a time, as before.
//   3. CLOSE ON LINK CLICK. A click on any link inside the panel closes it, so a client-side
//      navigation (hydrated document) does not leave the drawer over the new page. On a
//      brochure document the page unloads anyway; closing first is harmless.
//   4. DISMISS THE DESKTOP DROPDOWN ON NAVIGATION (John, 2026-08-03). The card is revealed by
//      `:hover` OR `:focus-within`; a client-side click keeps focus on the link, so the card
//      hung open over the page just asked for. Blurring the link releases the focus condition;
//      hover then decides on its own. `detail === 0` is a keyboard-activated click — leave
//      focus alone there, or a keyboard user is stranded with no focus position at all.
//   5. THE CURRENT ENTRY, WITH A FRAGMENT (BACKLOG-0488). `SiteNav` drops the href on the page
//      you're on, but `/about#team` is another destination. Only the browser knows the fragment,
//      so the href comes back here, on a brochure page too, and goes again when the fragment does.

/**
 * Enhance EVERY primary nav in the document. There are two on a hero page — the site
 * header's (suppressed by `html[data-hero-mode]`) and the hero's own — and each owns its
 * own toggle and dialog, so each is wired to its own. Found by Jony's phone-width pass on
 * the first instance: binding only the first `.tlr-primary-nav` wired the hidden one.
 */
export function enhanceNav(root: Document): () => void {
  const offs = Array.from(root.querySelectorAll<HTMLElement>(".tlr-primary-nav")).map(enhanceOneNav);
  return () => {
    for (const off of offs) off();
  };
}

function enhanceOneNav(nav: HTMLElement): () => void {
  const toggle = nav.querySelector<HTMLButtonElement>(".tlr-nav-toggle");
  const dialog = nav.querySelector<HTMLDialogElement>("dialog.tlr-nav-panel");
  if (!toggle || !dialog) return () => {};

  const setExpanded = (group: HTMLElement, open: boolean) => {
    const collapse = group.querySelector<HTMLElement>(".tlr-nav-substack-collapse");
    const button = group.querySelector<HTMLButtonElement>(".tlr-nav-stack-toggle");
    if (collapse) {
      if (open) collapse.setAttribute("data-open", "");
      else collapse.removeAttribute("data-open");
      collapse.inert = !open;
    }
    if (button) {
      button.setAttribute("aria-expanded", String(open));
      const title = button.getAttribute("aria-label")?.replace(/^(Expand|Collapse) /, "") ?? "";
      button.setAttribute("aria-label", `${open ? "Collapse" : "Expand"} ${title}`);
    }
  };
  const collapseAll = () => {
    for (const group of dialog.querySelectorAll<HTMLElement>(".tlr-nav-stack-group")) {
      setExpanded(group, false);
    }
  };

  const syncCurrent = () => {
    for (const entry of nav.querySelectorAll<HTMLAnchorElement>("a[data-nav-current]")) {
      if (location.hash) entry.setAttribute("href", entry.dataset.navCurrent ?? "");
      else entry.removeAttribute("href");
      // The attribute, not `.tabIndex`: every <a> reads 0 there. A pillar with children carries tabindex="0" (SiteNav).
      if (location.hash || entry.getAttribute("tabindex") === "0") entry.removeAttribute("aria-disabled");
      else entry.setAttribute("aria-disabled", "true");
    }
  };
  syncCurrent();

  const onClick = (e: MouseEvent) => {
    const target = e.target as Element | null;
    if (!target) return;
    if (target.closest(".tlr-nav-toggle")) {
      if (!dialog.open) dialog.showModal();
      toggle.setAttribute("aria-expanded", "true");
      return;
    }
    if (target.closest(".tlr-nav-panel-close") || target === dialog) {
      if (dialog.open) dialog.close();
      return;
    }
    const stackToggle = target.closest<HTMLButtonElement>(".tlr-nav-stack-toggle");
    if (stackToggle) {
      const group = stackToggle.closest<HTMLElement>(".tlr-nav-stack-group");
      if (!group) return;
      const wasOpen = stackToggle.getAttribute("aria-expanded") === "true";
      collapseAll();
      if (!wasOpen) setExpanded(group, true);
      return;
    }
    // `[href]`: the entry for the page you're on goes nowhere, so nothing closes or blurs for it.
    // On a tablet its tap is what opens the pillar's card (BACKLOG-0488).
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (!link) return;
    if (dialog.contains(link)) {
      if (dialog.open) dialog.close();
    } else if (link.closest(".tlr-menu-list") && e.detail !== 0) {
      link.blur();
    }
  };
  // Every exit path — close button, backdrop, Escape, a link — lands here.
  const onClose = () => {
    toggle.setAttribute("aria-expanded", "false");
    collapseAll();
  };

  nav.addEventListener("click", onClick);
  dialog.addEventListener("close", onClose);
  window.addEventListener("hashchange", syncCurrent);
  return () => {
    window.removeEventListener("hashchange", syncCurrent);
    nav.removeEventListener("click", onClick);
    dialog.removeEventListener("close", onClose);
  };
}
