#!/usr/bin/env python
"""Strip camera metadata from every original in this site's library and its icon set (0514, 0525).

DRY RUN BY DEFAULT. It reads every original and prints what it would change; nothing is
written until you pass --apply:

    docker compose exec -T backend python -m scripts.strip_media_metadata           # report
    docker compose exec -T backend python -m scripts.strip_media_metadata --apply   # write

Running --apply on a live site is John's go (OPS-5). Take a backup first (scripts/backup.sh):
each changed original moves to a fresh key and the old file is deleted with its renditions.

The site's current header mark and uploaded .ico are in the same pass (BACKLOG-0525): each
changed file moves to a fresh site/ key and the old one is deleted with its renditions.

Idempotent: a stripped original strips to itself, so a second run reports every row clean.
Exit code 0 when the pass completed, including rows reported missing or refused; 1 only if the
pass itself could not run.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import sys
from collections import Counter
from pathlib import Path

# Same guard, same reason as `backfill_media_dimensions.py`: run as a script, the backend root
# is not on sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core.config import get_settings
from core.db import async_session_factory
from core.media_metadata_backfill import strip_library
from core.site_icon_backfill import strip_site_icons
from core.storage import get_storage


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0] if __doc__ else None)
    parser.add_argument(
        "--apply",
        action="store_true",
        help="write the changes (default: report them, write nothing)",
    )
    return parser.parse_args(argv)


async def main(argv: list[str]) -> int:
    args = parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    async with async_session_factory() as session:
        storage = get_storage(get_settings())
        report = await strip_library(session, storage, apply=args.apply)
        report += await strip_site_icons(session, storage, apply=args.apply)
    for o in report:
        if o.action == "clean":
            continue
        line = f"{o.action:12} {o.media_id}  {o.storage_key}"
        if o.size_before is not None and o.size_after is not None:
            line += f"  {o.size_before:,} -> {o.size_after:,} bytes"
        if o.dims_after and o.dims_after != o.dims_before:
            (bw, bh), (aw, ah) = o.dims_before, o.dims_after
            line += f"  size {bw}x{bh} -> {aw}x{ah}"
        print(line)
        for item in o.dropped:
            print(f"{'':14}drops: {item}")
        if o.reason:
            print(f"{'':14}{o.reason}")
    counts = Counter(o.action for o in report)
    print(
        "\n" + "  ".join(f"{k}: {v}" for k, v in sorted(counts.items()))
        if counts
        else "no media rows"
    )
    if not args.apply:
        print("\nDRY RUN: nothing was written. --apply writes it.")
        print("On a live site, --apply is John's go (OPS-5); take a backup first.")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main(sys.argv[1:])))
