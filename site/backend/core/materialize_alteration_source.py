"""Write a site-layer alteration's authored source back to disk (ADR-0089, weak-spots #8).

`apply-alteration.sh` now writes the AUTHORED text (`source.css_text`/`source.js_text`)
into the alteration's `payload`, alongside the basename it already wrote. That payload
travels through export/import like any other row (`ALTERATION_COLUMNS` in
`core.alterations`) — but nothing wrote it back to the instance's own
`frontend/app/styles` directory, so a rebuilt instance served the right rendering (the
compiled CSS is the DB's `payload.css`) with no authored `.scss` on disk to edit next
time. This is exactly the gap `johnhiemstra-com-v5`'s rebuild hit and worked around by
hand (docs/prd/johnhiemstra-com-v5-deploy-record.md §3, jhc-agency repo).

This module is the automated version of that hand-copy: given a site-layer
alteration's payload, write the authored source text to
`<instance>/frontend/app/styles/<basename>`. Payloads written before this change (or a
`.css` source with no distinct authored form worth carrying) have no `*_text` key —
that is a deliberate no-op, not an error, matching `read_site_record`'s own
None-vs-empty distinction in `site_alteration.py`.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import Any

SOURCE_KINDS = ("css", "js")


def materialize(payload: dict[str, Any], styles_dir: Path) -> list[Path]:
    """Write every `source.<kind>_text` entry to `styles_dir/<basename>`.

    Returns the paths written, in kind order. Pure function — no DB, no network, no
    side effect beyond the filesystem — so it is unit-testable without a running
    instance or a database.
    """
    source = payload.get("source")
    if not isinstance(source, dict):
        return []

    written: list[Path] = []
    for kind in SOURCE_KINDS:
        basename = source.get(kind)
        text = source.get(f"{kind}_text")
        if not basename or text is None:
            continue
        target = styles_dir / basename
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        written.append(target)
    return written


async def _main(argv: list[str] | None = None) -> int:  # pragma: no cover — CLI wrapper
    """`python -m core.materialize_alteration_source --styles-dir frontend/app/styles`

    Run once, on the instance host (not inside a container — it writes to the instance
    directory the container's volume mount is drawn from), after a `--replace` import
    that carried a site-layer alteration. Idempotent: re-running writes the same bytes.
    """
    import argparse

    from sqlalchemy import select

    from core.db import async_session_factory
    from models import Alteration

    parser = argparse.ArgumentParser(
        prog="python -m core.materialize_alteration_source",
        description=(
            "Write the site-layer alteration's authored source back to disk "
            "(run once after a --replace import)."
        ),
    )
    parser.add_argument(
        "--styles-dir",
        required=True,
        type=Path,
        help="this instance's frontend/app/styles directory",
    )
    args = parser.parse_args(argv)

    async with async_session_factory() as session:
        row = (
            await session.execute(select(Alteration).where(Alteration.scope == "site").limit(1))
        ).scalar_one_or_none()

    if row is None:
        print("no site-layer alteration on this instance — nothing to materialize")
        return 0

    written = materialize(row.payload, args.styles_dir)
    if not written:
        print(
            "site-layer alteration carries no authored source text (pre-ADR-0089 payload, "
            "or a plain .css source) — nothing to materialize",
            file=sys.stderr,
        )
        return 0

    for path in written:
        print(f"wrote {path}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(asyncio.run(_main()))
