// The drawer — its lines, head and body.
// Part of the cart's DOM half, split out of cart-enhance.ts (BACKLOG-0233) — read THE ENHANCER
// TRAP note at the top of that file before changing anything here.

import {
  type CartLine,
  lineKey,
  quantityAriaLabel,
  subtotalCents,
} from "./cart-store";
import { centsToDisplay } from "./money";
import { renderCheckout } from "./cart-checkout";
import { cartState, DEFAULT_CURRENCY, DRAWER_ID, read } from "./cart-shared";

// ── The drawer ─────────────────────────────────────────────────────────────────────────────
// Built with DOM APIs and `textContent`, never an HTML string: every value here is authored
// content (a title, a variant value) and `textContent` cannot be an injection sink, so the
// module's client half needs no escaper of its own to stay safe.

export function drawerEl(): HTMLElement {
  let el = document.getElementById(DRAWER_ID);
  if (el) return el;
  el = document.createElement("div");
  el.id = DRAWER_ID;
  el.className = "tlr-cart-drawer";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", "Your cart");
  el.hidden = true;
  document.body.appendChild(el);
  return el;
}

export function lineRow(line: CartLine): HTMLElement {
  const key = lineKey(line.page_id, line.variant);
  const row = document.createElement("li");
  row.className = "tlr-cart-line";
  if (line.unavailable) row.classList.add("tlr-cart-line--gone");

  // THE COVER, when the sellable has one (John, 2026-08-03). An `<img src>`, never an inline
  // `style="url(...)"` — a media id interpolated into CSS is a stored-injection sink, and the
  // one place this app has already been caught doing it. The id is uuid-shape-checked when
  // the line is built, so nothing arbitrary reaches this attribute.
  //
  // `?w=400` because the crop pipeline only serves the widths it is asked for; 400 is the
  // smallest that stays sharp on a 2× display at this size.
  if (line.thumb) {
    const thumb = document.createElement("img");
    thumb.className = "tlr-cart-line__thumb";
    // Uncropped (`?w=`, no `ar=`): every product picture is the WHOLE photo centred in a
    // square (John, 2026-09-08) — the stylesheet's `object-fit: contain` does the centring.
    // `w=400` is the smallest allowlisted width that stays sharp on a 2× display at 120px.
    thumb.src = `/api/media/${line.thumb}?w=400`;
    // DECORATIVE: the title beside it is the accessible name, and a screen reader that heard
    // the product twice per row would be worse off than one that heard it once.
    thumb.alt = "";
    thumb.loading = "lazy";
    thumb.decoding = "async";
    row.appendChild(thumb);
  } else {
    // EVERY LINE HAS A COVER CELL (John, 2026-09-20: "every product should have thumbnail").
    // A product with no picture anywhere gets the typographic name-cover — the same fallback
    // the product page and the album grid use — in the same 120px square, so the text column
    // starts on one vertical for every row and a coverless line never reads as a fault.
    const type = document.createElement("div");
    type.className = "tlr-cart-line__thumb tlr-cart-line__thumb--type";
    type.setAttribute("aria-hidden", "true");
    type.textContent = line.title;
    row.appendChild(type);
  }

  const link = document.createElement("a");
  link.className = "tlr-cart-line__title";
  link.href = `/shop/${line.slug}`;
  link.textContent = line.title;
  row.appendChild(link);

  // The selection as chosen, in the author's order — what a buyer needs to see to know they
  // picked the right one (AC-M3a.09). Nothing renders when there are no variants.
  if (line.variant.length > 0) {
    const variant = document.createElement("p");
    variant.className = "tlr-cart-line__variant";
    variant.textContent = line.variant
      .map((v) => `${v.key}: ${v.value}`)
      .join(", ");
    row.appendChild(variant);
  }

  // ONE CONTROL ROW under the name, beside the cover (John, 2026-09-20): quantity, remove,
  // then the price on the money column's right edge. The QTY caption + field + bin used to
  // take a row of their own UNDER the picture, which made each line ~220px tall; inline they
  // fit inside the cover's 120px and the cart is a third shorter with the picture unchanged.
  const controls = document.createElement("div");
  controls.className = "tlr-cart-line__controls";

  const qty = document.createElement("div");
  qty.className = "tlr-cart-line__qty";

  const stepper = document.createElement("input");
  stepper.type = "number";
  stepper.min = "1";
  if (line.max_qty !== null) stepper.max = String(line.max_qty);
  stepper.value = String(line.qty);
  stepper.className = "tlr-cart-line__stepper";
  stepper.dataset.tlrCartQty = key;
  // The ACCESSIBLE name carries the unit — seats for an event, items for a good
  // (AC-M3a.03) — because a screen-reader user gets no help from the row's layout. No
  // visible caption since BACKLOG-0192 (John, 2026-09-21: the cart's goes too — the box
  // between the title and the bin says what it is by its value; the caption was ink).
  // One form with the product page's box: "Quantity of seats" (quantityAriaLabel).
  stepper.setAttribute("aria-label", quantityAriaLabel(line.sellable_kind));
  qty.append(stepper);
  controls.appendChild(qty);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "tlr-cart-line__remove";
  remove.dataset.tlrCartRemove = key;
  remove.setAttribute("aria-label", `Remove ${line.title}`);
  // The trash glyph, mirroring `components/icons/TrashIcon.tsx` — drawn inline because this
  // file builds DOM by hand and there is no React here to render the component. Decorative;
  // the button above carries the name, which is why it also names the PRODUCT rather than
  // just saying "Remove" (a row of identical "Remove" buttons tells a screen-reader user
  // nothing about which one they are on).
  remove.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" ' +
    'stroke="currentColor" stroke-width="1.3" stroke-linecap="round" ' +
    'stroke-linejoin="round"><path d="M2.5 4h11"/>' +
    '<path d="M6 4V2.8a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8V4"/>' +
    '<path d="M4 4l.6 8.5a1.2 1.2 0 0 0 1.2 1.1h4.4a1.2 1.2 0 0 0 1.2-1.1L12 4"/>' +
    '<path d="M6.6 6.6v4.4M9.4 6.6v4.4"/></svg>';
  controls.appendChild(remove);

  const price = document.createElement("p");
  price.className = "tlr-cart-line__price";
  // The SERVER's formatted string, verbatim — price parity (ADR-0058 §4). The cart never
  // re-formats `price_cents`; the only number it computes is the subtotal.
  price.textContent = line.price_display;
  controls.appendChild(price);

  row.appendChild(controls);

  return row;
}

