"""Path P for the blog module (ADR-0053, PORT-03).

**Blog owns no tables**, by design: a post IS a core `pages` row (ADR-0039), and the
module contributes routing, feeds, chrome and syndication over the core content model.
So there is genuinely nothing here for the export to carry — core's `pages` already
carries all of it.

This file exists anyway, and that is the point.

Without it, `core.portability.modules` finds no `portability` module for `blog` and
records `{"__exporter__": "absent"}` — the same marker it records for a module that owns
tables and whose exporter *nobody wrote*. Those two situations look identical and are
completely different: one is fine forever, the other is the ecom bug that would have
rebuilt a shop with no products. An importer cannot tell them apart from silence, so it
must either refuse both (blocking every blog instance, which is what happened on PORT-03's
first module round trip) or accept both (which is how the ecom case reaches a client).

So absence is DECLARED, not inferred. `none-owned` says "I have looked, and there is
nothing" — a statement someone made on purpose, which is a different fact from "no answer".
The day blog does own a table, deleting this marker is what makes the importer start
asking about it.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession


async def export_module(_session: AsyncSession) -> dict[str, Any]:
    """Declare that this module owns no portable rows. See the module docstring."""
    return {"__exporter__": "none-owned"}
