"""PORT-07 — export/import across EVERY module-set permutation the scaffold can produce.

The defect this closes was not a wrong branch; it was an unenumerated space. `_check_modules`
handled the same-set and downgrade cases well and refused everything else, so nobody could
tell that "upgrade" and "lateral" were unhandled rather than disallowed — there was one
refusal message covering three different situations.

So this file enumerates the space from the CODE rather than from the symptom:

  * `scaffold/scaffold.js` forces `email` into every build (ADR-0068)
  * `modules/ecom/module.json` hard-requires `email` (ADR-0054)
  * the module directory holds exactly blog, ecom, email, providers

⇒ a valid instance is `{email}` plus any subset of `{blog, ecom, providers}` — EIGHT sets,
  and 8 × 8 = 64 ordered (source, target) pairs.

A ninth SOURCE shape sits outside the grid: an export whose `modules_installed` omits
`email`. Today's scaffold cannot produce it, but every Brochure and Journal build from before
2026-08-07 did, which makes it the commonest real import there is rather than an edge case.

These are unit tests over a pure classifier on purpose. Sixty-four cold instance rebuilds is
not a runnable suite; sixty-four dicts is milliseconds. `round-trip.sh` carries the four
shapes that need real Postgres behind them.
"""

from __future__ import annotations

from itertools import chain, combinations
from typing import Any

import pytest

from core.portability.importer import (
    MODULE_ABSENT,
    MODULE_CARRIED,
    MODULE_DROPPED,
    MODULE_INCOMPLETE,
    MODULE_NEW,
    ImportRefused,
    _module_row_count,
    classify_modules,
    verify_importable,
)

OPTIONAL = ("blog", "ecom", "providers")


def _valid_sets() -> list[frozenset[str]]:
    """Every module set the scaffold can actually emit: {email} ∪ subset(optional)."""
    subsets = chain.from_iterable(combinations(OPTIONAL, n) for n in range(len(OPTIONAL) + 1))
    sets = [frozenset({"email", *combo}) for combo in subsets]
    # ecom hard-requires email (ADR-0054), which `email`-always already satisfies — so the
    # constraint removes nothing here. Asserted rather than assumed: if email ever stops
    # being constant, this file must fail rather than quietly test a smaller space.
    assert all(("ecom" not in s) or ("email" in s) for s in sets)
    return sets


VALID_SETS = _valid_sets()