/**
 * Rebuild the drawer's contents from storage. Idempotent by construction — it replaces the
 * children rather than appending to them, which is what makes re-application on a container
 * swap safe (the gallery's duplicated-controls bug in reverse).
 */
/**
 * The panel's header band — the SAME line as the site header (John, 2026-08-03).
 *
 * Same height, same inline padding, same rule beneath and the same display face at the same
 * size, so the drawer reads as part of this site's chrome rather than a widget dropped on top
 * of it. It is the first thing seen when the panel opens, so it is also the first place a
 * mismatch shows.
 *
 * THE CLOSE IS AN ICON, not the word "Close". A text link there competed with the title for
 * the same line and read as content; every other dismissable surface in this app closes with
 * the × glyph, and the panel had no reason to be the exception. The glyph is drawn inline
 * rather than imported because this file builds DOM by hand — there is no React here to
 * render `<CloseIcon/>` — so it mirrors `components/icons/CloseIcon.tsx`: a 16×16 grid,
 * `currentColor` stroke, 1.3 width, round caps.
 *
 * The icon is `aria-hidden` and the BUTTON carries the name, so a screen reader announces the
 * action once rather than reading a glyph after it.
 */
export function drawerHead(title: string, closeLabel: string): HTMLElement {
  const head = document.createElement("div");
  head.className = "tlr-cart-drawer__head";

  const heading = document.createElement("h2");
  heading.className = "tlr-cart-drawer__title";
  heading.textContent = title;

  const close = document.createElement("button");
  close.type = "button";
  close.className = "tlr-cart-drawer__close";
  close.dataset.tlrCartClose = "";
  close.setAttribute("aria-label", closeLabel);
  close.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" ' +
    'stroke="currentColor" stroke-width="1.3" stroke-linecap="round" ' +
    'stroke-linejoin="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

  head.append(heading, close);
  return head;
}

/**
 * Everything below the header band.
 *
 * The panel itself carries NO padding — "default to 0, pad per feature" — because the header
 * has to run edge to edge to sit on the site header's line, and a padded container cannot let
 * it. So the inset moves here, where the content actually wants it.
 */
export function drawerBody(): HTMLElement {
  const body = document.createElement("div");
  body.className = "tlr-cart-drawer__body";
  return body;
}

export function renderDrawer(): void {
  const root = drawerEl();
  const lines = read();
  root.replaceChildren();

  // Two modes, one surface. Replacing the children (never appending) is what keeps this
  // idempotent under core's re-application on a container swap.
  if (cartState.checkout) {
    renderCheckout(root, cartState.checkout, lines);
    return;
  }

  root.appendChild(drawerHead("Your cart", "Close cart"));
  // From here `el` IS the body, so every append below lands inside the padded region rather
  // than against the panel's edge.
  const el = drawerBody();
  root.appendChild(el);

  if (lines.length === 0) {
    // A real empty state, not a collapsed nothing (AC-M3a.07). An emptied cart that renders as
    // a blank panel reads as a broken cart.
    const empty = document.createElement("p");
    empty.className = "tlr-cart-drawer__empty";
    empty.textContent = "Your cart is empty.";
    el.appendChild(empty);
    return;
  }

  const list = document.createElement("ul");
  list.className = "tlr-cart-drawer__lines";
  // Every line renders a cover cell (picture or name-cover), so the column needs no
  // list-level toggle — see `lineRow`.
  for (const line of lines) list.appendChild(lineRow(line));
  el.appendChild(list);

  const foot = document.createElement("div");
  foot.className = "tlr-cart-drawer__foot";
  const label = document.createElement("span");
  label.className = "tlr-cart-drawer__foot-label";
  label.textContent = "Subtotal";
  const amount = document.createElement("strong");
  amount.className = "tlr-cart-drawer__subtotal";
  amount.textContent = centsToDisplay(
    subtotalCents(lines),
    lines[0]?.price_display.startsWith("$") ? "USD" : DEFAULT_CURRENCY,
  );
  foot.append(label, amount);
  el.appendChild(foot);

  // The control M3a deliberately left out, because there was nothing behind it. M3b is what
  // put something behind it (PR #100), so it appears now and not a story earlier.
  const checkoutButton = document.createElement("button");
  checkoutButton.type = "button";
  checkoutButton.className = "tlr-cart-cta";
  checkoutButton.dataset.tlrCheckoutStart = "";
  checkoutButton.textContent = "Checkout";
  el.appendChild(checkoutButton);
}
