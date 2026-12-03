"""BACKLOG-0427 — `mailto:` in prose links, and only there (Orly's ruling, RTS-6).

`core.href.safe_inline_href` is `safe_href` plus ONE plain mailto: address. These tests hold
both halves: the shapes the mail rule accepts and every shape it refuses (headers, a second
recipient, percent-escapes, whitespace, scheme case, a malformed address), and that every
other href field still goes through `safe_href` unchanged, so a mailto: there is still a 422.
"""

from __future__ import annotations

import re
import uuid
from typing import Any

import httpx
import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.href import safe_href, safe_inline_href
from models import Page
from schemas.blocks import PageBlock

_MSG = "a mailto: link is 'mailto:' (lowercase) and one plain address"


@pytest.mark.parametrize(
    "ok",
    [
        "mailto:create@johnhiemstra.com",
        "mailto:a@b.co",
        "mailto:first.last+tag@mail.example.co.uk",
        "mailto:x_y-z@sub-domain.example.org",
        "mailto:" + "a" * 64 + "@example.com",
    ],
)
def test_inline_href_accepts_one_plain_address(ok: str) -> None:
    assert safe_inline_href(ok) == ok
    assert safe_inline_href(f"  {ok}  ") == ok  # trimmed, like safe_href


@pytest.mark.parametrize("ok", ["https://example.com/p", "/services/web", "#section", "/", "#"])
def test_inline_href_accepts_everything_safe_href_accepts(ok: str) -> None:
    assert safe_inline_href(ok) == safe_href(ok) == ok


@pytest.mark.parametrize("blank", [None, "", "   "])
def test_inline_href_blank_is_no_link(blank: str | None) -> None:
    assert safe_inline_href(blank) is None


@pytest.mark.parametrize(
    "bad",
    [
        # headers (RFC 6068 hfields): cc/bcc/subject/body pre-fill the visitor's mail client
        "mailto:a@b.co?cc=x@y.co",
        "mailto:a@b.co?subject=hi",
        "mailto:a@b.co?",
        "mailto:?to=a@b.co",
        "mailto:a@b.co&bcc=x@y.co",
        # a second recipient
        "mailto:a@b.co,c@d.co",
        "mailto:a@b.co;c@d.co",
        # percent-escapes: an encoded CR/LF header injection, an encoded `?`
        "mailto:a%0D%0Abcc:x@y.co",
        "mailto:a@b.co%0D%0ABcc:x@y.co",
        "mailto:a@b.co%3Fcc=x@y.co",
        "mailto:a%40b.co",
        # whitespace and control characters inside the address
        "mailto:a @b.co",
        "mailto:a@b.co\r\nBcc:x@y.co",
        "mailto:a@b.co\tx",
        "mailto:a\x00@b.co",
        "mailto:a\x7f@b.co",
        # scheme case tricks: one literal spelling only
        "MAILTO:a@b.co",
        "Mailto:a@b.co",
        "mailTo:a@b.co",
        # not an address
        "mailto:",
        "mailto:a@b",
        "mailto:a",
        "mailto:@b.co",
        "mailto:a@",
        "mailto:a@@b.co",
        "mailto:a@b@c.co",
        "mailto:.a@b.co",
        "mailto:a.@b.co",
        "mailto:a..b@c.co",
        "mailto:a@-b.co",
        "mailto:a@b-.co",
        "mailto:a@b..co",
        "mailto:a@.b.co",
        "mailto:a@b.c",
        "mailto:a@b.c0",
        "mailto:a@b.co.",
        'mailto:"a"@b.co',
        "mailto:a@[127.0.0.1]",
        "mailto:josé@b.co",
        "mailto:" + "a" * 65 + "@example.com",
        "mailto:a@" + "b" * 64 + ".co",
        "mailto:a@b." + "c" * 64,
        "mailto:a@" + ".".join(["b" * 63] * 4) + ".co",  # > 254
        "mailto://a@b.co",
    ],
)
def test_inline_href_refuses_every_other_mailto(bad: str) -> None:
    with pytest.raises(ValueError, match="mailto: link is 'mailto:' \\(lowercase\\)"):
        safe_inline_href(bad)


@pytest.mark.parametrize(
    "bad", ["javascript:alert(1)", "data:text/html,x", "http://x.co", "//evil.co", "tel:+15551234"]
)
def test_inline_href_refuses_what_safe_href_refuses(bad: str) -> None:
    # tel: is not admitted (a follow-up in BACKLOG-0427), and gets the allow-list message.
    with pytest.raises(ValueError, match="href"):
        safe_inline_href(bad)


