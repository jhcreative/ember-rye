"""Plan 1 — universal RSS reader: connector, SSRF guard, cache, data endpoint.

Covers the safety-critical behaviors the plan calls non-negotiable:
  - SSRF guard rejects http / loopback / private / link-local (metadata) hosts.
  - Feed item HTML is bleach-sanitized (no <script> survives) — the XSS boundary.
  - Cache: fresh-within-TTL, single-flight, stale-while-error, cold error.
  - Endpoint honest-status: ok / empty / error, and binding/URL never caller-supplied.

No network is touched: SSRF cases use literal IPs (no DNS), connector behavior is
faked, and the parser is exercised against in-memory XML bytes.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from core.integrations import cache as feed_cache
from core.integrations.base import FeedError
from core.integrations.rss import _parse_feed, _sanitize_html
from core.integrations.urlguard import UnsafeFeedURL, assert_safe_public_url
from models import SiteSettings
from schemas.feeds import FeedItem

# ---- SSRF guard -----------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "http://1.1.1.1/feed",  # scheme not https
        "ftp://1.1.1.1/feed",  # scheme not https
        "https://127.0.0.1/feed",  # loopback
        "https://10.0.0.1/feed",  # private (RFC 1918)
        "https://192.168.1.1/feed",  # private
        "https://169.254.169.254/latest/meta-data/",  # link-local — cloud metadata
        "https://[::1]/feed",  # IPv6 loopback
        "https://0.0.0.0/feed",  # unspecified
    ],
)
def test_ssrf_guard_rejects_unsafe(url: str) -> None:
    with pytest.raises(UnsafeFeedURL):
        assert_safe_public_url(url)


def test_ssrf_guard_allows_public() -> None:
    # Literal public IP — getaddrinfo resolves it without a DNS lookup.
    # Returns None (does not raise) for a safe URL; the call not raising is the pass.
    assert_safe_public_url("https://1.1.1.1/feed")


# ---- Parser + sanitization (the XSS boundary) -----------------------------

_RSS = b"""<?xml version="1.0"?>
<rss version="2.0"><channel><title>Bionic Bloom</title>
<item><title>Grand Opening</title><link>https://ex.com/event/go</link><guid>g-1</guid>
<description><![CDATA[<p>Join <a href="https://x.com">us</a></p><script>alert(1)</script>]]></description>
<pubDate>Tue, 02 Dec 2025 23:37:15 +0000</pubDate></item>
</channel></rss>"""

_ATOM = b"""<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>F</title>
<entry><title>Atom Item</title><link rel="alternate" href="https://a.com/x"/>
<id>id-1</id><summary>hi &lt;i&gt;there&lt;/i&gt;</summary>
<published>2026-04-20T09:00:00Z</published></entry></feed>"""


def test_rss_parse_and_sanitize() -> None:
    items = _parse_feed(_RSS)
    assert len(items) == 1
    it = items[0]
    assert it.title == "Grand Opening"
    assert it.link == "https://ex.com/event/go"
    assert it.guid == "g-1"
    assert it.pub_date is not None and it.pub_date.year == 2025
    # XSS boundary: the <script> tag must not survive into rendered HTML.
    assert "<script>" not in it.description_html
    assert "<a href=" in it.description_html  # safe markup preserved


# Finding-1 boundary (BLOCKS-02, Orly HIGH): a third-party feed <link> must be
# vetted against the public-href allow-list at the rss.py boundary — an unsafe
# scheme is blanked (not raised: one hostile item must not 500 the whole parse),
# a safe https link survives. This mirrors how description_html is bleached. It is
# the layer-1 control behind the system-owned <a> in the Blocks Media-block.
_RSS_UNSAFE_LINKS = b"""<?xml version="1.0"?>
<rss version="2.0"><channel><title>F</title>
<item><title>JS</title><link>javascript:alert(document.cookie)</link></item>
<item><title>Data</title><link>data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;</link></item>
<item><title>VB</title><link>vbscript:msgbox(1)</link></item>
<item><title>ProtoRel</title><link>//evil.example/x</link></item>
<item><title>HTTP</title><link>http://insecure.example/x</link></item>
<item><title>OK</title><link>https://good.example/x</link></item>
</channel></rss>"""


def test_feed_link_unsafe_scheme_blanked_at_boundary() -> None:
    items = _parse_feed(_RSS_UNSAFE_LINKS)
    by_title = {it.title: it for it in items}
    # Every unsafe scheme is blanked — the value never reaches the downstream <a>.
    assert by_title["JS"].link == ""
    assert by_title["Data"].link == ""
    assert by_title["VB"].link == ""
    assert by_title["ProtoRel"].link == ""
    # http:// (non-TLS) is dropped too — the allow-list's deliberate, consistent
    # posture (https://, '/…', '#…' only), same as every other public href.
    assert by_title["HTTP"].link == ""
    # A safe https link survives untouched (no false-positive blanking).
    assert by_title["OK"].link == "https://good.example/x"
    # No unsafe scheme leaks through ANY item's link.
    for it in items:
        assert not it.link.startswith(("javascript:", "data:", "vbscript:", "http:", "//"))


def test_atom_parse() -> None:
    items = _parse_feed(_ATOM)
    assert len(items) == 1
    assert items[0].title == "Atom Item"
    assert items[0].link == "https://a.com/x"
    assert items[0].guid == "id-1"
    assert items[0].pub_date is not None and items[0].pub_date.month == 4


# D-06 — a feed item's lead image is pulled across the common source shapes, in
# priority order, without grabbing a podcast's audio/video enclosure. Covers the
# three shapes the parser previously missed (media:group, typeless image enclosure,
# body <img>) AND the pre-existing ones (no regression).
_RSS_IMAGES = b"""<?xml version="1.0"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Imgs</title>
<item><title>TypedEnclosure</title><enclosure url="https://c.com/a.jpg" type="image/jpeg"/></item>
<item><title>MediaThumb</title><media:thumbnail url="https://c.com/thumb.png"/></item>
<item><title>MediaContent</title><media:content url="https://c.com/mc.jpg"/></item>
<item><title>Group</title><media:group>\
<media:content url="https://c.com/video.mp4" type="video/mp4"/>\
<media:thumbnail url="https://c.com/poster.jpg"/></media:group></item>
<item><title>GroupImageContent</title><media:group>\
<media:content url="https://c.com/gi.png" medium="image"/></media:group></item>
<item><title>TypelessImg</title><enclosure url="https://c.com/e.png"/></item>
<item><title>TypelessAudio</title><enclosure url="https://c.com/ep.mp3"/></item>
<item><title>BodyImg</title><description><![CDATA[<p>hi</p><img src="https://c.com/body.jpg">]]></description></item>
<item><title>DeclaredBeatsBody</title>\
<enclosure url="https://c.com/declared.jpg" type="image/jpeg"/>\
<description><![CDATA[<img src="https://c.com/body2.jpg">]]></description></item>
<item><title>NoImage</title><description>just text, no image</description></item>
</channel></rss>"""


def test_feed_image_extraction_sources() -> None:
    by = {it.title: it for it in _parse_feed(_RSS_IMAGES)}
    # Pre-existing sources still resolve (no regression).
    assert by["TypedEnclosure"].image == "https://c.com/a.jpg"
    assert by["MediaThumb"].image == "https://c.com/thumb.png"
    assert by["MediaContent"].image == "https://c.com/mc.jpg"
    # media:group — the thumbnail (poster) is preferred over the video content.
    assert by["Group"].image == "https://c.com/poster.jpg"
    # media:group with an image-typed content and no thumbnail.
    assert by["GroupImageContent"].image == "https://c.com/gi.png"
    # A typeless enclosure counts only when the URL looks like an image…
    assert by["TypelessImg"].image == "https://c.com/e.png"
    # …and is ignored for audio/video (never route a podcast file into an <img src>).
    assert by["TypelessAudio"].image is None
    # First <img> in the body HTML is the last-resort fallback.
    assert by["BodyImg"].image == "https://c.com/body.jpg"
    # A declared image beats an embedded body <img>.
    assert by["DeclaredBeatsBody"].image == "https://c.com/declared.jpg"
    # No image anywhere → None (honest-empty).
    assert by["NoImage"].image is None


# D-14 — a video item's URL is pulled into FeedItem.video (poster+play render, links
# OUT; never embedded). Critically, a direct video media:content must NOT land in
# `image` (the NASA mp4-in-<img> bug) — its sibling thumbnail is the poster instead.
_RSS_VIDEOS = b"""<?xml version="1.0"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Vids</title>
<item><title>VideoWithThumb</title>\
<media:content url="https://c.com/clip.mp4" type="video/mp4"/>\
<media:thumbnail url="https://c.com/poster.jpg"/></item>
<item><title>VideoEnclosure</title><enclosure url="https://c.com/e.mp4" type="video/mp4"/></item>
<item><title>VideoOnlyNoPoster</title>\
<media:content url="https://c.com/only.webm" medium="video"/></item>
<item><title>GroupVideo</title><media:group>\
<media:content url="https://c.com/g.mp4" type="video/mp4"/>\
<media:thumbnail url="https://c.com/gposter.jpg"/></media:group></item>
<item><title>TypelessVideoEnclosure</title><enclosure url="https://c.com/te.mov"/></item>
<item><title>PlainImage</title><media:thumbnail url="https://c.com/img.png"/></item>
</channel></rss>"""


def test_feed_video_extraction() -> None:
    by = {it.title: it for it in _parse_feed(_RSS_VIDEOS)}
    # The NASA bug: a direct video media:content must NOT populate image; its sibling
    # thumbnail is the poster, and the mp4 is exposed as `video`.
    assert by["VideoWithThumb"].image == "https://c.com/poster.jpg"
    assert by["VideoWithThumb"].video == "https://c.com/clip.mp4"
    # A video-typed enclosure → video, no image.
    assert by["VideoEnclosure"].video == "https://c.com/e.mp4"
    assert by["VideoEnclosure"].image is None
    # A video with no poster → image None, video set (render shows a play link, no poster).
    assert by["VideoOnlyNoPoster"].image is None
    assert by["VideoOnlyNoPoster"].video == "https://c.com/only.webm"
    # media:group video → poster from the thumbnail, video from the group's content.
    assert by["GroupVideo"].image == "https://c.com/gposter.jpg"
    assert by["GroupVideo"].video == "https://c.com/g.mp4"
    # Typeless enclosure with a video extension → video (guarded), never image.
    assert by["TypelessVideoEnclosure"].video == "https://c.com/te.mov"
    assert by["TypelessVideoEnclosure"].image is None
    # A plain image item carries no video.
    assert by["PlainImage"].image == "https://c.com/img.png"
    assert by["PlainImage"].video is None


def test_sanitize_strips_script_and_handlers() -> None:
    dirty = '<p onclick="evil()">hi</p><script>x</script><iframe src="https://e.com"></iframe>'
    clean = _sanitize_html(dirty)
    assert "<script" not in clean
    assert "<iframe" not in clean
    assert "onclick" not in clean
    assert "hi" in clean


def test_parse_garbage_raises_feederror() -> None:
    with pytest.raises(FeedError):
        _parse_feed(b"this is not xml at all <<<")


# ---- Cache: TTL, single-flight, stale-while-error -------------------------


class _FakeConnector:
    """Counts fetches; can be toggled to fail or to delay (for single-flight)."""

    def __init__(self, items: list[FeedItem], *, fail: bool = False, delay: float = 0.0) -> None:
        self.items = items
        self.fail = fail
        self.delay = delay
        self.calls = 0

    async def fetch(self) -> list[FeedItem]:
        self.calls += 1
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail:
            raise FeedError("upstream down")
        return list(self.items)


@pytest.fixture(autouse=True)
def _clear_cache() -> None:
    feed_cache.clear()


async def test_cache_fresh_within_ttl_skips_refetch() -> None:
    conn = _FakeConnector([FeedItem(title="A")])
    a = await feed_cache.fetch_cached("k1", conn, ttl=3600)
    b = await feed_cache.fetch_cached("k1", conn, ttl=3600)
    assert conn.calls == 1  # second read served from cache
    assert a.items[0].title == "A" and b.items[0].title == "A"
    assert not a.failed and not a.stale


async def test_cache_single_flight() -> None:
    conn = _FakeConnector([FeedItem(title="A")], delay=0.05)
    results = await asyncio.gather(
        *[feed_cache.fetch_cached("k2", conn, ttl=3600) for _ in range(8)]
    )
    assert conn.calls == 1  # exactly one upstream fetch despite 8 concurrent reads
    assert all(r.items[0].title == "A" for r in results)


async def test_cache_stale_while_error() -> None:
    conn = _FakeConnector([FeedItem(title="good")])
    # ttl=0 forces a refresh on every call.
    first = await feed_cache.fetch_cached("k3", conn, ttl=0)
    assert first.items[0].title == "good"
    conn.fail = True
    second = await feed_cache.fetch_cached("k3", conn, ttl=0)
    assert second.failed and second.stale
    assert second.items[0].title == "good"  # last-good served, never fabricated


async def test_cache_cold_error_returns_empty() -> None:
    conn = _FakeConnector([], fail=True)
    out = await feed_cache.fetch_cached("k4", conn, ttl=0)
    assert out.failed and not out.stale
    assert out.items == [] and out.fetched_at is None


# ---- Data endpoint: honest status, binding resolution ---------------------
#
# BIND-01 (2026-08-17): feed bindings moved from page-scoped (`page.feeds`) to
# site-scoped (`site_settings.feeds`) — one registry, referenced by name from any
# page's content. `page_slug` is still an accepted query param (existing
# admin-authored custom-JS may send it — see routers/integrations.py's own docstring
# on the param) but is no longer used for resolution at all; a page doesn't need to
# exist for its slug to be passed here. `test_page_slug_is_accepted_but_ignored`
# below locks that in explicitly.


async def _seed_site_feed(db_session, *, name: str = "news") -> None:
    settings = SiteSettings(
        id=1,
        feeds=[{"name": name, "kind": "rss", "url": "https://feeds.example.com/x", "count": 2}],
    )
    db_session.add(settings)
    await db_session.commit()


def _patch_connector(monkeypatch, connector) -> None:
    monkeypatch.setattr("routers.integrations.get_connector", lambda binding: connector)


async def test_endpoint_ok(monkeypatch, anon_client, db_session) -> None:
    await _seed_site_feed(db_session)
    _patch_connector(monkeypatch, _FakeConnector([FeedItem(title="One"), FeedItem(title="Two")]))
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"page_slug": "updates", "name": "news"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert [i["title"] for i in body["items"]] == ["One", "Two"]


async def test_endpoint_count_truncates(monkeypatch, anon_client, db_session) -> None:
    await _seed_site_feed(db_session)  # binding count=2
    _patch_connector(
        monkeypatch,
        _FakeConnector([FeedItem(title=f"i{n}") for n in range(5)]),
    )
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"page_slug": "updates", "name": "news"})
    assert len(r.json()["items"]) == 2  # truncated to binding.count


async def test_endpoint_empty(monkeypatch, anon_client, db_session) -> None:
    await _seed_site_feed(db_session)
    _patch_connector(monkeypatch, _FakeConnector([]))
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"page_slug": "updates", "name": "news"})
    assert r.json()["status"] == "empty"


async def test_endpoint_error(monkeypatch, anon_client, db_session) -> None:
    await _seed_site_feed(db_session)
    _patch_connector(monkeypatch, _FakeConnector([], fail=True))
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"page_slug": "updates", "name": "news"})
    body = r.json()
    assert body["status"] == "error"
    assert body["items"] == []  # honest — never fabricated


async def test_endpoint_unknown_feed_404(anon_client, db_session) -> None:
    await _seed_site_feed(db_session)
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"page_slug": "updates", "name": "nope"})
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "UNKNOWN_FEED"


async def test_page_slug_is_accepted_but_ignored(monkeypatch, anon_client, db_session) -> None:
    """BIND-01: a garbage/nonexistent page_slug does not 404 — the binding is looked up
    site-wide, not through a page at all. Locks in the new contract explicitly rather than
    leaving it as an absence of a test (the old test_endpoint_unknown_page_404 asserted the
    OPPOSITE, page-scoped behavior this migration deliberately replaced)."""
    await _seed_site_feed(db_session)
    _patch_connector(monkeypatch, _FakeConnector([FeedItem(title="One")]))
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"page_slug": "no-such-page", "name": "news"})
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


async def test_page_slug_omitted_entirely_still_resolves(
    monkeypatch, anon_client, db_session
) -> None:
    """page_slug is optional now (routers/integrations.py) — a caller need not send it at all."""
    await _seed_site_feed(db_session)
    _patch_connector(monkeypatch, _FakeConnector([FeedItem(title="One")]))
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"name": "news"})
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


async def test_refresh_requires_admin(monkeypatch, anon_client, db_session) -> None:
    await _seed_site_feed(db_session)
    async with anon_client as c:
        r = await c.post("/api/feeds/refresh", params={"page_slug": "updates", "name": "news"})
    assert r.status_code == 401


# ---- Inspect endpoint (FEEDS-02b): live discovery for the per-feed composer -----


async def test_inspect_ok_reports_fields_and_sample(monkeypatch, admin_client) -> None:
    _patch_connector(
        monkeypatch,
        _FakeConnector([FeedItem(title="Headline", link="https://x.example/1")]),
    )
    async with admin_client as c:
        r = await c.post("/api/feeds/inspect", json={"url": "https://feeds.example.com/x"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["item_count"] == 1
    assert body["sample"]["title"] == "Headline"
    fields = {f["name"]: f for f in body["fields"]}
    assert fields["title"]["populated"] is True
    assert fields["title"]["example"] == "Headline"
    # A field the feed did NOT provide reads as not-populated (honest discovery).
    assert fields["image"]["populated"] is False


async def test_inspect_offers_the_readable_date_beside_the_iso(monkeypatch, admin_client) -> None:
    # BACKLOG-0315: {{pub_date_text}} is derived from pub_date, so the composer's chip is
    # populated exactly when pub_date is, and its example is the text the page will show.
    _patch_connector(
        monkeypatch,
        _FakeConnector(
            [
                FeedItem(
                    title="Episode",
                    link="https://x.example/1",
                    pub_date=datetime(2026, 7, 23, 23, 30, tzinfo=timezone(timedelta(hours=-5))),
                )
            ]
        ),
    )
    async with admin_client as c:
        r = await c.post("/api/feeds/inspect", json={"url": "https://feeds.example.com/x"})
    names = [f["name"] for f in r.json()["fields"]]
    assert names.index("pub_date_text") == names.index("pub_date") + 1
    fields = {f["name"]: f for f in r.json()["fields"]}
    assert fields["pub_date_text"]["kind"] == "date"
    assert fields["pub_date_text"]["populated"] is True
    assert fields["pub_date_text"]["example"] == "July 24, 2026"
    assert fields["pub_date"]["example"] == "2026-07-23T23:30:00-05:00"


async def test_inspect_readable_date_unpopulated_without_one(monkeypatch, admin_client) -> None:
    _patch_connector(
        monkeypatch, _FakeConnector([FeedItem(title="Undated", link="https://x.example/1")])
    )
    async with admin_client as c:
        r = await c.post("/api/feeds/inspect", json={"url": "https://feeds.example.com/x"})
    fields = {f["name"]: f for f in r.json()["fields"]}
    assert fields["pub_date_text"]["populated"] is False
    assert fields["pub_date_text"]["example"] == ""


async def test_inspect_error_is_honest_not_5xx(monkeypatch, admin_client) -> None:
    # A fetch/guard failure (FeedError — including the re-raised urlguard UnsafeFeedURL)
    # returns status='error' with no sample: never a 5xx, never a fabricated item (PQ-5).
    _patch_connector(monkeypatch, _FakeConnector([], fail=True))
    async with admin_client as c:
        r = await c.post("/api/feeds/inspect", json={"url": "https://feeds.example.com/x"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "error"
    assert body["sample"] is None
    assert all(f["populated"] is False for f in body["fields"])


async def test_inspect_requires_admin(anon_client) -> None:
    async with anon_client as c:
        r = await c.post("/api/feeds/inspect", json={"url": "https://feeds.example.com/x"})
    assert r.status_code == 401


async def test_inspect_rejects_non_https(admin_client) -> None:
    async with admin_client as c:
        r = await c.post("/api/feeds/inspect", json={"url": "http://feeds.example.com/x"})
    assert r.status_code == 422
