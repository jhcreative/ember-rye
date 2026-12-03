"""The module seam for Path P (ADR-0053).

A module that owns tables (ADR-0040) owns its own portability too: core cannot
know what `providers` or `ecom` means, and hard-coding a list of module tables in
core is how the seam rots the first time a module changes shape.

The contract is one function per module, at `modules.<key>.backend.portability`:

    async def export_module(session) -> dict   # canonical, JSON-safe
    async def import_module(session, data) -> None

Both optional. A module with neither is not an error — `blog` legitimately owns no
tables (ADR-0039), and its content is already covered as core `pages`.

WHY THIS RECORDS ABSENCE: a module that ships no exporter contributes nothing to
the export, which is correct — but an export that silently contained no ecom data
would look complete right up until the rebuilt shop had no products. So a module
without an exporter is written into the export as an explicit
`{"__exporter__": "absent"}` marker rather than simply being missing, and the
importer treats an absent exporter for a module the target instance HAS installed
as a question to answer, not a fact to assume.

THREE STATES, not two (PORT-03). "No rows in the export" has two very different
causes and the importer must be able to tell them apart:

  real data                     the module exported rows
  {"__exporter__": "none-owned"} the module DECLARED it owns no tables — blog, whose
                                posts are core `pages` (ADR-0039). Fine forever.
  {"__exporter__": "absent"}    nobody wrote an exporter. This is the ecom case, and
                                it is a refusal.

`none-owned` exists because inferring the difference from silence is impossible, and
guessing either way is wrong: refuse both and every blog instance is blocked; accept
both and a shop rebuilds with no products. A module that owns nothing says so, in a
file, on purpose — and deleting that file is how it starts being asked about again.
"""

from __future__ import annotations

import importlib
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from core.modules import INSTALLED_MODULES

Exporter = Callable[[AsyncSession], Awaitable[dict[str, Any]]]


async def _absent(_session: AsyncSession) -> dict[str, Any]:
    return {"__exporter__": "absent"}


def module_exporters() -> dict[str, Exporter]:
    """Resolve one exporter per installed module, in a stable order.

    A vendored module lives at `backend/modules/<key>/backend/` and imports as
    `modules.<key>.backend` (scaffold/lib/module-install.js places the package
    __init__.py files that make that path resolve).
    """
    found: dict[str, Exporter] = {}
    for key in sorted(INSTALLED_MODULES):
        try:
            mod = importlib.import_module(f"modules.{key}.backend.portability")
        except ModuleNotFoundError:
            found[key] = _absent
            continue
        exporter = getattr(mod, "export_module", None)
        # A portability module that exists but exposes no export_module is a
        # half-written seam, not an intentional opt-out. Treat it as absent so it
        # shows up in the export as something a human has to look at.
        found[key] = exporter if callable(exporter) else _absent
    return found


def module_importers() -> dict[str, Callable[[AsyncSession, dict[str, Any]], Awaitable[None]]]:
    """The import half of the same seam. Used by DEPLOY-09's importer."""
    found: dict[str, Callable[[AsyncSession, dict[str, Any]], Awaitable[None]]] = {}
    for key in sorted(INSTALLED_MODULES):
        try:
            mod = importlib.import_module(f"modules.{key}.backend.portability")
        except ModuleNotFoundError:
            continue
        importer = getattr(mod, "import_module", None)
        if callable(importer):
            found[key] = importer
    return found


def module_clearers() -> dict[str, Callable[[AsyncSession], Awaitable[None]]]:
    """The third function in the contract: empty a module's tables before its import.

    WHY THIS EXISTS AT ALL. An import is a RECREATION — core has always behaved that way
    (`_clear_target` empties pages, media, tags, users, redirects, settings before writing
    the export back). Modules never did. `import_module` was pure INSERT, so every module
    import appended onto whatever the target already held, and nothing in core cleared it.

    That went unnoticed for two modules and then failed loudly on a third:

      ecom, email   a freshly scaffolded target has empty module tables, so appending
                    happens to equal recreating. Green round trip, missing seam.
      providers     its migration seeds 62 North American regions, so the target is NOT
                    empty on a fresh scaffold. The import re-inserted the exported copies
                    and died on UNIQUE(code) — `Key (code)=(BC) already exists`.

    WHAT THIS DEFENDS AGAINST is the quiet version, not that loud one. `apply_import` may be
    pointed at a LIVE site with `--replace`. Core was rebuilt correctly there while every
    module table kept its rows and gained the export's copies again — duplicated orders,
    line items and consent records, no constraint to catch it and no error raised. Providers
    only failed noisily because it happens to carry a unique key. Give a module a clear
    function and its import means the same thing core's does.

    OPTIONAL, like the other two, and for the same reason: `blog` owns no tables (ADR-0039),
    so it has nothing to clear. But a module that owns tables and ships rows in the export
    while exposing no clearer is a half-written seam — `verify_importable` refuses that
    rather than silently appending, the same posture `module_exporters` takes toward a
    missing `export_module`.

    The implementation is `import_module`'s documented insert order, reversed: join tables
    first, then the rows they reference.
    """
    found: dict[str, Callable[[AsyncSession], Awaitable[None]]] = {}
    for key in sorted(INSTALLED_MODULES):
        try:
            mod = importlib.import_module(f"modules.{key}.backend.portability")
        except ModuleNotFoundError:
            continue
        clearer = getattr(mod, "clear_module", None)
        if callable(clearer):
            found[key] = clearer
    return found
