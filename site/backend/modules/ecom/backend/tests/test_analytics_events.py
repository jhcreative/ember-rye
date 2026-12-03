"""BACKLOG-0283b — importing the shop registers its two browser-only funnel events (ADR-0107)."""

from __future__ import annotations

import importlib

from core.analytics_events import accepted_events, check_event

# Importing the module's router is what registers its events, exactly as the app does.
importlib.import_module("modules.ecom.backend.router")


def test_the_shop_declares_cart_add_and_checkout_start() -> None:
    events = accepted_events()
    assert events["ecom.cart_add"] == {"slug": "slug"}
    assert events["ecom.checkout_start"] == {}


def test_cart_add_carries_a_slug_and_nothing_else() -> None:
    assert check_event("ecom.cart_add", {"slug": "hemp-balm"}) == {"slug": "hemp-balm"}
    assert check_event("ecom.checkout_start", None) is None
