// The cart control — the header button and its count.
// Part of the cart's DOM half, split out of cart-enhance.ts (BACKLOG-0233) — read THE ENHANCER
// TRAP note at the top of that file before changing anything here.

import { cartCount } from "./cart-store";
import { BUTTON_ID, read } from "./cart-shared";

// ── The cart control ───────────────────────────────────────────────────────────────────────
// It is ABSENT when the cart is empty rather than rendered as a "0" — an empty cart has
// nothing to say, and a permanent zero is chrome that never earns its ink (PQ-2).
//
// IT LIVES IN THE HEADER NAV, LAST ON THE RIGHT (John, 2026-09-22). It was a pill pinned to
// the viewport's corner (before 2026-08-03), then the last item of the FOOTER nav — a place
// among places, but a place a buyer had to scroll the whole page to reach. A cart in hand is
// the one piece of chrome a shopper returns to mid-read, so it sits where they are already
// looking. Absent when empty, as before: an empty cart has nothing to say.

/** The cart mark, vendored from the brand's own SVG (tailor-cart-icon.svg).
 *
 *  Drawn inline because this file builds DOM by hand — there is no React here to render a
 *  component — the same reason the drawer's close and remove glyphs are inline.
 *
 *  `currentColor` replaces the artwork's hardcoded #000: the footer is an INVERTED band, so a
 *  black mark would have been invisible on it. Colour is the host's to decide, as with every
 *  other icon here. No width/height either — the stylesheet sizes it. */
const CART_ICON =
  '<svg viewBox="0 0 169 168" aria-hidden="true" focusable="false" fill="none" ' +
  'stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
  '<g transform="translate(8.5458, 8.5458)" stroke-width="15.1666667">' +
  '<path d="M37.5375,143.704167 C37.5375,147.892326 40.932674,151.2875 45.1208333,151.2875 ' +
  "C49.3089927,151.2875 52.7041667,147.892326 52.7041667,143.704167 " +
  "C52.7041667,139.516007 49.3089927,136.120833 45.1208333,136.120833 " +
  'C40.932674,136.120833 37.5375,139.516007 37.5375,143.704167"/>' +
  '<path d="M120.954167,143.704167 C120.954167,147.892326 124.349341,151.2875 128.5375,151.2875 ' +
  "C132.725659,151.2875 136.120833,147.892326 136.120833,143.704167 " +
  "C136.120833,139.516007 132.725659,136.120833 128.5375,136.120833 " +
  'C124.349341,136.120833 120.954167,139.516007 120.954167,143.704167"/>' +
  '<path d="M0,0 L15.1666667,0 L35.3383333,94.185 C36.8647323,101.300258 43.2296591,106.32855 ' +
  "50.505,106.166667 L124.67,106.166667 C131.780655,106.155188 137.928716,101.20521 " +
  '139.4575,94.2608333 L151.97,37.9166667 L23.2808333,37.9166667"/>' +
  "</g></svg>";

/** Where the control belongs, in order of preference (John, 2026-09-22):
 *
 *   1. the HEADER nav (`.tlr-primary-nav`) — a direct child, so it is the last thing in the
 *      row at EVERY width. Not inside `.tlr-menu-list`: that list is hidden below 640px (the
 *      mobile composition is a toggle + panel), and a cart that disappears on a phone is the
 *      opposite of the ask. A direct child is also why the wrapper is a `<span>` and not an
 *      `<li>` — the nav element is not a list.
 *   2. the FOOTER nav list, where it used to live — a site whose header has no nav (a
 *      single-page brochure) still gets the cart among its places, as an `<li>`.
 *   3. the body, pinned by the stylesheet. An unreachable cart would be worse than a stray
 *      one.
 */
type CartMount = { parent: HTMLElement; wrapper: "span" | "li" | null };

function cartMount(): CartMount {
  const header = document.querySelector<HTMLElement>(".tlr-primary-nav");
  if (header) return { parent: header, wrapper: "span" };
  const list = document.querySelector<HTMLElement>(".tlr-footer-nav ul");
  if (list) return { parent: list, wrapper: "li" };
  return { parent: document.body, wrapper: null };
}

export function syncButton(): void {
  const count = cartCount(read());
  const existing = document.getElementById(BUTTON_ID);
  if (count === 0) {
    // Remove the host wrapper too, not just the button, or the row keeps an empty item and
    // its gap — a hole where the cart used to be.
    (existing?.closest(".tlr-cart-item") ?? existing)?.remove();
    return;
  }
  const label = `Cart, ${count === 1 ? "1 item" : `${count} items`}`;
  const button =
    (existing as HTMLButtonElement | null) ?? document.createElement("button");

  if (!existing) {
    button.id = BUTTON_ID;
    button.type = "button";
    button.className = "tlr-cart-button";
    button.dataset.tlrCartOpen = "";
    const { parent, wrapper } = cartMount();
    if (wrapper) {
      // The wrapper carries the row's gap and is what `syncButton` removes when the cart
      // empties. A `<ul>` needs `<li>`; the nav element takes a `<span>`.
      const item = document.createElement(wrapper);
      item.className = "tlr-cart-item";
      item.appendChild(button);
      parent.appendChild(item);
    } else {
      button.classList.add("tlr-cart-button--floating");
      parent.appendChild(button);
    }
  }

  button.setAttribute("aria-label", label);
  // Rebuilt rather than appended to: `syncButton` runs on every cart change, and appending
  // would stack a second icon each time.
  button.innerHTML = CART_ICON;
  const n = document.createElement("span");
  n.className = "tlr-cart-button__count";
  n.textContent = String(count);
  button.appendChild(n);
}
