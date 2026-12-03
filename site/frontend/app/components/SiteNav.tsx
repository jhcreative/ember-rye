import { type ComponentProps, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";

// Deep paths, not the barrel — SiteNav renders on every public page (BACKLOG-0129).
import { NavMenuIcon } from "./primitives/NavMenuIcon";
import { Pointer } from "./primitives/Pointer";
import type { MenuNode } from "../lib/menu";
import { type NavSeamMotif } from "../lib/nav-seam";

// BACKLOG-0488 (John, 2026-11-04: "current URL shoudlnt be clickable or hover able in nav menus").
// The entry whose URL IS the current one is an <a> with no href: no navigation, no hover, no
// pointer (app.scss, `a:not([href])`), still announced as the current page. Exact match only:
// NavLink also marks a pillar current on its child pages, where the pillar is a real destination.
// A pillar with children keeps its tab stop, because focus on it is how a keyboard opens its card.
function MenuLink({
  to,
  keepFocus,
  children,
  ...rest
}: Omit<ComponentProps<typeof NavLink>, "children"> & {
  to: string;
  keepFocus?: boolean;
  children: ReactNode;
}) {
  const location = useLocation();
  const here = location.pathname.replace(/\/+$/, "") || "/";
  // A query string is another destination (0488): that entry stays live. A fragment is too, but the
  // server never sees one, so nav-enhance.ts gives the href back from `data-nav-current`.
  if (here === to && !location.search) {
    return (
      <a
        role="link"
        // A pillar on its own page still opens its card, so it isn't announced as dimmed (Jony).
        aria-disabled={keepFocus ? undefined : "true"}
        aria-current="page"
        data-nav-current={to}
        className={typeof rest.className === "string" ? rest.className : undefined}
        aria-haspopup={rest["aria-haspopup"]}
        tabIndex={keepFocus ? 0 : undefined}
      >
        {children}
      </a>
    );
  }
  return (
    <NavLink to={to} viewTransition {...rest}>
      {children}
    </NavLink>
  );
}

// SiteNav — the public front-of-house primary navigation (ADR-0032 · build-spec §1–3).
// ONE interaction language across two distinct compositions:
//
//   • Desktop — a horizontal menu on the seam. A pillar with children unfolds its
//     child links as an index-card DOWNWARD from the seam on hover/focus-within
//     (CSS-driven, keyboard-reachable — PQ-6). The Pointer caret is down at rest
//     ("expand") and rotates to up when open ("collapse") — the established
//     disclosure convention (disclosure-render.ts).
//
//   • Mobile — a right-docked panel that UNFOLDS from its leading (left) seam edge,
//     built on the native <dialog> (showModal): focus trap, Escape, backdrop-dismiss
//     and inert background for free. Its own composition, not the desktop list
//     collapsed; pillars expand IN PLACE as an accordion.
//
// The editor header is a different composition and keeps its flat chrome — this
// component only mounts on public routes (root.tsx).

interface SiteNavProps {
  menu: MenuNode[];
  /** The seam's drawn appearance — a closed 3-set theme knob (ADR-0032 §6). Fed from
   *  per-instance config (PUBLIC_NAV_SEAM_MOTIF → root loader); defaults to the Tailor
   *  saddle-stitch. The unfold mechanic is invariant regardless of motif. Set is defined
   *  once in lib/nav-seam.ts so the env parser and this component can't drift. */
  seamMotif?: NavSeamMotif;
}

export function SiteNav({ menu, seamMotif = "saddle-stitch" }: SiteNavProps) {
  // STATELESS SINCE ADR-0093 / PERF-04. The drawer's open/close, the per-pillar expand, the
  // dropdown-dismiss-on-navigate and the close-on-link-click all live in
  // `lib/nav-enhance.ts`, which `enhanceChrome` runs on every public document — hydrated or
  // not — so a brochure page that loads no React still gets its menu. This component renders
  // the MARKUP those behaviours need, closed: `aria-expanded="false"` on the toggle, every
  // substack collapsed and `inert`. What each attribute means is documented on the element.
  return (
    <nav className="tlr-primary-nav" aria-label="Primary" data-nav-motif={seamMotif}>
      {/* Desktop composition — hidden ≤640 (app.scss) */}
      <ul className="tlr-menu-list">
        {menu.map((p) =>
          p.children.length > 0 ? (
            <li key={p.slug} className="tlr-has-children">
              {/* The pillar link still navigates to /pillar; focus-within reveals the
                  card so it is reachable by keyboard. */}
              <MenuLink
                to={`/${p.slug}`}
                className="tlr-menu-pillar"
                aria-haspopup="true"
                keepFocus
              >
                {p.title}
                <span className="tlr-nav-caret" aria-hidden="true">
                  <Pointer direction="down" />
                </span>
              </MenuLink>
              <ul className="tlr-submenu" aria-label={`${p.title} pages`}>
                {p.children.map((c) => (
                  <li key={c.slug}>
                    <MenuLink to={`/${p.slug}/${c.slug}`}>{c.title}</MenuLink>
                  </li>
                ))}
              </ul>
            </li>
          ) : (
            <li key={p.slug}>
              <MenuLink to={`/${p.slug}`}>{p.title}</MenuLink>
            </li>
          ),
        )}
      </ul>

      {/* Mobile composition — the toggle (shown ≤640) unfolds the panel */}
      <button
        type="button"
        className="tlr-nav-toggle"
        aria-label="Menu"
        aria-haspopup="dialog"
        aria-expanded="false"
        aria-controls="tlr-nav-panel"
      >
        <NavMenuIcon className="tlr-nav-toggle-mark" />
      </button>

      <dialog id="tlr-nav-panel" className="tlr-nav-panel" aria-label="Site menu">
        {/* INITIAL FOCUS LANDS HERE, NOT ON THE CLOSE BUTTON (John, 2026-07-30).
            `showModal()` focuses the dialog's first FOCUSABLE DESCENDANT, which used to be
            the close control — so the panel always opened with a focus ring painted on its
            X, reading as "the X is selected" to everyone, including the pointer users who
            never asked for a focus indicator.

            `tabIndex={-1}` is what fixes it: it makes THIS container the first focusable
            descendant, so the dialog's own focusing steps stop here. Verified in-browser:
            focus lands on the container and NO outline is painted — browsers do not paint
            focus-visible for programmatic focus on a non-interactive element. The
            `autoFocus` beside it is not the mechanism (the tabindex alone is sufficient,
            measured both ways); it pins the intent so a focusable element inserted above
            this one later cannot silently take the opening focus back.

            The ring is MOVED, not removed. Suppressing `:focus-visible` on the button would
            have satisfied the ask and broken WCAG 2.4.7 for the keyboard user who Tabs to
            it — and WCAG AA gates unconditionally. The dialog's `aria-label` announces the
            panel, Escape still closes, and the first Tab reaches the close button, which
            then shows its ring correctly, because at that point it IS keyboard focus. */}
        <div className="tlr-nav-panel-inner" tabIndex={-1} autoFocus>
          <div className="tlr-nav-panel-head">
            <span className="tlr-nav-panel-title">Menu</span>
            <button type="button" className="tlr-nav-panel-close" aria-label="Close menu">
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                <path d="M4 4 L12 12 M12 4 L4 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <ul className="tlr-nav-stack">
            {/* HOME — in the mobile panel ONLY (John, 2026-07-30), which is why it is here
                and not in `buildMenuTree`: that builder feeds BOTH menus, and the desktop
                bar deliberately omits Home because the site-name wordmark beside it already
                goes there. In the panel there is no wordmark — the header is a hamburger on
                its own, and on a hero page the header is suppressed entirely — so without
                this the client has no way back to the front page but the browser's Back
                button. `end` so it is only "current" on `/` itself, not on every route
                below it. */}
            <li>
              <MenuLink to="/" end className="tlr-nav-stack-link">
                Home
              </MenuLink>
            </li>
            {menu.map((p) =>
              p.children.length > 0 ? (
                <li key={p.slug} className="tlr-nav-stack-group">
                  <div className="tlr-nav-stack-row">
                    <MenuLink to={`/${p.slug}`} className="tlr-nav-stack-link">
                      {p.title}
                    </MenuLink>
                    {/* `data-tlr-nav-group` names the pillar so the enhancer can flip this
                        toggle's label between Expand/Collapse without re-deriving it. */}
                    <button
                      type="button"
                      className="tlr-nav-stack-toggle"
                      data-tlr-nav-group={p.slug}
                      aria-label={`Expand ${p.title}`}
                      aria-expanded="false"
                    >
                      <span className="tlr-nav-caret" aria-hidden="true">
                        <Pointer direction="down" />
                      </span>
                    </button>
                  </div>
                  {/* Child pages — ALWAYS rendered inside the animated collapse wrapper
                      (grid-rows 0fr↔1fr, the same unfurl as the published Disclosure and the
                      FAQ/citations editors). `inert` when closed keeps the clipped links out
                      of the tab order + off the a11y tree; reduced-motion snaps (scss). */}
                  <div className="tlr-nav-substack-collapse" inert>
                    <ul className="tlr-nav-substack">
                      {p.children.map((c) => (
                        <li key={c.slug}>
                          <MenuLink to={`/${p.slug}/${c.slug}`}>{c.title}</MenuLink>
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              ) : (
                <li key={p.slug}>
                  <MenuLink to={`/${p.slug}`} className="tlr-nav-stack-link">
                      {p.title}
                    </MenuLink>
                </li>
              ),
            )}
          </ul>
        </div>
      </dialog>
    </nav>
  );
}
