"""Role-tier gate for raw-code content on a page write (SEC-01).

This module is security-critical. Per the pedagogical-comments standard, it
explains what each rule does, why it exists, and what it defends against.
Threat IDs reference docs/security/threat-model.md; decisions reference the ADRs.

----- The debt this pays -----

ADR-0005 (2026-05-05) chose render-time scoping for the three page buffers
(`html`/`js`/`scss`) under an explicit, WRITTEN trust assumption:

    "Admin-authored JS executes in the visitor's browser context. The trust
     posture is 'admin is trusted; this is wp-admin for one operator.'"
    — ADR-0005 §Consequences

It also deferred the security review of exactly that posture:

    "Orly is signing off on the security implications separately when CMS-03
     lands."  — ADR-0005 §Consequences / §Sign-off

That sign-off never happened. Meanwhile ADR-0026 (multi-user accounts) and
ADR-0027 (the four-tier hierarchy: agency/admin/editor/author) DELETED the
premise the trust posture rested on — there is no longer "one operator." The
buffers kept their single-operator trust model while the door grew three more
roles behind it. ADR-0005 §Consequences even names its own trigger condition:

    "If the page editor ever opens to non-admin users, scoping these becomes a
     real problem and this ADR is superseded."

ADR-0027 is that event. This module is the gate that should have landed with it.

----- The attack this closes -----

`routers/pages.py` gates create/update on `require_user` — ANY authenticated
role, `author` included (deliberately: ADR-0027 gives `author` CRUD on their own
pages, so a route-wide `require_editor` would wrongly exclude them from the one
thing they may do). But the request body carries `html`/`js`/`scss` verbatim into
the row, and the renderer then does:

    <script nonce={nonce} dangerouslySetInnerHTML={{ __html: iife }} />
    — templates/frontend-react/app/components/page-view.tsx

We hand author-supplied JavaScript OUR OWN CSP nonce. The CSP is otherwise
correct (`script-src 'self' 'nonce-{n}'`, no `unsafe-inline`) and therefore
completely irrelevant: a nonce defends against injected script that the SERVER
did not intend to run, and here the server intends it. The nonce is not a control
over content we ourselves bless.

Chain (T-E1, privilege escalation via stored XSS / T-T1):
  1. An `author` creates a code-mode page carrying a JS payload.
  2. An `admin`/`agency` previews it. Any authenticated role may preview any
     page — deliberate, ADR-0027, and an accepted risk (T-I8): draft preview is
     not the control here.
  3. The payload runs in the victim's session, on our origin, with our nonce, and
     calls `POST /api/users` (routers/users.py) to mint an account at a higher
     role, then drives the self-serve reset (ADR-0026) to an attacker inbox.
  → `author` → `editor`, or from an agency victim, `author` → `admin`.

Latent while an instance has 1–2 trusted users. The Blog feature — whose whole
purpose is inviting `author`-tier contributors — is the detonator.

----- The rule -----

Privilege is a property of the CONTENT PRESENTED, not of the route:

  | Surface                          | Required tier |
  |----------------------------------|---------------|
  | content_mode == 'code'           | editor        |
  | `html` buffer (non-empty)        | editor        |
  | `scss` buffer (non-empty)        | editor        |
  | `js` buffer (non-empty)          | AGENCY        |
  | a CodeBlock in `blocks[]`        | editor        |
  | a code SAMPLE in `blocks[]`      | none (author) |
  | CodeBlock.html / .scss           | editor        |
  | CodeBlock.js                     | AGENCY        |
  | feeds[].item_html                | editor        |
  | feeds[].item_css                 | editor        |
  | a CodeBlock at `hero_text.code`  | editor        |
  | hero_text.code.html / .scss      | editor        |
  | hero_text.code.js                | AGENCY        |

Orly's generalization of the rule (SEC-01a): **privilege attaches to the content
presented, not to the container it arrives in.** The same markup is the same
privilege whether it arrives as `html`, as `blocks[].html`, or as
`feeds[].item_html` — three containers, one rule. The tables below are keyed by
LOCATION for exactly that reason: a global name match would be wrong (the same
field name means different things in different containers) and a per-container
trust decision is how `feeds[]` got missed in the first cut.

`js` is agency-only because it is the buffer we nonce. `html`/`scss` are
editor-tier: raw HTML is a script-injection vector too (`<img onerror>`), but it
is NOT nonce-blessed, so the CSP actually bites there — a real, if thinner,
control. That difference in what the CSP can defend is the entire reason these
two tiers differ; it is not a guess about who is nicer.

CodeBlock is gated identically, per-field. Gating the `html` buffer while leaving
CodeBlock open would fix the front door and leave the window open — a CodeBlock
IS the page's Code mode, per block (ADR-0023 §Decision 2). Note the per-field
split: CodeBlock.js is agency-gated like the page's `js` buffer, NOT merely
editor-gated. An editor who could ship JS through a CodeBlock while being refused
the `js` buffer would make the agency tier decorative.

An `author` therefore gets Blocks mode only, with no CodeBlock — which is exactly
what the Blocks model is for (ADR-0023 §7: no HTML in the author model; every
field renders as escaped DOM text).

----- Why this is a router-level dependency, not a check in two handlers -----

Orly's standing rule: "A module/route must not be trusted to remember. If the
contract can be satisfied incorrectly and silently, the contract is wrong — fix
the type, not the docstring."

A check called from `create_page` and `update_page` is exactly the thing that
gets forgotten by the third handler someone writes. `enforce_content_privilege`
is attached to the APIRouter itself, so EVERY route on `/api/pages*` — including
ones that do not exist yet — is gated with no action required by their author.
Forgetting is not an available failure mode; you would have to actively remove
the router's `dependencies=[...]` to reopen this hole.

It reads the RAW request body rather than a parsed schema on purpose:

  1. `PageCreate` does not even declare `content_mode` — Pydantic silently drops
     it. A gate built on the parsed model could not see `content_mode='code'` on
     a POST at all. The raw payload sees what the client actually SENT.
  2. It cannot be disarmed by a schema change. Add a buffer to `PageUpdate` and
     forget to register it here, and the guard test in
     `tests/test_pages_content_privilege.py` fails — see `_FIELD_TIERS`.
  3. It is shape-agnostic, so one gate covers both PageCreate and PageUpdate
     without knowing which route it is standing in front of.

Reading the body here is free of side effects: Starlette caches `request.body()`
on the Request instance, so FastAPI's own body parse downstream reuses the same
bytes. The cost is one extra `json.loads` of an already-in-memory body.

----- What this module does NOT do -----

It does NOT sanitize. Nothing in this codebase sanitizes the page buffers, and
the threat model's claim of a Bleach pipeline for this surface does not describe
shipped code (Orly's C-2 — a separate finding, deliberately not fixed here).
This gate narrows WHO may write raw code to the tiers we have decided to trust
with it; it does not make raw code safe. An `editor` who writes hostile HTML, or
an `agency` who writes hostile JS, is still trusted-by-decision. That is the same
posture ADR-0005 chose, now applied to a defensible set of principals instead of
to "any authenticated user."
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final, get_args

from fastapi import Depends, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import (
    ROLES_AGENCY_TIER,
    ROLES_EDITOR_TIER,
    authenticated_claims_or_none,
)
from core.db import get_session
from core.errors import AppError
from schemas.blocks import CodeBlock
from schemas.text_blocks import CodeSampleBlock

_SESSION_DEP = Depends(get_session, scope="function")

# The methods that can carry content into a row. A GET/DELETE/HEAD/OPTIONS cannot
# present a buffer, so the gate is a no-op for them (and MUST be — the page read
# routes are public; touching claims there would break anonymous visitors).
_WRITE_METHODS: Final = frozenset({"POST", "PUT", "PATCH"})

# The `content_mode` value that means "the raw buffers are authoritative"
# (ADR-0023). Derived-checked against the schema's own Literal by the guard test,
# so renaming the mode cannot silently disarm this gate.
CODE_CONTENT_MODE: Final = "code"

# The CodeBlock discriminator value, read OUT OF THE SCHEMA rather than hardcoded.
# `CodeBlock.model_fields["type"].annotation` is `Literal["code"]`; get_args gives
# ("code",). This is deliberate: if someone renames the discriminator, this gate
# follows it automatically instead of silently matching nothing and letting every
# CodeBlock through ungated. Fix the type, not the docstring.
CODE_BLOCK_TYPE: Final[str] = get_args(CodeBlock.model_fields["type"].annotation)[0]

# BACKLOG-0417 AC-4 — the code SAMPLE's discriminator, read out of the schema the same way.
# A code sample is NOT a raw-code surface: every character renders escaped inside <pre><code>
# and nothing runs (schemas/text_blocks.py). It shipped editor-tier in v1.1.0 as a product call;
# John opened it to authors for v1.1.1 (2026-10-17: "open code sample to authors"). So it demands
# no tier at all: an author places one like a Blockquote. The discriminator stays named so the
# walk below can say WHY it skips the block, and so the CodeBlock check can never match it.
CODE_SAMPLE_BLOCK_TYPE: Final[str] = get_args(CodeSampleBlock.model_fields["type"].annotation)[0]

# ---- The privilege table ---------------------------------------------------
#
# ONE declaration of which raw-code fields demand which tier, for both the page
# buffers and CodeBlock (their names coincide, and that is not a coincidence — a
# CodeBlock is the page's Code mode per block). Kept as a single table, not
# scattered across field definitions, so a security reviewer can answer "what is
# agency-gated?" by reading one screen.
#
# `tests/test_pages_content_privilege.py` asserts every key here really exists on
# PageCreate/PageUpdate/CodeBlock — so a RENAME breaks the build loudly instead of
# quietly unhooking the gate from the field it was written to guard.
_FIELD_TIERS: Final[dict[str, frozenset[str]]] = {
    # Raw HTML → editor-tier. An injection vector (`<img onerror=...>`), but NOT
    # nonce-blessed, so the CSP is a real control over it.
    "html": ROLES_EDITOR_TIER,
    # Raw SCSS → editor-tier. Compiled and scope-prefixed at render; the injection
    # surface is thinner than HTML but it is still author-controlled code that
    # reaches the visitor.
    "scss": ROLES_EDITOR_TIER,
    # Raw JS → AGENCY ONLY. This is the buffer we hand our CSP nonce
    # (page-view.tsx:134). Nothing downstream constrains it; it runs with the
    # victim's session on our origin. The narrowest tier we have is the only
    # honest home for it.
    "js": ROLES_AGENCY_TIER,
}

# ---- The feed-binding template table (SEC-01a) ------------------------------
#
# `feeds[]` is the THIRD place author markup enters a page write, and the gate
# missed it in the first cut (Orly, SEC-01a — proven end-to-end as a real `author`
# principal, not theoretically). The fields live on `_FeedBindingBase`, so EVERY
# binding kind (rss / static / module) inherits them; a `MediaBlock` then
# references the binding by `feed_name` and is not a CodeBlock, so an `author`
# places it freely and the payload demanded nothing.
#
# Path to the visitor: renderItem emits the template verbatim (feed-template.ts —
# only the interpolated feed VALUES are escaped; the template itself is
# author-owned by design) → htmlParts → page-view.tsx:126
# `dangerouslySetInnerHTML`. `item_css` → page-view.tsx:125 `<style
# dangerouslySetInnerHTML>`.
#
# Both are editor-tier, matching the page's own html/scss — the same content,
# arriving in a different container. Neither is nonce-blessed, which is exactly why
# neither is agency: under `script-src 'self' 'nonce-{n}'` an `onerror=` in
# item_html does not fire, so the CSP is a real (if thin) control, the same
# reasoning that put `html` at editor rather than agency.
#
# `item_css` is NOT the lesser of the two: `style-src` carries `'unsafe-inline'` in
# both frontend variants, so this is live CSS injection — the attribute-selector +
# `background:url()` exfiltration class the threat model already models at T-T4 for
# `primary_color`, reachable by `author` until this table existed.
#
# These names are DISTINCT from _FIELD_TIERS above (item_html, not html) and are
# matched only inside a `feeds[]` element — a table keyed by location, not a global
# name match, because the same name means different things in different containers.
_FEED_FIELD_TIERS: Final[dict[str, frozenset[str]]] = {
    "item_html": ROLES_EDITOR_TIER,
    "item_css": ROLES_EDITOR_TIER,
}

# Human-readable tier names for the error message. The caller already knows their
# own role, so naming the required tier is honest help, not an enumeration leak
# (same reasoning as `require_agency`'s 403 — see core/auth.py).
_TIER_NAMES: Final[dict[frozenset[str], str]] = {
    ROLES_AGENCY_TIER: "agency",
    ROLES_EDITOR_TIER: "editor",
}


def _presents_content(value: Any) -> bool:
    """Does this payload value present raw code the caller must be entitled to?

    True for any non-empty string, and — deliberately — for any non-None value
    that is not a string at all. FAIL CLOSED: a client sending `js: 123` or
    `js: {...}` will be rejected by Pydantic downstream anyway, but this gate runs
    FIRST and must not be the thing that decides an odd type is harmless. The only
    values that demand nothing are None (field absent/null) and a string that is
    empty or pure whitespace.

    Whitespace-only counts as empty because the editor legitimately round-trips
    `""` for buffers in Blocks mode (editor.$slug.tsx sends `html: blocksMode ? ""
    : ...`), and a stray newline in that position is not an authoring act.
    """
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    return True


def content_demands(payload: Mapping[str, Any]) -> list[tuple[str, frozenset[str]]]:
    """The tiers this payload demands, as (human-readable field path, allowed roles).

    A PURE function over the raw request body — no DB, no claims, no request. That
    is what makes the truth table (AC-01.07) directly testable without standing up
    HTTP: the policy is separable from its enforcement.

    Returns every demand, not just the first, so a caller could report them all;
    the dependency below raises on the first unmet one, which is enough to stop
    the write and name a reason.
    """
    demands: list[tuple[str, frozenset[str]]] = []

    # Code mode itself is privileged, independent of whether the buffers are
    # populated on THIS request: asking for the raw-code surface is asking for a
    # surface `author` may not have. Catching it here is also the only way to see
    # it on a POST at all — `PageCreate` does not declare `content_mode`, so
    # Pydantic drops it before any handler could look (a silent-ignore that this
    # gate converts into an honest 403).
    if payload.get("content_mode") == CODE_CONTENT_MODE:
        demands.append(("content_mode='code'", ROLES_EDITOR_TIER))

    for field, roles in _FIELD_TIERS.items():
        if _presents_content(payload.get(field)):
            demands.append((field, roles))

    # Blocks mode re-opens raw HTML through CodeBlock (ADR-0023 §Decision 2), so
    # the same table applies inside the stack. Without this, "author gets Blocks
    # mode only" would be a rule that hands the author the exact capability the
    # buffers were just locked down for.
    blocks = payload.get("blocks")
    if isinstance(blocks, list):
        for index, block in enumerate(blocks):
            if not isinstance(block, Mapping):
                continue  # not a block shape; Pydantic will 422 it downstream
            if block.get("type") == CODE_SAMPLE_BLOCK_TYPE:
                # Author-tier since v1.1.1: its text is escaped and nothing runs, so neither its
                # presence nor any field demands a tier (John, 2026-10-17).
                continue
            if block.get("type") != CODE_BLOCK_TYPE:
                continue
            # The block's PRESENCE demands editor-tier even with empty buffers:
            # `author` gets Blocks mode with NO CodeBlock (Orly, SEC-01). Placing an
            # empty one is placing a raw-code surface they may not fill — reject the
            # placement rather than let it sit there as a half-capability.
            demands.append((f"blocks[{index}] (code block)", ROLES_EDITOR_TIER))
            for field, roles in _FIELD_TIERS.items():
                if _presents_content(block.get(field)):
                    demands.append((f"blocks[{index}].{field}", roles))

    # Feed bindings carry an author-owned item TEMPLATE (SEC-01a). Walked
    # structurally, exactly like blocks[] above — every element, every kind. There
    # is deliberately no `kind` filter here (unlike the CodeBlock `type` check):
    # item_html/item_css live on `_FeedBindingBase`, so rss/static/module all
    # inherit them, and filtering by kind would re-open the hole for whichever kind
    # someone adds next.
    #
    # Unlike a CodeBlock, a feed binding's PRESENCE is not privileged — a binding
    # with no template is just a data source, and an `author` may legitimately place
    # one and template it through the built-in default markup. Only the raw template
    # fields demand a tier.
    feeds = payload.get("feeds")
    if isinstance(feeds, list):
        for index, binding in enumerate(feeds):
            if not isinstance(binding, Mapping):
                continue  # not a binding shape; Pydantic will 422 it downstream
            for field, roles in _FEED_FIELD_TIERS.items():
                if _presents_content(binding.get(field)):
                    demands.append((f"feeds[{index}].{field}", roles))

    # The Hero Text composition carries an optional CodeBlock (HERO-02) — the FOURTH
    # container author markup can enter a page write through, after the buffers,
    # blocks[], and feeds[]. Same content, same privilege (SEC-01a).
    #
    # It reaches the visitor by the same three paths the buffers do: `html` is
    # concatenated into the trusted hero body string, `scss` is compiled and scoped,
    # and `js` is IIFE-wrapped and handed THE PAGE'S CSP NONCE at render — so an
    # ungated hero code slot would be the ADR-0005 escalation chain reopened at a new
    # door, with `author` able to mint a higher-role account off an admin preview.
    #
    # `hero_text.code` is a real CodeBlock, so it reuses _FIELD_TIERS unchanged (the
    # per-field split matters: .js is AGENCY, not merely editor) AND inherits the
    # presence rule — placing an empty code slot is claiming a raw-code surface, which
    # an `author` may not do. Deliberately NOT gated on `hero_layout`: privilege
    # attaches to the content presented, and a payload can carry hero code under any
    # layout value (or omit the layout entirely, leaving the stored one in force).
    hero_text = payload.get("hero_text")
    if isinstance(hero_text, Mapping):
        code = hero_text.get("code")
        if isinstance(code, Mapping):
            demands.append(("hero_text.code (code block)", ROLES_EDITOR_TIER))
            for field, roles in _FIELD_TIERS.items():
                if _presents_content(code.get(field)):
                    demands.append((f"hero_text.code.{field}", roles))

    return demands


def unmet_demand(
    payload: Mapping[str, Any], role: str | None
) -> tuple[str, frozenset[str]] | None:
    """The first demand `role` does not satisfy, or None if the payload is allowed.

    Split out from the dependency so the truth table (AC-01.07) can assert the
    policy across role × content_mode × buffer as a pure decision, with no HTTP,
    no DB, and no fixtures in the way.
    """
    for field, roles in content_demands(payload):
        if role not in roles:
            return (field, roles)
    return None


async def _json_object_or_none(request: Request) -> Mapping[str, Any] | None:
    """The request body as a JSON object, or None if it isn't one.

    Non-JSON (multipart uploads), empty bodies, and JSON that isn't an object all
    resolve to None → the gate stands down and the route's own validation handles
    it. That is safe here because a payload we cannot parse as an object cannot
    carry a named buffer into `Page(...)` either — the same parse has to succeed
    for the write to happen at all.

    `request.json()` caches its result on the Request instance (Starlette's
    `_json`), and FastAPI's `get_request_handler` calls the SAME `request.json()`
    downstream — so the body is parsed exactly once per request and this gate reuses
    the framework's own cache rather than paying a second `json.loads` (Cesar,
    SEC-01 review). This caching is load-bearing in the other direction too: without
    it, reading the body here would consume the stream out from under FastAPI's
    parsing and break every write this router serves.

    On a malformed body `request.json()` raises `JSONDecodeError` (a `ValueError`)
    and does NOT set `_json`, so there is no poisoned cache for the downstream
    parse to trip over — it re-raises identically and FastAPI emits its own 422.
    """
    try:
        parsed = await request.json()
    except ValueError:
        return None
    return parsed if isinstance(parsed, Mapping) else None


async def enforce_content_privilege(
    request: Request,
    session: AsyncSession = _SESSION_DEP,
) -> None:
    """Router-level dependency — 403 if the body presents raw code above the caller's tier.

    Attach to the APIRouter (`APIRouter(dependencies=[...])`), never to individual
    routes: the whole point is that a future handler on this router inherits the
    gate without its author knowing this module exists (Orly's "must not be trusted
    to remember").

    What it does: on a write method, parses the raw body, computes what tier the
    presented content demands, and 403s the request before the handler runs if the
    caller's role does not meet it.

    Why 403 and not a silent strip: PQ-5. Accepting `js: "<payload>"` with a 200
    and quietly dropping it would tell the client its code was saved when it was
    not — a lie in the response, and one that hides an attack in progress from
    logs. An honest refusal names the field and the tier it needs.

    Why anonymous callers fall THROUGH rather than 403: `require_user` on the
    route is what owes an unauthenticated caller a uniform 401 (T-I5/T-S1 — the
    401 shape is identical across every failure mode on purpose). If this gate
    403'd them first it would leak "your body was interesting" to an attacker who
    has not even authenticated, and split the 401 contract in two. Claims are
    resolved with the NON-RAISING `authenticated_claims_or_none` for the same
    reason — a raising dependency here would 401 the public GET routes that share
    this router and take the whole public site down.

    What breaks if removed: every role — `author` included — can write the `js`
    buffer, and the render path hands it our CSP nonce. That is T-E1 (privilege
    escalation) through a stored payload, against any admin/agency who previews
    the page. See this module's header for the full chain.
    """
    if request.method not in _WRITE_METHODS:
        return
    payload = await _json_object_or_none(request)
    if payload is None:
        return
    # Compute demands BEFORE resolving claims: the overwhelmingly common write
    # presents no raw code at all (a Blocks-mode autosave sends empty buffers), and
    # that path should not pay a session-store lookup it doesn't need.
    if not content_demands(payload):
        return
    claims = await authenticated_claims_or_none(request, session)
    if claims is None:
        # Unauthenticated. Stand down and let the route's `require_user` issue the
        # canonical 401 — see the docstring above for why this is not our 403.
        return
    unmet = unmet_demand(payload, claims.get("role"))
    if unmet is None:
        return
    field, roles = unmet
    tier = _TIER_NAMES.get(roles, "a higher")
    raise AppError(
        "CONTENT_PRIVILEGE",
        status=status.HTTP_403_FORBIDDEN,
        # Per-call override — the registry cannot know WHICH field tripped, and a
        # generic "no" would leave the operator guessing which of four surfaces to
        # remove. The sanctioned override case (core/errors.py docstring).
        message=(
            f"Writing '{field}' requires the {tier} role. Raw code on a page is "
            f"limited to {tier}-tier accounts and above."
        ),
    )


__all__ = [
    "CODE_BLOCK_TYPE",
    "CODE_SAMPLE_BLOCK_TYPE",
    "CODE_CONTENT_MODE",
    "content_demands",
    "enforce_content_privilege",
    "unmet_demand",
]
