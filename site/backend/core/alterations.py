"""Alterations — the fingerprint, and the columns that travel (ALT-00, ALT-01, ALT-04).

An *alteration* is a customer-specific modification of the house cut. This module owns the
two definitions everything else depends on: what an alteration's FINGERPRINT is, and which of
its columns are CONTENT that travels versus LOCAL STATE that does not.

## The fingerprint, and why it must not drift

Verification (ALT-04) compares `key` + `authored_at` + `fingerprint` between the source and
the rebuilt instance. Two instances agreeing that an alteration named `squared-cards` exists
proves almost nothing; agreeing on its fingerprint proves they carry the same one.

**Stability across Tailor versions is a hard requirement, not a nice-to-have** (Cesar,
ADR-0075 risks). If canonicalisation changes, every rebuild onto a newer Tailor reports false
mismatches on alterations that arrived perfectly — and a verify step that cries wolf is
BACKLOG-0047 one week later: an instrument its reader learns to ignore.

That requirement is why this reuses `core.portability.canonical.canon` rather than defining
its own normalisation. `canon` is already the shared definition of "the same content" for the
whole export — UUIDs lowercased, datetimes to UTC-Z, dict keys sorted, list order preserved
because order is content. A second normalisation here would be a second chance to disagree
with it, and the disagreement would surface as a verify failure pointing at the wrong file.

`separators` is pinned explicitly. `json.dumps`' default inserts a space after `:` and `,`;
that is a formatting choice, and a fingerprint must not depend on one. Pinning it means the
digest is a function of the CONTENT alone.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from core.portability.canonical import canon

# Columns that TRAVEL. `applied_at` is deliberately absent — it is this instance's record of
# when IT applied the alteration, so carrying it would overwrite the target's own truth with
# the source's. `id`, `created_at` and `updated_at` are local bookkeeping for the same reason.
#
# `authored_at` IS here, and it is the reason the list is hand-written rather than reflected:
# it must arrive byte-exact, and reflection would happily start carrying `applied_at` the day
# somebody reorders the model.
ALTERATION_COLUMNS = [
    "key",
    "label",
    "scope",
    "summary",
    "authored_at",
    "fingerprint",
    "payload",
    "origin",
]

# Columns the RECEIVING instance owns. Named as the complement of the above so the two lists
# cannot silently overlap — an import that set both would be carrying the source's opinion
# about the target's state.
LOCAL_ALTERATION_COLUMNS = ["id", "applied_at", "created_at", "updated_at"]


# Payload keys that record WHERE a value came from rather than WHAT it renders. They stay in
# the payload — the ledger should show them — and are excluded from the fingerprint.
#
# This is not tidiness; without it verify is noise, which is the exact risk ADR-0075 names:
#
#   `tailorSha`  changes on EVERY rebuild onto a newer Tailor, which is the normal case. Left
#                in, the site-build row would mismatch on every rebuild that was otherwise
#                perfect, and an instrument that cries wolf is one its reader stops reading
#                (BACKLOG-0047, one week old).
#   `source`     is "definitions/taste/compact.json" on a scaffolded site and "bespoke file —
#                taste.json" on a rebuild derived from the export, because `build-args.mjs`
#                replays resolved VALUES through --taste-file (ALT-00 D2). Measured, not
#                predicted: a rebuild reproduced compact.json's tokens byte-for-byte and
#                differed only in this string.
#   `label`      is the taste set's human-readable NAME, and it is the third of these. Found
#                by applying the rule rather than by a failing run, because the run that would
#                catch it does not exist: presets carry `name` inside their values so a preset
#                round-trips its label by accident, and only a `--taste-file` client — the
#                bespoke-per-client path ALT-00 D1 puts IN SCOPE — diverges. Measured:
#                a bespoke file with no `name` key yields `label: "acme-taste"` on the source
#                and `label: "house"` on the rebuild (emit-taste falls back to the basename of
#                the temp file `build-args.mjs` writes), while `values` is byte-identical.
#                Different fingerprint, same rendering. Nothing in the product reads `label`.
#   `pair`       is the CURATED PAIRING NAME the operator picked, and it is the fonts twin of
#                `source` — same cause, same shape, missed because nothing compared a build
#                record to its row until BACKLOG-0050. `build-args.mjs` replays type as
#                `--display-font`/`--body-font`, never as `--font-pair`, so a rebuild records
#                `pair: null` where the source recorded `"editorial"` while EVERY rendering
#                field — display family and cuts, body family and cuts, utility, substitutions
#                — is byte-identical. Measured on a real round trip: with `pair` in the
#                fingerprint, `type-pair` came back carried-not-applied on a tree that was
#                rendering exactly the right faces, so `verify` refused a faithful rebuild.
#
# The rule the list encodes: the fingerprint answers *is the site rendering the same thing*,
# not *did it get there the same way*.
#
# CHANGING THIS SET IS A BREAKING CHANGE once instances exist. Stored fingerprints are computed
# at seed time, so a new exclusion silently re-defines what every existing row means. It is free
# TODAY only because the `alterations` table has never shipped — nothing in the world holds a
# fingerprint under the old rule. After the Alterations release, an addition here needs a
# migration that recomputes, and an ADR.
#
# THREE OF THESE ARE THE SAME MISTAKE (`source`, `pair`, `label`) and that is a finding, not a
# coincidence: every emitter records BOTH the answer and how the operator asked for it, in one
# flat object, and only the answer decides what renders. The structural fix is for emitters to
# mark provenance at the point they write it, rather than for this set to keep growing by one
# string per painful discovery. Not taken now — see ADR-0078 — because the set freezes at the
# first shipped alteration and getting it RIGHT is worth more today than getting it tidy.
# `source_dir` (v0.9.78, BACKLOG-0126) is WHERE a face was vendored from — an absolute path on
# the building machine — and never what renders. Left in the fingerprint it made the type-pair
# row imported from a v0.9.77 export read NOT APPLIED on the first v0.9.78 rebuild
# (rsb-978, 2026-09-16), and would have made every box rebuild disagree with every laptop
# build of the same faces. Added here, not stripped at the emitter: the record is right to
# say where the face came from; the ledger is right not to care.
PROVENANCE_KEYS = frozenset({"source", "tailorSha", "pair", "label", "source_dir"})


def _semantic(payload: Any) -> Any:
    """The part of a payload that decides what the site renders. Recurses into containers."""
    if isinstance(payload, dict):
        return {k: _semantic(v) for k, v in payload.items() if k not in PROVENANCE_KEYS}
    if isinstance(payload, list):
        return [_semantic(v) for v in payload]
    return payload


def fingerprint(payload: Any) -> str:
    """sha256 over an alteration's canonical, SEMANTIC payload.

    Deterministic for equal content and independent of key order, whitespace, UUID case,
    timezone representation, and provenance. See the module docstring for why the first set of
    insensitivities is exactly the set `canon` already defines, and `PROVENANCE_KEYS` for why
    the last one has to be there at all.
    """
    canonical = json.dumps(
        canon(_semantic(payload)),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def manifest_entry(row: Any) -> dict[str, str]:
    """The three travelling fields, for the comparison artifact (ALT-04 AC-6).

    NOT `applied_at`, which is expected to differ between two instances, and not
    `label`/`summary`, which an operator may legitimately have reworded. A diff that flags
    expected differences is a diff nobody reads.
    """
    return {
        "key": row.key,
        "authored_at": canon(row.authored_at),
        "fingerprint": row.fingerprint,
    }
