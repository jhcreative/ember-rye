"""T-1 (v1.0.6 DOD-3 cold review): a page that uses no new feature stores bytes the old box accepts.

1.0.6 added three things to a table: a cell `note` (0374), a table `density` and the cell-only
`label` mark (0376). 1.0.5's `TableCell` and `TableBlock` are `extra="forbid"`, so a stored
`"note": null` or `"density": "default"` is a key 1.0.5 refuses: a rollback import says "type
'table' which this Tailor cannot represent", and a 1.0.5 box reading the row 500s. A write that
never touched a table would break the way back.

The rule these tests hold: a default is not persisted. A table that does not opt in stores exactly
what 1.0.5 stored, through the real PUT and through export → import → export. A table that DOES
opt in (a note, compact, a label) is one-way, and the last test says so out loud; the release
notes name that door (docs/releases/v1.0.6.md, Upgrading → Rollback).

The same rule caught two more, older than this lane: 1.0.4 wrote `"cover_media_id": null` on
every video and `"caption": null` on every section image, which 1.0.3 refuses. rockstarblends.com
runs 1.0.3, so 1.0.3 is the box its upgrade would roll back to. Both baselines run.

The old-box check is the real one, not a copy: the tag's `schemas/` and `core/` are extracted to
a temp dir and its own `PageBlock` validates and dumps the stored JSON in a separate interpreter.
A scaffolded instance carries these tests but not the repo's history, so there the oracle is
absent and the key-level checks still run.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tarfile
import uuid
from collections.abc import Callable
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import apply_import, read_export, verify_importable
from models import Page

_REPO = Path(__file__).resolve().parents[3]
# The releases a 1.0.6 rollback can land on: 1.0.5 (johnhiemstra.com, the last release) and 1.0.3
# (rockstarblends.com, live). Drop a baseline when no box runs it.
_BASELINES = ("v1.0.5", "v1.0.3")
# Where a 1.1.0 rollback lands: 1.0.91, which both live sites run. Its own list, because the 1.0.6
# one-way-door test above is about 1.0.6 features 1.0.91 already reads.
_BASELINES_110 = ("v1.0.91", *_BASELINES)
# Where a 1.1.1 rollback lands: 1.1.0 (the last release) and 1.0.91 (both live sites today).
_BASELINES_111 = ("v1.1.0", "v1.0.91")
# Where a 1.1.3 rollback lands: 1.1.2 (rockstarblends.com) and 1.1.1 (johnhiemstra.com).
_BASELINES_113 = ("v1.1.2", "v1.1.1")

# The keys 1.0.6 added to a table 1.0.5 already had. None may appear unless the author opted in.
_NEW_TABLE_KEYS = {"density"}
_NEW_CELL_KEYS = {"note"}

_TEXT: dict[str, Any] = {"type": "text", "marks": [], "href": None}


def _t(text: str, **over: Any) -> dict[str, Any]:
    return {**_TEXT, "text": text, **over}


_TABLE: dict[str, Any] = {
    "type": "table",
    "caption": "Options at a glance",
    "columns": ["Option", "Evidence"],
    "row_headers": True,
    "rows": [
        {
            "cells": [
                {"inlines": [_t("HRT", marks=["strong"])]},
                {"inlines": [_t("Strong"), {"type": "cite", "cite_id": "ref-1"}]},
            ]
        },
        {"cells": [{"inlines": [_t("CBT", href="/cbt")]}, {"inlines": []}]},
    ],
}

# Every block kind 1.0.3 knew (bar the feed-bound media/panel), in the shape 1.0.3 and 1.0.5 store.
STACK_OLD: list[dict[str, Any]] = [
    {
        "type": "section",
        "headline": {"type": "h2", "inlines": [{"text": "The toolkit"}]},
        "content": [
            {
                "type": "p",
                "inlines": [_t("Intro", marks=["em"]), {"type": "cite", "cite_id": "ref-1"}],
            },
            {"type": "ul", "items": [{"type": "li", "inlines": [_t("One")]}]},
            {"type": "ol", "items": [{"type": "li", "inlines": [_t("Step", marks=["strong"])]}]},
        ],
        "image": None,
        "keep_narrow": False,
    },
    _TABLE,
    {
        "type": "callout",
        "title": "How to use your results",
        "content": [{"type": "p", "inlines": [_t("Three steps")]}],
    },
    {"type": "video", "youtube_id": "dQw4w9WgXcQ"},
    {
        "type": "section",
        "headline": {"type": "h2", "inlines": [{"text": "A picture"}]},
        "content": [{"type": "p", "inlines": [_t("Beside it")]}],
        "image": {"type": "figure", "media_id": "m1", "alt": "A jar", "placement": "float-right"},
    },
    {"type": "blockquote", "quote": "A quote"},
    {
        "type": "faq",
        "title": "Questions",
        "questions": [
            {
                "type": "question",
                "prompt": [{"text": "Why?"}],
                "answer": [{"type": "p", "inlines": [_t("Because")]}],
            },
        ],
    },
    {"type": "toc"},
    {"type": "tags"},
    {"type": "signup", "title": "Join"},
    {
        "type": "citations",
        "title": "Sources",
        "citations": [
            {
                "type": "citation",
                "cid": "ref-1",
                "title": "NAMS 2023",
                "url": "https://doi.org/1",
                "note": None,
            },
        ],
    },
]


# ── the old-box oracle ─────────────────────────────────────────────────────────────────────

_ORACLE = r"""
import json, sys
sys.path.insert(0, sys.argv[1])
from pydantic import TypeAdapter, ValidationError
from schemas.blocks import PageBlock
adapter = TypeAdapter(PageBlock)
out = []
for block in json.load(sys.stdin):
    try:
        out.append({"ok": adapter.dump_python(adapter.validate_python(block), mode="json")})
    except ValidationError as exc:
        out.append({"refused": [".".join(map(str, e["loc"])) for e in exc.errors()][:5]})
