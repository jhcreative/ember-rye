"""Ecom module API — /api/modules/ecom/* (ADR-0058; M2b read, M2d write).

  GET    /sellables/{page_id}   — public single sellable read (published; drafts only
                                  under `?preview=1` AND a valid session cookie)
  PUT    /sellables/{page_id}   — editor upsert of the commerce extension
  DELETE /sellables/{page_id}   — editor removal of the commerce extension (the PAGE
                                  survives — it reverts to a plain child page)

The cart/checkout and the transaction log are M3; payment is M4. The write path
validates through the SAME discriminated union the read is built on
(`schemas.SellableExtIn`), so the honest-empty invariant — a service carrying a
physical field, a physical missing its inventory — is a 422 before any DB write.

Module-isolation direction: this module READS core (`models.Page`) — the sanctioned
direction, exactly as Providers reads core Media/Tag. Core never imports the module.
The join happens HERE, in the module's own read: it loads the core page (for the
draft/published lifecycle gate) and the module's own `sellable_ext` row, and returns
the composed result. Price parity holds because every downstream surface — the page
body, the Offer JSON-LD — consumes THIS one response's server-formatted price.

Within-module imports are relative (`.models`, `.schemas`); core imports are absolute
(`core.*`, `models`) so the module is portable to whatever package path the scaffold
vendors it under.

BACKLOG-0233: the endpoints live in `routes/`, one file per surface, moved there verbatim.
This module is still the mount point (`module.json`: `backend.router:router`) and assembles
them IN THE ORIGINAL ORDER — route registration order is part of the API's contract, so it is
written down here, once, rather than left to whichever order the files import each other.
"""

from __future__ import annotations

from fastapi import APIRouter

from core.analytics_events import register_module_event

from . import feeds as _feeds  # noqa: F401 — the import registers the feed providers (M10)
from . import orders
from .routes import (
    analytics,
    checkout,
    checkout_terms,
    commerce_words,
    coupon_admin,
    demo_purge,
    hold_release,
    inpage_payment,
    order_admin,
    order_export,
    payment,
    payment_evidence,
    sellables,
    shipping_tiers,
    shop_index,
    storefront,
    tax_config,
)
from .routes._common import _hash_token

# BACKLOG-0283b / ADR-0107 — the shop's two browser-only funnel steps, accepted on the public
# beacon. The cart lives in the browser (cart-store.ts), so "added to cart" and "went to
# checkout" leave no server trace unless the page says so. Registered here, at the module's
# import, the way the feed providers are; core never names the shop.
register_module_event("ecom", "cart_add", {"slug": "slug"})
register_module_event("ecom", "checkout_start", {})

router = APIRouter(prefix="/api/modules/ecom", tags=["ecom"])
for _surface in (
    sellables,
    checkout,
    commerce_words,
    payment,
    checkout_terms,  # BACKLOG-0588: moved from inpage_payment, registered where it was
    inpage_payment,
    hold_release,  # BACKLOG-0369: appended after the payment routes; a new path, no collision
    payment_evidence,
    tax_config,
    shipping_tiers,
    coupon_admin,
    # BACKLOG-0323: before order_admin, or `/orders/shipping.csv` is read as `/orders/{order_id}`.
    order_export,
    order_admin,
    storefront,
    shop_index,  # BACKLOG-0448: the storefront's windowed index, `/index`
    analytics,
    demo_purge,  # BACKLOG-0576: a new path, refused on every shop but a demo
):
    router.include_router(_surface.router)

# What other code reaches through this module: the mount (`router`), the orders module the order
# tests patch, and the token hash the checkout tests assert against.
__all__ = ["_hash_token", "orders", "router"]
