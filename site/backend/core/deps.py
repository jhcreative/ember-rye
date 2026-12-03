"""FastAPI dependency factories.

Stubs for S1-04. Each function exists with its real signature so route code
can import the names; the bodies raise NotImplementedError until S2.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from core.actor import Actor


# Re-exported for convenience — routers do `from core.deps import get_db, ...`.
async def get_db() -> object:
    """Yield an async SQLAlchemy session. Real impl in core/db.py (S2)."""
    raise NotImplementedError("Implemented in S2.")


async def get_current_actor() -> Actor:
    """Resolve the request principal. Real impl in core/actor.py (S2)."""
    raise NotImplementedError("Implemented in S2.")


def require_scope(scope: str) -> Callable[..., Awaitable[Actor]]:
    """Dependency factory — returns a dependency that 403s if `scope` missing.

    Used by route handlers that mutate content:
        actor: Actor = Depends(require_scope("write"))

    The factory pattern is what lets us declare the required scope at the
    route definition site. The check itself is mechanical — see policy.py
    pedagogical comments for why this is enforced server-side and not in the
    route body (T-E1 / T-E2).
    """
    raise NotImplementedError("Implemented in S2 once Actor.scopes is populated.")


def require_role(role: str) -> Callable[..., Awaitable[Actor]]:
    """Dependency factory — returns a dependency that 403s if `role` mismatched.

    `/ops` routes use require_role("agency"). T-E1 mitigation lives here:
    the check runs server-side, before any route body, on the verified role
    claim from the JWT.
    """
    raise NotImplementedError("Implemented in S2.")
