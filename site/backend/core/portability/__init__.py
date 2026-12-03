"""Path P — moving a site's content to a NEWER Tailor (ADR-0053).

This package is deliberately NOT a backup. `scripts/backup.sh` covers Path R:
restoring *this* site, on *this* Tailor version, byte-identical, from a pg_dump.
A pg_dump encodes the old schema, so it is close to useless for the other job —
rebuilding a site on a Tailor whose tables, block types, and templates have moved.

So this package produces a canonical, version-stamped export that describes the
site's CONTENT rather than its storage, and an importer maps that forward into
whatever the current schema is.

Two rules that everything else follows from:

1. **Nothing is dropped silently.** An importer that cannot map something stops
   and names it. A lossy import reporting success is the failure this design
   exists to prevent (PQ-5, PP-8) — a site that comes back 95% correct, with the
   missing 5% discovered weeks later by the client, is worse than a loud failure.
2. **Identity is preserved.** Page ids, media ids, and tag ids survive the round
   trip, because media ids appear INSIDE `blocks` jsonb and in hero/thumbnail
   references. Reassigning ids would break every image on every page while every
   individual row still looked fine.
"""
