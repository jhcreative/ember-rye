"""Module mounts in an export: the pages that MOUNT a module (`page_mode='module'`, ADR-0029).

`_module_page_count` moved here verbatim out of `importer.py` (v1.1.6 review M-1), so the
importer, past the source-length limit, shrinks while it gains the single-mount refusal.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any


def _module_page_count(export: dict[str, Any], key: str) -> tuple[int, int]:
    """(mount pages, their children) for a module, counted in CORE `pages` — not its tables.

    BACKLOG-0036. PORT-05's drop guard counts rows in a module's own export block, which is
    right for every module that owns tables and blind for the one that does not. `blog` owns
    none — its posts ARE core pages (ADR-0039) — so it exports `none-owned`, the row count is
    0, and dropping it reads as costless. It is not:

      * the `/blog` pillar imports and renders with no index behind it, forever;
      * its posts import, stay PUBLIC and stay routable — core routing does not need the
        module — but become invisible in the editor. `visibleAdminPages` drops any child of a
        `page_mode='module'` pillar (ADR-0047 §1) and the console that would manage them does
        not exist, because the module is not installed.

    Live to the world, unreachable by their owner. That is the honest-systems failure (PQ-5),
    and it is exactly the shape PORT-05 built the drop guard to stop — arriving through the
    one module the guard cannot see.

    Measured, not reasoned: exported a blog instance carrying an authored post, imported it
    into an instance without the module, and `/blog/a-real-post` served 200 while the page was
    gone from the admin tree (2026-08-07).
    """
    pages = (export.get("content") or {}).get("pages") or []
    mounts = {
        p.get("id") for p in pages if p.get("page_mode") == "module" and p.get("module_key") == key
    }
    if not mounts:
        return 0, 0
    children = sum(1 for p in pages if p.get("parent_id") in mounts)
    return len(mounts), children


def check_single_mounts(export: dict[str, Any], reasons: list[str]) -> None:
    """Refuse an export in which two top-level pages mount the same module (v1.1.6 review M-1).

    A module's pillar is the top-level page that mounts it (0501), and every pillar lookup reads
    one row. The write routes refuse a second mount (409 MODULE_ALREADY_MOUNTED) and migration
    0069 indexes it on Postgres; an import must not carry one in past both. No flag: which page
    is the pillar is the operator's call, made on the source, not a guess made here.
    """
    mounts: dict[str, list[str]] = defaultdict(list)
    for page in (export.get("content") or {}).get("pages") or []:
        if page.get("page_mode") == "module" and page.get("parent_id") is None:
            mounts[str(page.get("module_key"))].append(str(page.get("slug")))
    for key, slugs in sorted(mounts.items()):
        if len(slugs) > 1:
            reasons.append(
                f"the export has {len(slugs)} top-level pages mounting module '{key}' "
                f"({', '.join(sorted(slugs))}). A module mounts on one top-level page, its "
                f"pillar. On the source, set all but one to navigation mode, then re-export."
            )
