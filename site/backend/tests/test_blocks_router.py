"""Router-edge integration tests for the Blocks content model (BLOCKS-01 / ADR-0023).

Exercises the page PUT edge that BLOCKS rides (no new router — galleries/feeds parity):
content-mode exclusivity (AC-7), the OQ-1 Code→Blocks start-empty/retain-html semantics,
the AC-8 publish gate, partial-Save non-clobber (AC-9), and the read-back contract (AC-11
shape — content_mode/blocks present on PageRead).

PageUpdate requires title/html/js/scss; a Blocks-mode PUT sends html='' (in Blocks mode a
non-empty html-as-source 422s, AC-7). `_update_body` mirrors the existing test helper.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

# A publish-complete Section in the C-pivot named-slot shape (ADR-0024): a non-empty
# h2 headline + ≥1 non-empty paragraph in the ordered `content` list, no image.
_COMPLETE_SECTION = {
    "type": "section",
    "headline": {"type": "h2", "inlines": [{"text": "Our work"}]},
    "content": [{"type": "p", "inlines": [{"text": "We build small-business sites."}]}],
    "image": None,
}


def _update_body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {"title": "T", "html": "<p>x</p>", "js": "", "scss": ""}
    body.update(overrides)
    return body


async def _seed(db_session: AsyncSession, **over: object) -> Page:
    base: dict[str, object] = {
        "id": uuid.uuid4(),
        "slug": "about",
        "title": "About",
        "html": "<section><h1>About</h1></section>",
        "js": "",
        "scss": "",
        "sort_order": 1,
        "is_home": False,
        "status": "draft",
    }
    base.update(over)
    page = Page(**base)
    db_session.add(page)
    await db_session.commit()
    return page


# ---- AC-11 shape: content_mode/blocks on the read ---------------------------


@pytest.mark.asyncio
async def test_read_carries_content_mode_and_blocks_default(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # Seed an explicit Code-mode page: the read-shape contract (content_mode + blocks
    # present on PageRead) is asserted against a deterministic mode, decoupled from the
    # default-mode value (which migration 0015 flipped to 'blocks').
    await _seed(db_session, content_mode="code")
    async with admin_client as client:
        resp = await client.get("/api/pages/about?preview=1")  # draft read → preview (D-03)
    body = resp.json()
    assert body["content_mode"] == "code"
    assert body["blocks"] == []


# ---- AC-7: exclusivity at the edge ------------------------------------------


@pytest.mark.asyncio
async def test_code_mode_non_empty_blocks_rejected_422_AC7(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # A Code-mode page presented a non-empty blocks stack — incoherent, 422.
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="code", blocks=[_COMPLETE_SECTION]),
        )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_blocks_mode_html_as_source_rejected_422_AC7(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # A page already in Blocks mode, presented a non-empty html as SOURCE — 422
    # (html is compiled-output in Blocks mode, never source).
    await _seed(db_session, content_mode="blocks", html="", blocks=[])
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="blocks", html="<p>source!</p>"),
        )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_blocks_mode_reconcile_blocks_ok_AC7(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session, content_mode="blocks", html="", blocks=[])
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="blocks", html="", blocks=[_COMPLETE_SECTION]),
        )
    assert resp.status_code == 200
    assert resp.json()["blocks"][0]["type"] == "section"


# ---- OQ-1: Code→Blocks switch starts blocks empty, retains html -------------


@pytest.mark.asyncio
async def test_code_to_blocks_switch_starts_empty_retains_html_OQ1(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """OQ-1 (a): flipping a populated Code page to Blocks starts blocks empty and
    keeps the existing html as a recoverable artifact (flip back to recover)."""
    original_html = "<section><h1>About</h1><p>authored in code</p></section>"
    await _seed(db_session, html=original_html, content_mode="code")
    async with admin_client as client:
        # The switch request round-trips the existing html buffer (the artifact) — it
        # is retained, NOT treated as source, and blocks starts empty.
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="blocks", html=original_html),
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["content_mode"] == "blocks"
    assert body["blocks"] == []  # started empty
    # The html artifact is retained on the row (recoverable by flipping back).
    row = (await db_session.execute(select(Page).where(Page.slug == "about"))).scalar_one()
    assert row.html == original_html


@pytest.mark.asyncio
async def test_code_to_blocks_switch_applies_authored_blocks(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """The Code→Blocks switch must APPLY blocks the operator authored in the same
    editing session (BLOCKS-03 instance-truth round-trip): the editor flips
    content_mode→'blocks' and saves the authored stack together on navigate. The old
    switch path unconditionally zeroed blocks, discarding the just-typed content.

    OQ-1 (a) is preserved (test_code_to_blocks_switch_starts_empty_retains_html_OQ1):
    a switch with NO authored blocks still starts empty and retains the html. This
    case is additive — a switch WITH authored blocks keeps them."""
    original_html = "<section><h1>About</h1></section>"
    await _seed(db_session, html=original_html, content_mode="code")
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(
                content_mode="blocks", html=original_html, blocks=[_COMPLETE_SECTION]
            ),
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["content_mode"] == "blocks"
    # The authored section survived the switch (not zeroed).
    assert len(body["blocks"]) == 1
    assert body["blocks"][0]["type"] == "section"
    assert body["blocks"][0]["headline"]["inlines"][0]["text"] == "Our work"
    # The html artifact is still retained on the row (OQ-1a unchanged).
    row = (await db_session.execute(select(Page).where(Page.slug == "about"))).scalar_one()
    assert row.html == original_html


@pytest.mark.asyncio
async def test_blocks_to_code_switch_clears_blocks_AC7(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # Switching Blocks→Code makes the (last compiled) html authoritative and clears
    # the now-non-authoritative blocks stack.
    blocks = [_COMPLETE_SECTION]
    await _seed(db_session, content_mode="blocks", html="<p>compiled</p>", blocks=blocks)
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="code", html="<p>now authoritative</p>"),
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["content_mode"] == "code"
    assert body["blocks"] == []
    assert body["html"] == "<p>now authoritative</p>"


# ---- AC-8: publish gate (Section contract at publish, permissive at save) ----


@pytest.mark.asyncio
async def test_save_permits_incomplete_section_AC8(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # A plain save (no status, or status draft) accepts an empty/incomplete Section —
    # the just-created empty Section authors freely (OQ-3). An omitted headline
    # materialises born-occupied-empty (ADR-0024 C-1); content stays [].
    empty_section = {"type": "section"}
    await _seed(db_session, content_mode="blocks", html="", blocks=[])
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="blocks", html="", blocks=[empty_section]),
        )
    assert resp.status_code == 200
    saved = resp.json()["blocks"][0]
    assert saved["content"] == [] and saved["headline"]["inlines"] == []


@pytest.mark.asyncio
async def test_publish_rejects_incomplete_section_naming_index_AC8(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # Publishing a Blocks page whose Section says nothing → 422, and the message names the
    # offending block index. Since 0.9.50-hotfix.1 (ADR-0092) the headline is optional, so
    # the incomplete shape is a HEADLINE WITH NO BODY — the case that still says nothing.
    incomplete = {
        "type": "section",
        "headline": {"type": "h2", "inlines": [{"text": "A heading with nothing under it"}]},
        "content": [],
    }
    await _seed(db_session, content_mode="blocks", html="", blocks=[incomplete])
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="blocks", html="", status="published"),
        )
    assert resp.status_code == 422
    body = resp.json()
    assert body["error"]["code"] == "SECTION_INCOMPLETE"
    assert "block 0" in body["error"]["message"]


@pytest.mark.asyncio
async def test_publish_accepts_complete_section_AC8(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session, content_mode="blocks", html="", blocks=[_COMPLETE_SECTION])
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="blocks", html="", status="published"),
        )
    assert resp.status_code == 200
    assert resp.json()["status"] == "published"


@pytest.mark.asyncio
async def test_publish_code_mode_page_not_gated_by_section_contract_AC8(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # A Code-mode page publishes without any Section gate (the gate is Blocks-only).
    await _seed(db_session, content_mode="code")
    async with admin_client as client:
        resp = await client.put("/api/pages/about", json=_update_body(status="published"))
    assert resp.status_code == 200
    assert resp.json()["status"] == "published"


# ---- AC-9: partial Save never clobbers the other surface ---------------------


@pytest.mark.asyncio
async def test_partial_save_omitting_blocks_leaves_them_unchanged_AC9(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session, content_mode="blocks", html="", blocks=[_COMPLETE_SECTION])
    async with admin_client as client:
        # A body that omits `blocks` and omits `content_mode` — stays Blocks mode,
        # blocks unchanged. html='' (no source) so the edge stays coherent.
        resp = await client.put("/api/pages/about", json=_update_body(html="", title="About v2"))
    assert resp.status_code == 200
    row = (await db_session.execute(select(Page).where(Page.slug == "about"))).scalar_one()
    assert row.blocks == [_COMPLETE_SECTION]
    assert row.content_mode == "blocks"
    assert row.title == "About v2"


@pytest.mark.asyncio
async def test_partial_save_omitting_content_mode_leaves_mode_unchanged_AC9(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session, content_mode="code", html="<p>code body</p>")
    async with admin_client as client:
        resp = await client.put("/api/pages/about", json=_update_body(html="<p>edited</p>"))
    assert resp.status_code == 200
    body = resp.json()
    assert body["content_mode"] == "code"  # unchanged
    assert body["html"] == "<p>edited</p>"


# ---- AC-10 on the wire: the per-page block cap -------------------------------


@pytest.mark.asyncio
async def test_block_cap_enforced_on_the_wire_AC10(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    from schemas.blocks import MAX_BLOCKS_PER_PAGE

    await _seed(db_session, content_mode="blocks", html="", blocks=[])
    too_many = [{"type": "code", "html": ""} for _ in range(MAX_BLOCKS_PER_PAGE + 1)]
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/about",
            json=_update_body(content_mode="blocks", html="", blocks=too_many),
        )
    assert resp.status_code == 422