@pytest.fixture(autouse=True)
def _clearers_resolve(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every module here implements `clear_module`, so PORT-06's guard never fires.

    Not a convenience. The backend suite runs on SQLite with NO modules vendored in, so
    `module_clearers()` resolves to `{}` and every fixture block carrying rows would trip
    the "exports rows but implements no clear_module()" refusal — a true statement about
    the test environment and a false one about any real instance, where all four modules
    ship one. Left unpatched it would mask the very outcomes this file exists to assert.

    PORT-06's guard keeps its own coverage in `test_portability_import.py`; this file is
    about which module resolves to which outcome, and isolates that.
    """
    monkeypatch.setattr(
        "core.portability.importer.module_clearers",
        lambda: {key: None for key in ("blog", "ecom", "email", "providers")},
    )


def _module_pages(key: str) -> list[dict[str, Any]]:
    """A module mount page and one authored item beneath it, as core `pages` (ADR-0039)."""
    return [
        {"id": f"{key}-pillar", "slug": key, "page_mode": "module", "module_key": key,
         "parent_id": None},
        {"id": f"{key}-item", "slug": f"{key}-item", "page_mode": "navigation",
         "module_key": None, "parent_id": f"{key}-pillar"},
    ]


def _export(source_modules: frozenset[str], *, rows: bool = True) -> dict[str, Any]:
    """An export as the source instance would write it (`export.py` §modules)."""
    blocks: dict[str, Any] = {}
    for key in sorted(source_modules):
        if key == "blog":
            # blog owns no tables — its posts are core `pages` (ADR-0039). It DECLARES that
            # rather than staying silent, which is the three-state distinction PORT-03 built.
            blocks[key] = {"__exporter__": "none-owned"}
        else:
            blocks[key] = {f"{key}_table": ([{"id": 1}] if rows else [])}
    return {
        "schema_version": 1,
        "content": {},
        "modules": blocks,
        "modules_installed": sorted(source_modules),
    }


def test_the_space_is_eight_sets_and_sixty_four_pairs() -> None:
    """If this fails, a module was added or the email rule changed — re-derive the matrix."""
    assert len(VALID_SETS) == 8
    assert len({(s, t) for s in VALID_SETS for t in VALID_SETS}) == 64


@pytest.mark.parametrize("source", VALID_SETS, ids=lambda s: "+".join(sorted(s)))
@pytest.mark.parametrize("target", VALID_SETS, ids=lambda s: "+".join(sorted(s)))
def test_every_pair_classifies_by_set_membership(
    monkeypatch: pytest.MonkeyPatch, source: frozenset[str], target: frozenset[str]
) -> None:
    """All 64 ordered pairs. Each module is judged on its OWN membership, nothing else.

    This is the property that makes LATERAL fall out for free rather than needing a third
    branch: `{email,blog}` → `{email,ecom}` is simply one NEW and one DROPPED, and a rule
    written per-module cannot get the combination wrong.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", target)
    outcomes = classify_modules(_export(source))

    for key in source | target:
        if key in source and key in target:
            assert outcomes[key] == MODULE_CARRIED
        elif key in target:
            assert outcomes[key] == MODULE_NEW, f"{key}: upgrade must not refuse"
        else:
            assert outcomes[key] == MODULE_DROPPED

    # No module is invented and none is forgotten.
    assert set(outcomes) == set(source | target)


@pytest.mark.parametrize("source", VALID_SETS, ids=lambda s: "+".join(sorted(s)))
@pytest.mark.parametrize("target", VALID_SETS, ids=lambda s: "+".join(sorted(s)))
@pytest.mark.anyio
async def test_upgrades_and_same_set_import_without_any_flag(
    monkeypatch: pytest.MonkeyPatch,
    db_session: Any,
    tmp_path: Any,
    source: frozenset[str],
    target: frozenset[str],
) -> None:
    """Every pair that loses NO rows imports with no flag; every pair that loses rows refuses.

    The 27 pairs where target ⊇ source (8 identical + 19 strict upgrades) must all pass — that
    is AC-2 and AC-3 together, and before PORT-07 the 19 upgrades all refused.

    The line is drawn at ROWS LEFT BEHIND, not at set inclusion, and `blog` is why. It owns no
    tables — its posts are core `pages` (ADR-0039) — so it exports `none-owned` and dropping it
    discards nothing. A rebuild from {email,blog} down to {email} is a real downgrade that
    costs zero rows, and refusing it would be the mirror of the defect this story fixes:
    a refusal protecting against no loss.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", target)
    export = _export(source)
    export["content"] = {}

    # Everything except blog carries rows in this fixture, so these are the drops that cost.
    dropped_with_rows = {key for key in (source - target) if key != "blog"}

    if not dropped_with_rows:
        await verify_importable(db_session, export, tmp_path, replace=True)
        return

    with pytest.raises(ImportRefused) as exc:
        await verify_importable(db_session, export, tmp_path, replace=True)
    # It refuses for the row-carrying DROPPED modules and only those — an upgrade riding
    # along in a lateral rebuild must not contribute a reason of its own.
    assert all("does NOT have that module installed" in r for r in exc.value.reasons)
    assert len(exc.value.reasons) == len(dropped_with_rows)
    # And the same import is allowed once the discard is stated deliberately (PORT-05).
    await verify_importable(
        db_session, export, tmp_path, replace=True, allow_dropped_modules=True
    )


@pytest.mark.anyio
async def test_a_lateral_rebuild_refuses_only_the_drop_and_names_the_flag(
    monkeypatch: pytest.MonkeyPatch, db_session: Any, tmp_path: Any
) -> None:
    """{email,blog} → {email,ecom}: one NEW, one DROPPED, resolved independently (AC-4)."""
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", frozenset({"email", "ecom"}))
    export = _export(frozenset({"email", "blog"}))

    outcomes = classify_modules(export)
    assert outcomes["ecom"] == MODULE_NEW
    assert outcomes["blog"] == MODULE_DROPPED

    # blog owns no tables, so it carries no rows and there is nothing to leave behind —
    # the drop is real but costless, and the importer must not invent a refusal for it.
    await verify_importable(db_session, export, tmp_path, replace=True)

    # A module that DOES carry rows refuses, and names the deliberate discard.
    export = _export(frozenset({"email", "providers"}))
    with pytest.raises(ImportRefused) as exc:
        await verify_importable(db_session, export, tmp_path, replace=True)
    assert "--allow-dropped-modules" in " ".join(exc.value.reasons)
    await verify_importable(
        db_session, export, tmp_path, replace=True, allow_dropped_modules=True
    )


@pytest.mark.anyio
async def test_a_pre_adr0068_export_imports_with_no_flag(
    monkeypatch: pytest.MonkeyPatch, db_session: Any, tmp_path: Any
) -> None:
    """AC-5 — the ninth shape, and the commonest real one.

    Every Brochure/Journal build before 2026-08-07 exported without `email`, because email
    only became always-installed that day (ADR-0068). Importing one into any instance built
    since must succeed without the operator knowing what ADR-0068 was.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", frozenset({"email", "blog"}))
    legacy = _export(frozenset({"blog"}))  # no email — today's scaffold cannot produce this
    assert "email" not in legacy["modules_installed"]

    assert classify_modules(legacy)["email"] == MODULE_NEW
    await verify_importable(db_session, legacy, tmp_path, replace=True)


@pytest.mark.anyio
async def test_a_truncated_export_is_still_refused(
    monkeypatch: pytest.MonkeyPatch, db_session: Any, tmp_path: Any
) -> None:
    """AC-6 — "the source never had it" and "the export is broken" must not collapse.

    `modules_installed` is what separates them, and it is the only thing that does. An export
    claiming `ecom` and shipping no `ecom` block is malformed, and no flag makes importing a
    partial file safe — `--allow-absent-modules` states an intent about content, not a
    licence to read a corrupt one.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", frozenset({"email", "ecom"}))
    export = _export(frozenset({"email", "ecom"}))
    del export["modules"]["ecom"]  # declared, not carried

    assert classify_modules(export)["ecom"] == MODULE_INCOMPLETE
    for kwargs in ({}, {"allow_absent_modules": True}, {"allow_dropped_modules": True}):
        with pytest.raises(ImportRefused) as exc:
            await verify_importable(db_session, export, tmp_path, replace=True, **kwargs)
        assert "incomplete" in " ".join(exc.value.reasons)


@pytest.mark.anyio
async def test_an_export_predating_modules_installed_is_treated_as_incomplete(
    monkeypatch: pytest.MonkeyPatch, db_session: Any, tmp_path: Any
) -> None:
    """No declaration → upgrade and truncation are indistinguishable → refuse.

    The conservative direction on purpose: guessing NEW here would import a silently partial
    export as a successful upgrade, which is the failure mode this whole path exists to stop.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", frozenset({"email"}))
    export = _export(frozenset({"email"}))
    del export["modules"]["email"]
    del export["modules_installed"]

    assert classify_modules(export)["email"] == MODULE_INCOMPLETE
    with pytest.raises(ImportRefused):
        await verify_importable(db_session, export, tmp_path, replace=True)


@pytest.mark.anyio
async def test_absent_exporter_is_distinct_from_a_module_the_source_never_had(
    monkeypatch: pytest.MonkeyPatch, db_session: Any, tmp_path: Any
) -> None:
    """The three-state distinction survives PORT-07 (AC-6).

    `absent` says a human never wrote an exporter, so content that EXISTS will not arrive —
    still a refusal, still waved through only by the flag that names it. NEW says there was
    no content in the first place. Collapsing them is how a shop rebuilds with no products.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", frozenset({"email", "ecom"}))
    export = _export(frozenset({"email", "ecom"}))
    export["modules"]["ecom"] = {"__exporter__": "absent"}

    assert classify_modules(export)["ecom"] == MODULE_ABSENT
    with pytest.raises(ImportRefused) as exc:
        await verify_importable(db_session, export, tmp_path, replace=True)
    assert "--allow-absent-modules" in " ".join(exc.value.reasons)
    await verify_importable(db_session, export, tmp_path, replace=True, allow_absent_modules=True)


# ── BACKLOG-0036 — the drop guard must see PAGES, not only module tables ─────

@pytest.mark.anyio
async def test_dropping_a_module_whose_content_is_core_pages_is_refused(
    monkeypatch: pytest.MonkeyPatch, db_session: Any, tmp_path: Any
) -> None:
    """`blog` owns no tables, so the ROW count is 0 and the old guard stayed silent.

    Its posts are core `pages` (ADR-0039). They import, stay public and stay routable —
    and become invisible in the editor, because `visibleAdminPages` drops any child of a
    `page_mode='module'` pillar and the console that manages them does not exist without
    the module. Live to the world, unreachable by their owner.

    Proven on real instances before this test was written: `/blog/a-real-post` served 200
    on an instance with no blog module, with the page absent from the admin tree.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", frozenset({"email"}))
    export = _export(frozenset({"email", "blog"}))
    export["content"] = {"pages": _module_pages("blog")}

    # The row count alone would still say this is costless — that is the blind spot.
    assert _module_row_count(export["modules"]["blog"]) == 0

    with pytest.raises(ImportRefused) as exc:
        await verify_importable(db_session, export, tmp_path, replace=True)
    joined = " ".join(exc.value.reasons)
    assert "1 'blog' page(s)" in joined
    assert "1 item(s) beneath them" in joined
    assert "--allow-dropped-modules" in joined

    # Still the operator's call to make deliberately — the same flag, not a new one.
    await verify_importable(
        db_session, export, tmp_path, replace=True, allow_dropped_modules=True
    )


@pytest.mark.anyio
async def test_a_module_kept_or_added_never_triggers_the_page_guard(
    monkeypatch: pytest.MonkeyPatch, db_session: Any, tmp_path: Any
) -> None:
    """The guard is scoped to DROPPED. An upgrade carrying no module pages is untouched, and
    a module the target still has must not be refused for owning pages it legitimately owns."""
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", frozenset({"email", "blog"}))
    export = _export(frozenset({"email", "blog"}))
    export["content"] = {"pages": _module_pages("blog")}
    await verify_importable(db_session, export, tmp_path, replace=True)
