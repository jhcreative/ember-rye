"""BACKLOG-0539: the last editor's name is an editor's fact, not a public one.

The invariant: who operates or edits a site is not published. `last_edited_by_display_name`
is read only by the Workbench's authorship footer, which loads the page as a signed-in
preview; nothing public renders it. So an anonymous read carries it as null, whoever saved
the page, and the signed-in preview read still carries the name, operators included.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import make_role_client

_SAVE = {
    "title": "Field Notes",
    "html": "<p>x</p>",
    "js": "",
    "scss": "",
    "content_mode": "code",
    "status": "published",
}


@pytest.mark.parametrize("role", ["agency", "admin", "editor"])
async def test_an_anonymous_read_names_no_last_editor(
    role: str,
    db_session: AsyncSession,
    anon_client: httpx.AsyncClient,
    _override_get_session_dep: None,
) -> None:
    operator = await make_role_client(
        db_session, role, f"{role}.saver@example.test", first_name="Pat", last_name="Quell"
    )
    async with operator as client:
        assert (
            await client.post("/api/pages", json={"slug": "field-notes", "title": "Field Notes"})
        ).status_code == 201
        saved = await client.put("/api/pages/field-notes", json=_SAVE)
        assert saved.status_code == 200, saved.text
        # The signed-in preview read (the Workbench's load) still names the last editor.
        preview = await client.get("/api/pages/field-notes", params={"preview": 1})
        assert preview.status_code == 200, preview.text
        assert preview.json()["last_edited_by_display_name"] == {
            "first_name": "Pat",
            "last_name": "Quell",
        }

    async with anon_client as client:
        public = await client.get("/api/pages/field-notes")
    assert public.status_code == 200, public.text
    assert public.json()["last_edited_by_display_name"] is None
