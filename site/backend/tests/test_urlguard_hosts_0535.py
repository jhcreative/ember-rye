"""BACKLOG-0535: the feed SSRF guard admits ASCII hosts only, and global addresses only.

John's ruling (2026-12-02): an internationalised feed host is refused outright, whatever it
resolves to, because the guard and the HTTP client may not agree on its encoding. Refused
at the schema validators (the editor fails fast) and in assert_safe_public_url (every
fetch and every redirect hop). The address test is `not ip.is_global`.

DNS is stubbed to a public address throughout, so a refusal here is the host rule, never a
failed lookup.
"""

from __future__ import annotations

import socket
from typing import Any

import httpx
import pytest
from pydantic import TypeAdapter, ValidationError

from core.integrations import rss
from core.integrations.base import FeedError
from core.integrations.urlguard import UnsafeFeedURL, assert_safe_public_url
from schemas.feed_writes import WrittenFeedBindings
from schemas.feeds import (
    FeedInspectRequest,
    RssFeedBinding,
    validate_feed_binding,
)

_INTERNATIONALISED = [
    "https://ß.example.test/feed",  # a non-ASCII label
    "https://xn--zca.example.test/feed",  # an A-label
    "https://feeds.XN--ZCA.example.test/feed",  # an A-label, upper case
    "https://example。test/feed",  # an ideographic full stop
]


@pytest.fixture
def public_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake(host: str, port: int, *args: Any, **kwargs: Any) -> list[Any]:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake)


@pytest.mark.parametrize("url", _INTERNATIONALISED)
def test_guard_refuses_internationalised_hosts(public_dns: None, url: str) -> None:
    with pytest.raises(UnsafeFeedURL, match="internationalised"):
        assert_safe_public_url(url)


def test_guard_admits_an_ascii_host(public_dns: None) -> None:
    assert_safe_public_url("https://feeds.example.test/feed")


_WRITTEN = TypeAdapter(WrittenFeedBindings)


@pytest.mark.parametrize("url", _INTERNATIONALISED)
def test_schemas_refuse_internationalised_hosts(url: str) -> None:
    # A binding being written (site settings, page create/update) and an inspect request.
    with pytest.raises(ValidationError, match="internationalised"):
        _WRITTEN.validate_python([{"name": "news", "kind": "rss", "url": url}])
    with pytest.raises(ValidationError, match="internationalised"):
        FeedInspectRequest.model_validate({"url": url})


def test_a_stored_binding_reads_whatever_its_host() -> None:
    # The read of a stored row never runs the host rule (the fetch guard refuses it).
    stored = {"name": "news", "kind": "rss", "url": _INTERNATIONALISED[0]}
    binding = validate_feed_binding(stored)
    assert isinstance(binding, RssFeedBinding) and binding.url == _INTERNATIONALISED[0]


@pytest.mark.parametrize(
    "url",
    [
        "https://100.64.0.1/feed",  # shared address space (RFC 6598)
        "https://100.127.255.254/feed",  # shared address space, its last address
        "https://[::ffff:127.0.0.1]/feed",  # IPv4-mapped loopback
        "https://[64:ff9b:1::a00:1]/feed",  # local-use NAT64
        "https://[64:ff9b:1::808:808]/feed",  # local-use NAT64 (RFC 8215): refused, public inside
        "https://[64:ff9b::7f00:1]/feed",  # well-known NAT64 prefix, loopback inside
        "https://[64:ff9b::a9fe:a9fe]/feed",  # well-known NAT64 prefix, metadata inside
        "https://[2002:7f00:1::1]/feed",  # 6to4, loopback inside
        "https://[2002:a00:1::1]/feed",  # 6to4, RFC 1918 inside
    ],
)
def test_guard_refuses_every_non_global_address(url: str) -> None:
    with pytest.raises(UnsafeFeedURL):
        assert_safe_public_url(url)


@pytest.mark.parametrize(
    "url", ["https://[64:ff9b::808:808]/feed", "https://[2002:808:808::1]/feed"]
)
def test_guard_admits_a_translated_public_address(url: str) -> None:
    # The embedded IPv4 decides: a translated public address is a public address.
    assert_safe_public_url(url)


async def test_redirect_hop_to_an_internationalised_host_is_refused(
    public_dns: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The first hop is an ASCII host; it redirects to an internationalised one. The hop
    # is refused before any request reaches the second host.
    requested: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request.url.host)
        if request.url.host == "feeds.example.test":
            return httpx.Response(301, headers={"location": "https://xn--zca.example.test/feed"})
        return httpx.Response(200, content=b"<rss/>")

    real_client = httpx.AsyncClient

    def client(**kwargs: Any) -> httpx.AsyncClient:
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client)
    with pytest.raises(FeedError, match="internationalised"):
        await rss.RssConnector._fetch_bytes(
            "https://feeds.example.test/feed", timeout=5.0, max_bytes=10_000
        )
    assert requested == ["feeds.example.test"]