def test_safe_href_is_unchanged_and_still_refuses_mailto() -> None:
    with pytest.raises(ValueError, match="https:// or a site-relative path"):
        safe_href("mailto:a@b.co")


# ── the schema: prose runs take it, destinations do not ─────────────────────────────────────

_ADAPTER: TypeAdapter[Any] = TypeAdapter(PageBlock)
_MAIL = "mailto:create@johnhiemstra.com"


def _run(href: str) -> dict[str, Any]:
    return {"type": "text", "text": "create@johnhiemstra.com", "marks": [], "href": href}


def _section(href: str) -> dict[str, Any]:
    return {
        "type": "section",
        "headline": {"type": "h2", "inlines": [{"text": "Contact"}]},
        "content": [
            {"type": "p", "inlines": [{"type": "text", "text": "Write to "}, _run(href)]},
            {"type": "ul", "items": [{"type": "li", "inlines": [_run(href)]}]},
        ],
    }


def test_a_section_paragraph_and_list_item_link_a_mailto() -> None:
    dumped = _ADAPTER.dump_python(_ADAPTER.validate_python(_section(_MAIL)), mode="json")
    assert dumped["content"][0]["inlines"][1]["href"] == _MAIL
    assert dumped["content"][1]["items"][0]["inlines"][0]["href"] == _MAIL


def test_a_smallprint_links_a_mailto() -> None:
    block = {"type": "smallprint", "inlines": [{"type": "text", "text": "Ask "}, _run(_MAIL)]}
    dumped = _ADAPTER.dump_python(_ADAPTER.validate_python(block), mode="json")
    assert dumped["inlines"][1]["href"] == _MAIL


def test_a_section_run_with_a_header_mailto_is_refused() -> None:
    with pytest.raises(ValidationError, match=re.escape(_MSG)):
        _ADAPTER.validate_python(_section("mailto:a@b.co?cc=x@y.co"))


@pytest.mark.parametrize(
    "block",
    [
        {"type": "signup", "title": "Join", "redirect_url": _MAIL},
        {"type": "section", "content": [{"type": "cta", "label": "Mail", "href": _MAIL}]},
        {"type": "blockquote", "quote": "Q", "source_url": _MAIL},
    ],
    ids=["signup.redirect_url", "section.cta.href", "blockquote.source_url"],
)
def test_a_destination_href_still_refuses_a_mailto(block: dict[str, Any]) -> None:
    with pytest.raises(ValidationError, match="https:// or a site-relative path"):
        _ADAPTER.validate_python(block)


# ── the real PUT ─────────────────────────────────────────────────────────────────────────


async def _seed(db_session: AsyncSession) -> None:
    db_session.add(
        Page(
            id=uuid.uuid4(),
            slug="contact",
            title="Contact",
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


def _put(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "title": "Contact",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": blocks,
    }


@pytest.mark.asyncio
async def test_a_section_put_round_trips_a_mailto_run(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session)
    async with admin_client as client:
        resp = await client.put("/api/pages/contact", json=_put([_section(_MAIL)]))
        assert resp.status_code == 200, resp.text
        assert resp.json()["blocks"][0]["content"][0]["inlines"][1]["href"] == _MAIL
        refused = await client.put(
            "/api/pages/contact", json=_put([_section("mailto:a@b.co,c@d.co")])
        )
        assert refused.status_code == 422, refused.text
        assert _MSG in refused.text
        redirect = await client.put(
            "/api/pages/contact",
            json=_put([{"type": "signup", "title": "Join", "redirect_url": _MAIL}]),
        )
        assert redirect.status_code == 422, redirect.text
    db_session.expire_all()
    row = (await db_session.execute(select(Page).where(Page.slug == "contact"))).scalar_one()
    stored: list[dict[str, Any]] = list(row.blocks or [])
    assert stored[0]["content"][0]["inlines"][1]["href"] == _MAIL
    assert stored[0]["content"][1]["items"][0]["inlines"][0]["href"] == _MAIL


@pytest.mark.parametrize("edge", ["﻿mailto:a@b.co", "\u0085mailto:a@b.co", "mailto:a@b.co﻿"])
def test_inline_href_trims_ascii_whitespace_only(edge: str) -> None:
    """PR review, Low-1: a non-ASCII space at an end is not trimmed, on the server or the client
    (mailto.test.ts holds the same three), so both refuse the value and give the same verdict."""
    with pytest.raises(ValueError):
        safe_inline_href(edge)
