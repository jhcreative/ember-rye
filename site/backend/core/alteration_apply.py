"""When is an alteration APPLIED? One definition, and the only writer after an import.

BACKLOG-0050. `applied_at` had exactly one writer in the whole product — the scaffold seed in
`core/build_alterations.py` — and nothing stamped it after an import. `ensure_*` seeds are
correctly insert-if-absent, so an imported row kept `applied_at IS NULL` forever, and

    verified = not missing and not changed and not unapplied

returned **false on a rebuild that carried everything perfectly**: the check
`rebuild-and-cutover.md` §3a tells the operator to run first, failing on the happy path. A gate
that cannot pass is the same defect shape as a gate that cannot fail (BACKLOG-0024, 0040, 0047),
and it teaches its reader to click past it faster.

## The ambiguity that caused it

"Applied" was used with two meanings by two correct-looking pieces of code:

  `round-trip.sh:385`   *this instance re-emitted the artifact* — asserted NULL, and DIED if
                        anything stamped it, calling a stamp "an unearned claim of success"
  `routers/alterations` *this instance is rendering from it* — failed when NULL

Both shipped, both green, because `round-trip.sh` never called `/verify`.

## The definition this module settles on

**An alteration is applied when this instance's rendering actually derives from it.** Not "we
received it", which is what `authored_at` already records, and not "we ran an import", which is
a claim about the operation rather than the result.

That resolves per scope, and the two answers differ because the mechanisms differ:

  **site** — unconditional once the row is here. The payload IS the artifact: `site_layer`
             serves `payload.css`/`payload.js` straight off this row and the renderer emits it.
             There is no separate application step that could have failed.

  **build** — applied iff this instance's OWN `build_record/` fingerprints match the row's.
             The scaffold, not the import, is what applied a build alteration: `build-args.mjs`
             derives the rebuild's flags from the export, the emitters write the SCSS, and the
             row is the record of it. Equal fingerprints mean the tree really is running these
             values. Unequal means something was substituted — a withdrawn typeface, the
             realistic ADR-0075 case — and the row correctly stays NULL.

`round-trip.sh`'s stated reason was factually wrong for the rebuild path, and that is worth
recording rather than quietly fixing: it said "nothing has re-emitted this instance's SCSS from
them". `build-args.mjs` is precisely the thing that did.

## Why this is not the unconditional stamp the importer warned against

`importer.py` was right that `applied_at = now()` on every import would convert every import
into a claimed success (PQ-5). This does not do that. Every stamp here is a **checked** claim:
build scope is stamped only on a fingerprint match against the local tree, and site scope only
because the row is literally what the renderer serves. The ADR-0075 warn case survives — and
becomes *detectable* for the first time, because it is no longer indistinguishable from the
100% of rows that were NULL for no reason.

## Idempotent, and only ever NULL → a timestamp

It touches nothing that already has an `applied_at`. Re-running is a no-op, which is what lets
it be called from two places without them having to know about each other.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import fingerprint
from core.build_alterations import BUILD_RECORD_KEYS, read_build_record
from models import Alteration


def _build_row_applies(row: Alteration, record: dict[str, object]) -> bool:
    """Does this instance's build record prove it is running what the row describes?

    Both sides are fingerprinted FRESH — `fingerprint(row.payload)`, not the stored
    `row.fingerprint`. The stored value was computed when the row was seeded, possibly by an
    older Tailor under an older `PROVENANCE_KEYS`, and comparing a freshly-computed digest to a
    stored one would answer "were these computed by the same version" as much as "are these the
    same thing". Comparing two fresh digests asks only the second, which is the question.

    It costs one extra sha256 over a payload of a few hundred bytes, on a path that runs once
    per import. `row.fingerprint` remains what TRAVELS and what `verify` compares between two
    instances — that is a different question and it is right to answer it from the stored value.
    """
    name = BUILD_RECORD_KEYS.get(row.key)
    if name is None:
        # A build row this Tailor has no emitter for — an export from a newer version, say.
        # Not applied, and the ledger saying so is the honest answer rather than a guess.
        return False
    payload = record.get(name)
    return payload is not None and fingerprint(payload) == fingerprint(row.payload)


async def stamp_applied_alterations(
    session: AsyncSession, build_dir: Path | None = None
) -> dict[str, list[str]]:
    """Stamp `applied_at` on every unapplied alteration this instance is actually running.

    Called from two places, deliberately, and it is idempotent so they need not coordinate:

      1. the end of an import — so a cutover leaves a truthful state without a restart, which
         matters because the operator runs `verify` immediately afterwards;
      2. the boot seeds — so an instance imported into while down, or restored from a database
         dump, corrects itself rather than reporting a permanent false failure.

    Returns the keys stamped and the keys deliberately left, so callers can PRINT the second
    list. An alteration that arrived and could not be applied is exactly what ADR-0075 promised
    the operator would be told about, and a silent NULL is how that promise gets broken.

    **Flushes; does not commit.** The caller owns the transaction.
    """
    rows = (
        (await session.execute(select(Alteration).where(Alteration.applied_at.is_(None))))
        .scalars()
        .all()
    )
    if not rows:
        return {"applied": [], "unapplied": []}

    # Read once, not per row: on a rebuild every build row asks the same question of the same
    # three files.
    record = read_build_record(build_dir) if any(r.scope == "build" for r in rows) else {}

    now = datetime.now(UTC)
    applied: list[str] = []
    unapplied: list[str] = []
    for row in rows:
        if row.scope == "site":
            decided = True
        elif row.scope == "build":
            decided = _build_row_applies(row, record)
        else:
            # `page` is in the CHECK but nothing writes it yet — page-scope authoring lives in
            # `pages.html/scss/js`. Claiming it applied would be inventing a fact about a
            # mechanism that does not exist.
            decided = False

        if decided:
            row.applied_at = now
            applied.append(row.key)
        else:
            unapplied.append(row.key)

    # FLUSH, never commit. The importer calls this as its last act inside a transaction it
    # owns and commits itself; committing here would end that transaction early and make a
    # failure after this point leave a half-written import behind. The boot caller commits
    # explicitly for the same reason — whoever owns the transaction closes it.
    if applied:
        await session.flush()
    return {"applied": sorted(applied), "unapplied": sorted(unapplied)}
