"""The flat-list → named-field Section migration, split out of schemas/blocks.py in v1.1.0
(BACKLOG-0233: blocks.py may not grow). Nothing imports it today; it stays as the written
mapping rule the client mirror (section-model.ts) cites."""

from __future__ import annotations

from typing import Any, NamedTuple

from pydantic import ValidationError

from schemas.blocks import (
    FigureNode,
    Headline,
    Paragraph,
    SectionBlock,
    SectionContentNode,
    Subheading,
)

# ── Flat-list → named-field migration (OQ-2; pure, lossy strictly by rule) ─────
#
# Pre-C (ADR-0023) a Section was a flat `{type:'section', nodes:[{type:h2|h3|p|figure}]}`. The
# C-pivot (ADR-0024) moves to named slots. There is NO production Blocks data — clienttest is all
# Code mode, pre-launch — so no Alembic data migration is wired; the stored `pages.blocks` jsonb is
# validated at the edge on every read/write, and a stale flat dict would simply 422 (extra="forbid"
# rejects `nodes`). This pure helper makes the mapping RULE explicit and testable for any
# clienttest-authored Section, and surfaces the lossy cases HONESTLY (PQ-5) instead of dropping
# silently.
#
# The rule (Jony C-5 migration note — resolved AUTO-with-warnings; flag for Angela/John if a
# warn-and-halt policy is wanted instead):
#   - first h2     → headline    (extra h2s dropped + warned)
#   - every h3 + p → content[]   (in source order, interspersed — 0..N h3 now; never dropped)
#   - first figure → image       (extra figures dropped + warned)
#   - no h2 present → an empty born-occupied headline (warned — fill before publish)


class SectionMigration(NamedTuple):
    """The outcome of migrating one flat Section dict: the new (validated) block + the
    list of lossy warnings (empty == lossless). A NamedTuple, not a model — there is
    nothing to validate about the result itself, and the `section` is already a fully
    validated `SectionBlock`."""

    section: SectionBlock
    warnings: list[str]


def migrate_flat_section(flat: dict[str, Any]) -> SectionMigration:
    """Map a pre-C flat Section dict to the named-field shape. Pure; lossy strictly by
    the documented rule; warnings name every drop.

    Honest by construction (PQ-5): an unreadable/invalid node is recorded as a warning
    and skipped — never a silent drop, never a raised 500. The returned `section` is
    built through `SectionBlock`, so it is fully validated and a caller can trust it.
    """
    nodes = flat.get("nodes", []) or []
    warnings: list[str] = []

    headline: Headline | None = None
    # Widened to the full SectionContentNode set: SectionBlock.content accepts a
    # CallToAction and a ListNode too, and list invariance makes a narrower annotation
    # unassignable. (No flat-shape node ever mapped to either — the pre-C vocabulary was
    # h2/h3/p/figure — so neither appears in the loop below; the annotation is about
    # assignability, not about what this migration can produce.)
    content: list[SectionContentNode] = []
    image: FigureNode | None = None

    for i, node in enumerate(nodes):
        ntype = node.get("type") if isinstance(node, dict) else None
        inlines = node.get("inlines", []) if isinstance(node, dict) else []
        try:
            if ntype == "h2":
                if headline is None:
                    headline = Headline(inlines=inlines)
                else:
                    warnings.append(f"node[{i}]: extra h2 dropped (a Section has one headline)")
            elif ntype == "h3":
                content.append(Subheading(inlines=inlines))  # 0..N now, kept in source order
            elif ntype == "p":
                content.append(Paragraph(inlines=inlines))  # interspersed with h3, in source order
            elif ntype == "figure":
                if image is None:
                    image = FigureNode.model_validate(node)
                else:
                    warnings.append(f"node[{i}]: extra figure dropped (a Section has ≤1 image)")
            else:
                warnings.append(f"node[{i}]: unknown node type {ntype!r} dropped")
        except ValidationError:
            warnings.append(f"node[{i}] ({ntype}): invalid content dropped")

    if headline is None:
        headline = Headline()  # born-occupied, empty — fill before publish
        warnings.append("no h2 in the flat list — created an empty headline (fill before publish)")

    section = SectionBlock(
        type="section",
        headline=headline,
        content=content,
        image=image,
    )
    return SectionMigration(section=section, warnings=warnings)
