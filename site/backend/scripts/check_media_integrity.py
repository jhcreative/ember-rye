#!/usr/bin/env python
"""Fail loudly if any `media` row names bytes that are not there (BACKLOG-0118).

    docker compose exec -T backend python -m scripts.check_media_integrity

Exit 0 when the library is consistent (including when it is empty — an instance with no
uploads is not a broken one). Exit 1 when any row is orphaned, naming each one.

`tools/clienttest/spinup.sh` runs this after the stack is healthy, so a slug whose DB
survived a `down -v` is caught in seconds rather than after a 25-minute Tier 3 run that
fails for reasons unrelated to the diff being gated. See `core.media_integrity` for the
measurement that made this worth a check.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

# Same guard, same reason, as `backfill_media_dimensions.py`: run as a script, sys.path[0]
# is this `scripts/` directory and the backend root is not on the path, so `core.*` would
# not resolve.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import func, select

from core.db import async_session_factory
from core.media_integrity import find_media_missing_bytes
from core.storage import get_storage
from models.media import Media


async def main() -> int:
    async with async_session_factory() as session:
        missing = await find_media_missing_bytes(session, get_storage())
        total = (await session.execute(select(func.count()).select_from(Media))).scalar_one()

    if not missing:
        # The count is on the line because `spinup.sh` reads it BEFORE its own teardown
        # (BACKLOG-0144): a slug whose DB already holds media rows must not have its
        # media volume wiped out from under them.
        print(f"media integrity: every media row has its bytes ({total} rows)")
        return 0

    print(
        f"media integrity: {len(missing)} of {total} row(s) name bytes that are not there:",
        file=sys.stderr,
    )
    for descriptor in missing:
        print(f"  {descriptor}", file=sys.stderr)
    print(
        "\nThis instance is NOT cold. Its database survived a teardown that wiped the media\n"
        "volume, so every one of those rows 404s on any surface that renders the media\n"
        "library — and a large share of the e2e suite asserts an empty console. Measuring\n"
        "anything here will produce failures that have nothing to do with your diff and that\n"
        "look deterministic (BACKLOG-0118).\n\n"
        "  To start genuinely cold, remove this slug's persisted database directory:\n"
        "    rm -rf \"${LOCAL_DB_DATA_DIR:-$HOME/.tailor-local-db}/<slug>\"\n"
        "  then re-run spinup.sh for that slug.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
