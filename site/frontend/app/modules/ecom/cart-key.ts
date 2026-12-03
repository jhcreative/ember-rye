// The cart's storage key, alone in its own module (ECOM-FRESH-M3a).
//
// It lives here rather than in `cart-store.ts` so the module ENTRY can ask "is there a cart?"
// without importing the store — which would pull the whole cart into the chunk every page
// loads and defeat the lazy import (BP-3). One constant, two importers, no magic string in
// either.
export const CART_KEY = "tlr-cart:v1";
