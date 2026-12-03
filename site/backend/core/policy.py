"""Content policy enforcement — agent vs human authoring rules.

The third security-critical file. Where auth.py answers "who is this?" and
keys.py answers "is this key valid?", policy.py answers "given who you are,
what may you do to this content right now?"

----- Why this lives outside the route handler -----

The route handler's job is to coordinate request → service → response. It
must not also be the place where the agent-vs-human authorization rule lives.
Two reasons:

1. Mechanical enforcement, not advisory. If apply_policy is a separate,
   dependency-injected concern, it is impossible to ship a route that forgot
   to consult it — Cesar's review and Jen's truth-table tests both gate on
   "every mutating route runs apply_policy." If the rule were inline, every
   route would re-implement it (PQ-4 violation) and the next route would
   forget a clause (T-E1, T-E2 risk).

2. Round 6 verification surface. Jen's parametrized truth-table walks every
   cell of (actor × scope × content_type × policy). That works because the
   policy decision is a pure function of those four inputs, exposed as a
   function — not buried inside a request body.

----- What policy enforces -----

The Tailor model: agents may write, but they cannot publish unless the
content policy for the type explicitly allows it. The default policy for
every type is `agent_can_publish=False` — agent submissions land as `draft`
regardless of what the agent set in the request body. A human reviewer
publishes from /workbench.

This is the agent-trust ceiling. It is set at the policy layer, not at the
agent's discretion. An agent with publish scope on its API key still gets
its publish overridden by policy if the type forbids agent-published content.

----- Threat coverage -----

T-E1 (RBAC bypass) — apply_policy is the server-side gatekeeper. If a client
account or compromised agent tries to publish content the policy forbids, the
status is mechanically forced back to `draft` before the DB write.

T-E2 (agent gains publish scope) — even if scope check is wrong (or the key's
scopes were misconfigured), the policy layer catches it. Defense in depth.

T-T2 (malicious block content) — orthogonal; that's the Pydantic
discriminated-union validators in schemas/blocks/. apply_policy operates on
already-validated content.

S1-04 ships this as a STUB. Comments fix the contract; implementation S2.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from core.actor import Actor

ContentStatus = Literal["draft", "published", "archived"]


@dataclass(frozen=True, slots=True)
class ContentPolicy:
    """The policy for one content type, loaded from the content_policies table.

    `agent_can_publish=False` is the default for every type at v1. Operators
    flip it on per-type via /ops, and the flip is auditable.
    """

    content_type: str
    agent_can_publish: bool = False
    agent_can_archive: bool = False


def apply_policy(
    requested_status: ContentStatus,
    actor: Actor,
    policy: ContentPolicy,
) -> ContentStatus:
    """Return the effective status given who's asking and what the policy says.

    What this does: takes the status the actor REQUESTED, the actor itself,
    and the policy for the content type, and returns the status the system
    will actually persist. For humans, the returned status equals the
    requested status (humans drive their own workflow). For agents, the
    return value is mechanically clamped — `published` becomes `draft` if
    `agent_can_publish=False`; `archived` becomes `draft` if
    `agent_can_archive=False`.

    Why this exists / what threat it preserves:
      - T-E1 / T-E2 — the gatekeeper that forces agent submissions into the
        human-review pipeline regardless of what the agent claimed.
      - PQ-5 (honest systems) — the API does NOT 200-OK with a published
        status when policy actually downgraded the request. Callers can read
        the response body to see the effective status; the route should also
        return a JSON note `{"policy_applied": "..."}` when downgrade happened
        so agents can react.

    What would break if removed/weakened:
      - If apply_policy is bypassed, an agent with publish scope publishes
        directly to live — no human in the loop. For brochure sites with
        clients trusting JHC to vet AI-authored content, that is a trust
        failure of the platform's core promise.
      - If the rule is "advisory" (logged but not enforced), the DB ends up
        in a state policy was supposed to prevent. Postgres CHECK constraints
        cannot model this — it's actor-dependent — so the application layer
        is the sole authority. That makes apply_policy a load-bearing
        function. It must not be optional.

    Non-obvious constraints:
      - apply_policy must be called BEFORE the DB write, in the route or
        service layer, with the actor and policy already loaded. It is a
        pure function — no DB access, no side effects — which is what makes
        Round 6's truth-table tests possible.
      - The policy lookup itself (get_content_policy) is the route's
        responsibility; this function takes an already-loaded ContentPolicy.
    """
    raise NotImplementedError("Implemented in S2.")
