"""Actor — the unified principal type seen by route handlers.

Per platform spec §8.2, every authenticated request resolves to a single
`Actor` regardless of credential type (JWT cookie or API key). Route handlers
never branch on auth method; that's the whole point of the abstraction.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

AuthMethod = Literal["jwt", "api_key"]
ActorType = Literal["human", "agent"]
Role = Literal["agency", "client", "admin", "editor", "viewer"]


@dataclass(frozen=True, slots=True)
class Actor:
    """The verified principal behind a request.

    `id` is the user UUID for humans or the api_key UUID for agents.
    `scopes` is meaningful for agents (write/publish/etc.); humans get the
    full scope set implied by their role.
    """

    id: str
    actor_type: ActorType
    role: Role
    auth_method: AuthMethod
    scopes: frozenset[str] = field(default_factory=frozenset)


async def get_current_actor() -> Actor:
    """FastAPI dependency — resolves the request to an Actor or raises 401.

    Stub for S1-04. Real flow (S2):
      1. Try JWT cookie — call core.auth.decode_jwt; on success build a human Actor.
      2. Else try X-API-Key header — call core.keys.verify_api_key; on success build an agent Actor.
      3. Else raise HTTPException(401).
    """
    raise NotImplementedError("Implemented in S2 with auth.py and keys.py.")