print(json.dumps(out))
"""

Oracle = Callable[[list[dict[str, Any]]], list[dict[str, Any]]]


@pytest.fixture(scope="module", params=_BASELINES)
def old_box(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Oracle | None:
    """The old release's own `PageBlock`: validate + dump each block, in a separate interpreter.

    None in a scaffolded instance (no repo history): the key checks still run there. In the Tailor
    repo a missing tag FAILS, so a shallow clone can't pass this by asking nothing.
    """
    return _oracle_for(request.param, tmp_path_factory)


@pytest.fixture(scope="module", params=_BASELINES_110)
def old_box_110(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Oracle | None:
    """`old_box`, over the releases a 1.1.0 rollback can land on."""
    return _oracle_for(request.param, tmp_path_factory)


@pytest.fixture(scope="module", params=_BASELINES_111)
def old_box_111(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Oracle | None:
    """`old_box`, over the releases a 1.1.1 rollback can land on."""
    return _oracle_for(request.param, tmp_path_factory)


@pytest.fixture(scope="module", params=_BASELINES_113)
def old_box_113(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Oracle | None:
    """`old_box`, over the releases a 1.1.3 rollback can land on."""
    return _oracle_for(request.param, tmp_path_factory)


def _oracle_for(baseline: str, tmp_path_factory: pytest.TempPathFactory) -> Oracle | None:
    git = shutil.which("git")
    if git is None or not (_REPO / ".git").exists():
        return None
    archive = subprocess.run(
        [
            git,
            "-C",
            str(_REPO),
            "archive",
            baseline,
            "templates/backend/schemas",
            "templates/backend/core",
        ],
        capture_output=True,
        check=False,
    )
    assert archive.returncode == 0, (
        f"tag {baseline} is not in this clone (git fetch --tags): {archive.stderr.decode()[:200]}"
    )
    root = tmp_path_factory.mktemp(f"tailor-{baseline}")
    with tarfile.open(fileobj=BytesIO(archive.stdout)) as tar:
        tar.extractall(root, filter="data")
    backend = root / "templates" / "backend"

    def run(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
        # -I: the old tree's modules load from the path we name, nothing from this cwd.
        done = subprocess.run(
            [sys.executable, "-I", "-c", _ORACLE, str(backend)],
            input=json.dumps(blocks),
            capture_output=True,
            text=True,
            check=True,
            cwd=backend,
        )
        result: list[dict[str, Any]] = json.loads(done.stdout)
        return result

    return run


def _assert_old_box_reads(
    oracle: Oracle | None, stored: list[dict[str, Any]], sent: list[dict[str, Any]]
) -> None:
    if oracle is None:
        return
    verdicts = oracle(stored)
    refused = [(i, v["refused"]) for i, v in enumerate(verdicts) if "refused" in v]
    assert refused == [], f"the old box refuses these stored blocks: {refused}"
    # Nothing lost or changed: the old box reads the stored page exactly as it reads the page the
    # author sent (which is old-shaped). A null an old release itself wrote, such as 1.0.5's
    # `cover_media_id`, reads the same as an absent key, so the comparison is through its eyes.
    assert [v["ok"] for v in verdicts] == [v["ok"] for v in oracle(sent)]


def _assert_no_new_keys(blocks: list[dict[str, Any]]) -> None:
    for block in blocks:
        # BACKLOG-0421: a section with no eyebrow stores no `eyebrow` key (nor a null one).
        if block.get("type") == "section":
            assert "eyebrow" not in block, block
        # BACKLOG-0429: a signup that names no list of its own stores no `list_ref` key.
        # BACKLOG-0431: one that does not notify the owner stores no `notify_owner` key.
        if block.get("type") == "signup":
            assert "list_ref" not in block, block
            assert "notify_owner" not in block, block
        # BACKLOG-0433: a gallery on the rail stores no `layout` key.
        if block.get("type") == "video_gallery":
            assert "layout" not in block, block
        # BACKLOG-0396: a video or a film without a description or an upload date stores no key.
        for film in [block] if block.get("type") == "video" else block.get("items", []):
            if block.get("type") in ("video", "video_gallery"):
                assert not {"description", "upload_date"} & film.keys(), film
                # BACKLOG-0447: nor a `show_title` or a `featured_in` the author never set.
                assert not {"show_title", "featured_in"} & film.keys(), film
        if block.get("type") != "table":
            continue
        assert not _NEW_TABLE_KEYS & block.keys(), block
        for row in block["rows"]:
            for cell in row["cells"]:
                assert not _NEW_CELL_KEYS & cell.keys(), cell


# ── the real PUT ─────────────────────────────────────────────────────────────────────────


def _put_body(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "title": "T",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": blocks,
    }


async def _seed(db_session: AsyncSession) -> uuid.UUID:
    page_id = uuid.uuid4()
    db_session.add(
        Page(
            id=page_id,
            slug="toolkit",
            title="Toolkit",
            html="",
            js="",
            scss="",
            sort_order=1,
            is_home=False,
            status="draft",
            content_mode="blocks",
            blocks=[],
        )
    )
    await db_session.commit()
    return page_id


async def _stored(db_session: AsyncSession) -> list[dict[str, Any]]:
    db_session.expire_all()
    row = (await db_session.execute(select(Page).where(Page.slug == "toolkit"))).scalar_one()
    return list(row.blocks or [])


@pytest.mark.asyncio
async def test_a_page_saved_on_106_stores_what_the_old_box_stored(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box: Oracle | None,
) -> None:
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body(STACK_OLD))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    _assert_old_box_reads(old_box, stored, STACK_OLD)
    _assert_no_new_keys(stored)
    # And the read the editor gets back carries no defaults either.
    _assert_no_new_keys(resp.json()["blocks"])


@pytest.mark.asyncio
async def test_a_table_set_back_to_default_stores_old_bytes(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box: Oracle | None,
) -> None:
    """The editor writes the defaults explicitly: Compact unticked sends `density: "default"`,
    a removed note sends `note: null`. Neither may reach the row."""
    explicit = json.loads(json.dumps(_TABLE))
    explicit["density"] = "default"
    for row in explicit["rows"]:
        for cell in row["cells"]:
            cell["note"] = None
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([explicit]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    _assert_old_box_reads(old_box, stored, [_TABLE])
    _assert_no_new_keys(stored)


# ── export → import → export ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_plain_page_round_trips_through_the_export_as_old_bytes(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box: Oracle | None,
    tmp_path: Path,
) -> None:
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body(STACK_OLD))
    assert resp.status_code == 200, resp.text

    first = await write_export(db_session, tmp_path / "one", caller_role=CLI_OPERATOR)
    exported = next(
        p for p in read_export(tmp_path / "one")["content"]["pages"] if p["slug"] == "toolkit"
    )["blocks"]
    # The rollback import's own gate, run by the old box.
    _assert_old_box_reads(old_box, exported, STACK_OLD)
    _assert_no_new_keys(exported)

    await verify_importable(db_session, first, tmp_path / "one", replace=True)
    await apply_import(db_session, first, tmp_path / "one", replace=True)
    await db_session.commit()
    await write_export(db_session, tmp_path / "two", caller_role=CLI_OPERATOR)
    a, b = read_export(tmp_path / "one"), read_export(tmp_path / "two")
    a.pop("exported_at"), b.pop("exported_at")
    assert a == b


# ── the one-way door, named ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_table_that_uses_a_106_feature_is_one_way(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box: Oracle | None,
) -> None:
    """Compact, a cell note, a label: each is stored, and the old box refuses each. That is the
    legitimate one-way door the release notes name; a test keeps the notes honest."""
    compact = {**_TABLE, "density": "compact"}
    noted = json.loads(json.dumps(_TABLE))
    noted["rows"][0]["cells"][1]["note"] = {
        "label": "Details",
        "title": "HRT",
        "content": [{"type": "p", "inlines": [_t("Words")]}],
    }
    labelled = json.loads(json.dumps(_TABLE))
    labelled["rows"][0]["cells"][0]["inlines"].append(_t("Ingest", marks=["label"]))
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([compact, noted, labelled]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    assert stored[0]["density"] == "compact"
    assert stored[1]["rows"][0]["cells"][1]["note"]["label"] == "Details"
    assert "note" not in stored[1]["rows"][0]["cells"][0]  # only the cell that has one
    assert old_box is None or all("refused" in v for v in old_box(stored))


# ── v1.1.0's new block types: refused plainly by an older Tailor, never dropped ─────────────────
#
# A code sample (BACKLOG-0417) and a small print (BACKLOG-0414) are block TYPES no older release
# has. An old box must say so — its own `PageBlock` refuses the type (`union_tag_invalid`), which
# is what makes its rollback import stop with "type '…' which this Tailor cannot represent" —
# rather than read the page without it. Every old block on the same page still reads, unchanged.
#
# Further new types join `_NEW_IN_110`; each must be refused by every baseline.
_NEW_IN_110: list[dict[str, Any]] = [
    {
        "type": "code_sample",
        "code": "const x = 1;\n",
        "language": "TypeScript",
        "caption": "A constant",
    },
    {
        "type": "smallprint",
        "inlines": [_t("Not medical advice. "), _t("Read more", href="/terms")],
        "marker": "podcast-disclaimer",
    },
]


@pytest.mark.asyncio
async def test_a_110_block_is_refused_by_the_old_box_by_name_not_dropped(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box_110: Oracle | None,
) -> None:
    old_box = old_box_110
    sent = [*STACK_OLD, *_NEW_IN_110]
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body(sent))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    # This release stores every new block, in place.
    assert [b["type"] for b in stored] == [b["type"] for b in sent]
    if old_box is None:
        return
    verdicts = old_box(stored)
    old, new = verdicts[: len(STACK_OLD)], verdicts[len(STACK_OLD) :]
    assert all("ok" in v for v in old), old
    for block, verdict in zip(_NEW_IN_110, new, strict=True):
        # Refused, and refused AT THE TYPE: a tag the old union does not know fails at the
        # block's root (loc ""), where a known type with a bad field would name the field.
        assert "refused" in verdict, (block["type"], verdict)
        assert verdict["refused"] == [""], (block["type"], verdict)


# ── v1.1.1's one-way doors: a Section eyebrow (0421) and a mailto: prose link (0427) ─────────────
#
# Neither is a new block type, so an old box does not refuse the BLOCK by name. An eyebrow is a
# new KEY on a Section, and 1.1.0's `SectionBlock` is `extra="forbid"`, so it refuses the key. A
# mailto: run is a new VALUE in a field 1.1.0 already has: its model takes the key, its
# safe_href validator refuses the value. Either way a rollback import stops on that page, and a
# 1.1.0 box cannot save it until the eyebrow or the mail link is removed. The release notes name
# both (docs/releases/v1.1.1.md); a Section that uses neither stores old bytes (the tests above).


@pytest.mark.asyncio
async def test_a_section_eyebrow_or_a_mailto_link_is_one_way(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box_111: Oracle | None,
) -> None:
    eyebrow = {**STACK_OLD[0], "eyebrow": "Case study · 2024"}
    mailto = json.loads(json.dumps(STACK_OLD[0]))
    mailto["content"][0]["inlines"].append(_t("Write", href="mailto:create@johnhiemstra.com"))
    blank = {**STACK_OLD[0], "eyebrow": "   "}  # an emptied field: no key, old bytes
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([eyebrow, mailto, blank]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    assert stored[0]["eyebrow"] == "Case study · 2024"
    assert stored[1]["content"][0]["inlines"][-1]["href"] == "mailto:create@johnhiemstra.com"
    assert "eyebrow" not in stored[2]
    if old_box_111 is None:
        return
    verdicts = old_box_111(stored)
    assert verdicts[0] == {"refused": ["section.eyebrow"]}, verdicts[0]
    assert "refused" in verdicts[1], verdicts[1]
    assert any(loc.endswith("href") for loc in verdicts[1]["refused"]), verdicts[1]
    assert "ok" in verdicts[2], verdicts[2]


# ── v1.1.1's third one-way door: a Signup block's own destination list (0429) ─────────────────
#
# `list_ref` is a new KEY on a Signup, and 1.1.0's `SignupBlock` is `extra="forbid"`, so an old box
# refuses the key. A Signup that names no list stores no key and rolls back as before.


@pytest.mark.asyncio
async def test_a_signup_list_ref_is_one_way(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box_111: Oracle | None,
) -> None:
    own = {"type": "signup", "title": "Get the catalog", "list_ref": "8765432"}
    site = {"type": "signup", "title": "Join the list"}
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([own, site]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    assert stored[0]["list_ref"] == "8765432"
    assert "list_ref" not in stored[1]
    if old_box_111 is None:
        return
    verdicts = old_box_111(stored)
    assert verdicts[0] == {"refused": ["signup.list_ref"]}, verdicts[0]
    assert "ok" in verdicts[1], verdicts[1]


# ── v1.1.1's fourth one-way door: a Signup block that emails the owner (0431) ─────────────────
#
# `notify_owner` is a new KEY on a Signup, refused by 1.1.0's `extra="forbid"` like `list_ref`. An
# unticked box (`false`) stores no key at all, so it rolls back as before.


@pytest.mark.asyncio
async def test_a_signup_notify_owner_is_one_way(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box_111: Oracle | None,
) -> None:
    ticked = {"type": "signup", "title": "Get the catalog", "notify_owner": True}
    unticked = {"type": "signup", "title": "Join the list", "notify_owner": False}
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([ticked, unticked]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    assert stored[0]["notify_owner"] is True
    assert "notify_owner" not in stored[1]
    if old_box_111 is None:
        return
    verdicts = old_box_111(stored)
    assert verdicts[0] == {"refused": ["signup.notify_owner"]}, verdicts[0]
    assert "ok" in verdicts[1], verdicts[1]


# ── v1.1.1's fifth one-way door: a video gallery laid out as a grid (0433) ────────────────────
#
# `layout` is a new KEY on a video gallery, and 1.1.0's `VideoGalleryBlock` is `extra="forbid"`, so
# an old box refuses a stored "grid". A gallery on the rail stores no key ("slide" is normalised to
# absent) and rolls back as before.


@pytest.mark.asyncio
async def test_a_video_gallery_grid_is_one_way(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box_111: Oracle | None,
) -> None:
    films = [{"youtube_id": "dQw4w9WgXcQ"}]
    grid = {"type": "video_gallery", "aspect": "16:9", "layout": "grid", "items": films}
    rail = {"type": "video_gallery", "aspect": "16:9", "layout": "slide", "items": films}
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([grid, rail]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    assert stored[0]["layout"] == "grid"
    assert "layout" not in stored[1]
    if old_box_111 is None:
        return
    verdicts = old_box_111(stored)
    assert verdicts[0] == {"refused": ["video_gallery.layout"]}, verdicts[0]
    assert "ok" in verdicts[1], verdicts[1]


# ── v1.1.1's sixth one-way door: a film's description and upload date (0396) ──────────────────
#
# Two new KEYS on a Video block and on a gallery film, both `extra="forbid"` in 1.1.0, so an old
# box refuses either. A film without them (every film stored before 1.1.1) stores no key and rolls
# back as before; blank values store no key either.


@pytest.mark.asyncio
async def test_a_video_description_or_upload_date_is_one_way(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box_111: Oracle | None,
) -> None:
    told = {"description": "How a page is published.", "upload_date": "2026-10-16"}
    video = {"type": "video", "youtube_id": "dQw4w9WgXcQ", **told}
    film = {"type": "video_gallery", "items": [{"youtube_id": "dQw4w9WgXcQ", **told}]}
    blank = {"type": "video", "youtube_id": "dQw4w9WgXcQ", "description": " ", "upload_date": ""}
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([video, film, blank]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    assert stored[0]["description"] == told["description"]
    assert stored[1]["items"][0]["upload_date"] == told["upload_date"]
    assert not {"description", "upload_date"} & stored[2].keys()
    if old_box_111 is None:
        return
    verdicts = old_box_111(stored)
    assert verdicts[0] == {"refused": ["video.description", "video.upload_date"]}, verdicts[0]
    assert verdicts[1] == {
        "refused": ["video_gallery.items.0.description", "video_gallery.items.0.upload_date"]
    }, verdicts[1]
    assert "ok" in verdicts[2], verdicts[2]


# ── v1.1.3's one-way door: a film's caption switch and the page that features it (0447) ──────
#
# Two new KEYS on a Video block and on a gallery film (`show_title`, AC-1; `featured_in`, AC-5),
# both `extra="forbid"` in 1.1.2, so an old box refuses either. A film that sets neither (every
# film stored before 1.1.3) stores no key and rolls back as before.


@pytest.mark.asyncio
async def test_a_film_s_show_title_or_featured_in_is_one_way(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    old_box_113: Oracle | None,
) -> None:
    told = {"show_title": False, "featured_in": "about"}
    video = {"type": "video", "youtube_id": "dQw4w9WgXcQ", "title": "A film", **told}
    film = {"type": "video_gallery", "items": [{"youtube_id": "dQw4w9WgXcQ", **told}]}
    plain = {"type": "video", "youtube_id": "dQw4w9WgXcQ", "title": "A film", "featured_in": ""}
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/toolkit", json=_put_body([video, film, plain]))
    assert resp.status_code == 200, resp.text
    stored = await _stored(db_session)
    assert stored[0]["show_title"] is False and stored[0]["featured_in"] == "about"
    assert stored[1]["items"][0]["featured_in"] == "about"
    assert not {"show_title", "featured_in"} & stored[2].keys()
    if old_box_113 is None:
        return
    verdicts = old_box_113(stored)
    assert verdicts[0] == {"refused": ["video.show_title", "video.featured_in"]}, verdicts[0]
    assert verdicts[1] == {
        "refused": ["video_gallery.items.0.show_title", "video_gallery.items.0.featured_in"]
    }, verdicts[1]
    assert "ok" in verdicts[2], verdicts[2]
