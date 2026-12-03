"""Every APIRoute an app or router registers, however deeply routers are included.

FastAPI 0.141 keeps an included router behind an `_IncludedRouter` wrapper whose routes live on
`original_router`, so a flat `.routes` scan sees none of them. A structural test that scans flat
therefore passes having checked NOTHING — which is how BACKLOG-0233's split of the ecom router
briefly left the SAQ-A "no route accepts card data" assertion vacuous. Walk with this, and assert
that the walk found what it was meant to find.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from typing import Any

from fastapi.routing import APIRoute


def api_routes(routes: Iterable[Any]) -> Iterator[APIRoute]:
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        elif hasattr(route, "original_router"):
            yield from api_routes(route.original_router.routes)
