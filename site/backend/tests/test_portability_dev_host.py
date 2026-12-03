"""BACKLOG-0215 — a pasted dev-host media URL never rides an export to another host.

The incident: `http://localhost:8627/api/media/speaker-….jpg?w=900` in the RSB home page's
About code block loaded locally (the other instance was up), passed every local gate, rode the
export verbatim, and was a broken image on rockstarblends.com. These tests pin the rewrite at
both ends of Path P, and — just as important — what it must NOT touch.
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.dev_host import normalize_dev_host_media
from core.portability.export import CLI_OPERATOR, build_export
from core.portability.importer import apply_import, verify_importable
from models.pages import Page
from tests.test_portability_import import _minimal_export, _write_export_dir

_INCIDENT = "http://localhost:8627/api/media/speaker-heather.jpg?w=900"
_RELATIVE = "/api/media/speaker-heather.jpg?w=900"


def _code_page(html: str, slug: str = "home") -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "slug": slug,
        "title": slug.title(),
        "status": "published",
        "blocks": [{"type": "code", "html": html, "js": "", "scss": ""}],
    }


# --- the pure rewrite -------------------------------------------------------


def test_the_incident_url_is_made_relative_and_reported() -> None:
    export = _minimal_export()
    export["content"]["pages"] = [_code_page(f'<img src="{_INCIDENT}" alt="Heather">')]

    rewrites = normalize_dev_host_media(export)

    assert export["content"]["pages"][0]["blocks"][0]["html"] == (
        f'<img src="{_RELATIVE}" alt="Heather">'
    )
    assert len(rewrites) == 1
    line = rewrites[0].line()
    assert "pages 'home'" in line, "the report must name the page"
    assert "blocks[0].html" in line, "the report must name the field"
    assert _INCIDENT in line and _RELATIVE in line, "the report must show before → after"


@pytest.mark.parametrize(
    "origin",
    [
        "http://localhost",
        "https://localhost:8443",
        "http://127.0.0.1:8629",
        "http://0.0.0.0:8693",
        "http://[::1]:8628",
        "HTTP://LOCALHOST:8627",
    ],
)
def test_every_dev_host_shape_is_rewritten(origin: str) -> None:
    export = _minimal_export()
    export["content"]["pages"] = [_code_page(f"{origin}/api/media/x.jpg")]
    assert len(normalize_dev_host_media(export)) == 1
    assert export["content"]["pages"][0]["blocks"][0]["html"] == "/api/media/x.jpg"


@pytest.mark.parametrize(
    "untouched",
    [
        # A real domain may be a deliberate cross-site reference; not ours to change.
        "https://rockstarblends.com/api/media/x.jpg",
        # localhost, but not media — this module fixes the proven-broken shape only.
        "http://localhost:8627/blog/hemp",
        # A host that merely STARTS with localhost is not a dev host.
        "https://localhost.example.com/api/media/x.jpg",
        # Already relative.
        "/api/media/x.jpg",
    ],
)
def test_anything_else_is_left_alone(untouched: str) -> None:
    export = _minimal_export()
    export["content"]["pages"] = [_code_page(f'<a href="{untouched}">x</a>')]
    assert normalize_dev_host_media(export) == []
    assert export["content"]["pages"][0]["blocks"][0]["html"] == f'<a href="{untouched}">x</a>'


def test_css_urls_in_a_site_alteration_and_module_html_are_covered() -> None:
    export = _minimal_export()
    export["content"]["alterations"] = [
        {"key": "rsb-site", "payload": {"css": f"body{{background:url({_INCIDENT})}}"}}
    ]
    export["modules"]["shopdemo"] = {"sellables": [{"description": f"<img src='{_INCIDENT}'>"}]}

    rewrites = normalize_dev_host_media(export)

    assert export["content"]["alterations"][0]["payload"]["css"] == (
        f"body{{background:url({_RELATIVE})}}"
    )
    assert export["modules"]["shopdemo"]["sellables"][0]["description"] == (
        f"<img src='{_RELATIVE}'>"
    )
    assert {r.where for r in rewrites} == {"alterations 'rsb-site'", "module 'shopdemo'"}


def test_the_rewrite_is_idempotent() -> None:
    export = _minimal_export()
    export["content"]["pages"] = [_code_page(_INCIDENT)]
    assert len(normalize_dev_host_media(export)) == 1
    assert normalize_dev_host_media(export) == []


# --- the import boundary (the one that holds the guarantee) -----------------


@pytest.mark.asyncio
async def test_an_export_carrying_the_url_imports_relative_and_names_the_page(
    db_session: AsyncSession, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """An export taken BEFORE the export-side rewrite existed — the RSB case exactly."""
    export = _minimal_export()
    page = _code_page(f'<img src="{_INCIDENT}">')
    export["content"]["pages"] = [page]
    src = _write_export_dir(tmp_path, export, {})

    # Re-read from disk, as the CLI does: the rewrite must not depend on a shared dict.
    loaded = json.loads((src / "export.json").read_text())
    await verify_importable(db_session, loaded, src)
    written = await apply_import(db_session, loaded, src)
    await db_session.commit()

    stored = await db_session.get(Page, uuid.UUID(page["id"]))
    assert stored is not None
    assert stored.blocks[0]["html"] == f'<img src="{_RELATIVE}">'
    assert written["dev_host_media_rewrites"] == 1
    err = capsys.readouterr().err
    assert "REWROTE dev-host media URL" in err and "pages 'home'" in err


@pytest.mark.asyncio
async def test_a_clean_import_reports_zero_not_nothing(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    export = _minimal_export()
    src = _write_export_dir(tmp_path, export, {})
    written = await apply_import(db_session, export, src)
    assert written["dev_host_media_rewrites"] == 0


# --- the export side (keeps the Path P deep-equal honest) ------------------


@pytest.mark.asyncio
async def test_the_export_is_already_relative_and_records_what_it_changed(
    db_session: AsyncSession,
) -> None:
    db_session.add(
        Page(
            id=uuid.uuid4(),
            slug="home",
            title="Home",
            status="published",
            blocks=[{"type": "code", "html": f'<img src="{_INCIDENT}">', "js": "", "scss": ""}],
        )
    )
    await db_session.commit()

    export = await build_export(db_session, caller_role=CLI_OPERATOR)

    page = next(p for p in export["content"]["pages"] if p["slug"] == "home")
    assert page["blocks"][0]["html"] == f'<img src="{_RELATIVE}">'
    assert len(export["dev_host_media_rewrites"]) == 1
    assert "pages 'home'" in export["dev_host_media_rewrites"][0]
