#!/usr/bin/env python
"""Populate `media.width`/`height` for rows that have none (MEDIA-DIM, BACKLOG-0111).

The startup lifespan already runs this on every boot, so a normal deploy needs nothing
from an operator. This exists for the case where you want it NOW — against a running
instance, without a restart — and want the counts on stdout rather than in a log:

    docker compose exec -T backend python -m scripts.backfill_media_dimensions

Idempotent: it selects only rows whose width IS NULL, so running it twice is a no-op the
second time, and running it against an already-backfilled instance prints zeroes.

Exit code is 0 whenever the pass COMPLETED, including when rows were left unknown —
missing bytes and undecodable files are real, reportable conditions, not failures of this
script. It exits 1 only if the pass itself could not run.
"""

from __future__ import annotations

import asyncio
import logging
import sys
from pathlib import Path

# Same guard, same reason as `dump_openapi.py`: run as a script, sys.path[0] is this
# `scripts/` directory and the backend root is not on the path, so `core.*` would not
# resolve. Prepending it makes `python scripts/backfill_media_dimensions.py` work
# identically to `python -m scripts.backfill_media_dimensions`.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core.bootstrap import backfill_media_dimensions
from core.config import get_settings
from core.db import async_session_factory


async def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    async with async_session_factory() as session:
        counts = await backfill_media_dimensions(session, get_settings())
        await session.commit()
    print(
        f"populated: {counts['populated']}  "
        f"missing bytes: {counts['missing']}  "
        f"undecodable: {counts['undecodable']}"
    )
    if counts["missing"] or counts["undecodable"]:
        print(
            "\nRows left with unknown dimensions render WITHOUT width/height attributes —\n"
            "today's markup exactly, never a guessed default. Re-upload the affected files\n"
            "to give them dimensions.",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
