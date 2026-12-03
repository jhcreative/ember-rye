// The ecom module's PUBLIC enhancer gate — React-free on purpose (ADR-0093 / PERF-04).
//
// The public bootstrap imports this file on a brochure document that loads no React, so it
// may import nothing but plain-DOM code; `index.ts` re-exports the same function into the
// registry for the hydrated path. One gate, two importers.
//
// ADR-0029 `pageEnhance` seam — the ecom module's CLIENT half (ECOM-FRESH-M3a). Marker-gated
// and lazily imported, so a page with no commerce markup and an empty cart pays one
// `querySelector` and one storage read. Two gates, not one, because the cart BUTTON must
// appear on any page a buyer navigates to with a full basket — gating on the buy controls
// alone would make the cart vanish the moment they left the shop. Everything the enhancer
// does is idempotent, because core may apply it more than once on a hydrated document.
import { CART_KEY } from "./cart-key";

export function ecomPageEnhance(root: Document) {
  const hasBuyControls = root.querySelector("[data-tlr-line]") !== null;
  if (!hasBuyControls && !hasStoredCart()) return;
  return import("./cart-enhance").then((m) => m.enhanceCart(root));
}

/** Is there anything in the cart? Read WITHOUT importing the store, so the cart chunk stays
 *  lazy (BP-3). A blocked or absent storage is simply "no cart" — never a throw on a render. */
function hasStoredCart(): boolean {
  try {
    const raw = window.localStorage.getItem(CART_KEY);
    return raw !== null && raw !== "" && raw !== "[]";
  } catch {
    return false;
  }
}
