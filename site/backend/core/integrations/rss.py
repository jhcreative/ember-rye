"""RSS 2.0 / Atom connector (Plan 1 — universal RSS reader). No secret.

Fetches a feed URL server-side and normalizes it to `FeedItem`s. Three things in
here are load-bearing for safety, each commented where it happens:

  1. SSRF — every URL (including every redirect hop) goes through
     `urlguard.assert_safe_public_url` before a socket is opened.
  2. Resource bounds — an explicit timeout and a byte cap; a slow or enormous
     feed cannot hang the worker or exhaust memory.
  3. Untrusted content — feed item HTML is `bleach`-sanitized before it can be
     rendered raw via `{{{description_html}}}`. Feed bytes are NOT admin-authored;
     this is the one place Tailor renders third-party HTML, so it is the one place
     the "admin is trusted, render raw" assumption does NOT hold.

Parsing uses `defusedxml` (entity-expansion / billion-laughs safe), never the
stdlib XML parser, because the input is untrusted.
"""

from __future__ import annotations

import re
from datetime import datetime
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urljoin, urlsplit

import bleach
import httpx
from defusedxml.ElementTree import fromstring as safe_fromstring

from core.config import get_settings
from core.href import safe_href
from core.integrations.base import MAX_ITEMS_PER_FEED, Connector, FeedError
from core.integrations.urlguard import UnsafeFeedURL, assert_safe_public_url
from schemas.feeds import FeedItem

_MAX_REDIRECTS = 3
_USER_AGENT = "TailorFeedReader/1.0 (+https://github.com/johnhiemstracreative/tailor)"
_ACCEPT = "application/rss+xml, application/atom+xml, application/xml, text/xml, */*"

# Allowlist for the rendered summary HTML. Inline/formatting + links + images
# only — no <script>, <iframe>, <style>, event handlers, or form elements. This
# is the XSS boundary for third-party content.
_ALLOWED_TAGS = [
    "p", "br", "a", "b", "strong", "i", "em", "u", "ul", "ol", "li",
    "blockquote", "h3", "h4", "h5", "h6", "span", "img", "figure", "figcaption",
]
_ALLOWED_ATTRS = {
    "a": ["href", "title", "rel"],
    "img": ["src", "alt", "title"],
    "span": [],
}
# bleach only permits URLs with these schemes in href/src — blocks javascript:,
# data: (sans the explicit allowance below), vbscript:, etc.
_ALLOWED_PROTOCOLS = ["http", "https", "mailto"]


def _local(tag: Any) -> str:
    """Strip the XML namespace, leaving the local tag name (`{ns}item` → `item`).

    `tag` is Any because defusedxml's ElementTree is untyped; `str(tag)` coerces
    it before the split so the return is a real `str` for mypy.
    """
    return str(tag).rsplit("}", 1)[-1]


def _sanitize_html(raw: str) -> str:
    """Bleach a feed item's summary HTML down to the safe allowlist."""
    return str(
        bleach.clean(
            raw or "",
            tags=_ALLOWED_TAGS,
            attributes=_ALLOWED_ATTRS,
            protocols=_ALLOWED_PROTOCOLS,
            strip=True,
        )
    )


def _to_text(raw: str) -> str:
    """Strip all tags to plain text (for `{{description_text}}`)."""
    # tags=[] strip=True removes every tag, leaving the text content. Bleach keeps
    # entities escaped for HTML contexts; we don't unescape here because the value
    # is itself re-escaped by `{{description_text}}` at render time.
    return str(bleach.clean(raw or "", tags=[], strip=True)).strip()


def _parse_date(raw: str | None) -> datetime | None:
    """Best-effort date parse — RFC 822 (RSS) or ISO 8601 (Atom). None if unparseable."""
    if not raw:
        return None
    raw = raw.strip()
    # RSS 2.0 pubDate is RFC 822 ("Tue, 02 Dec 2025 23:37:15 +0000").
    try:
        return parsedate_to_datetime(raw)
    except (TypeError, ValueError):
        pass
    # Atom published/updated is ISO 8601; Python wants +00:00, feeds often use 'Z'.
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def _first_text(el: Any, names: set[str]) -> str:
    """First direct child whose local-name is in `names`, its text (or '')."""
    for child in list(el):
        if _local(child.tag) in names and child.text:
            return str(child.text).strip()
    return ""


def _find_link(el: Any) -> str:
    """Resolve an item's canonical link across RSS (<link>text</link>) and Atom
    (<link rel="alternate" href="...">)."""
    alternate = ""
    for child in list(el):
        if _local(child.tag) != "link":
            continue
        href = child.attrib.get("href")
        if href:  # Atom-style
            rel = child.attrib.get("rel", "alternate")
            if rel == "alternate":
                return str(href)
            alternate = alternate or str(href)
        elif child.text:  # RSS-style
            return str(child.text).strip()
    return alternate


_IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif")
# First <img src="…"> in a chunk of feed HTML — tolerant of attribute order and
# single/double quotes, case-insensitive. A last-resort image source only (D-06).
_IMG_SRC_RE = re.compile(r"""<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']""", re.IGNORECASE)


def _looks_like_image_url(url: str) -> bool:
    """True if the URL path ends in a known image extension. Guards a *typeless*
    <enclosure> — which may equally be a podcast's audio/video — from being treated
    as the lead image (D-06)."""
    return urlsplit(url).path.lower().endswith(_IMAGE_EXTS)


def _media_is_image(child: Any) -> bool:
    """Whether a media:content is an image (vs. video/audio) — by its `medium`/`type`
    hint, else an image-looking URL. (media:thumbnail is always an image, so callers
    route it straight through without this check.)"""
    # Annotated: `child` is Any (defusedxml is untyped), so without these the
    # comparisons below leak Any out of a bool-declared function.
    medium: str = child.attrib.get("medium", "")
    if medium:
        return medium == "image"
    mtype: str = child.attrib.get("type", "")
    if mtype:
        return mtype.startswith("image")
    return _looks_like_image_url(child.attrib.get("url", ""))


def _image_from_group(group: Any) -> str | None:
    """A <media:group> bundles alternate representations (often a video + its poster).
    Prefer the thumbnail; otherwise the first image-typed media:content (D-06)."""
    content: str | None = None
    for child in list(group):
        name = _local(child.tag)
        url = child.attrib.get("url")
        if not url:
            continue
        if name == "thumbnail":
            return str(url)
        if name == "content" and content is None and _media_is_image(child):
            content = str(url)
    return content


def _first_html_img(html: str) -> str | None:
    """First <img> src embedded in an item's content/description HTML — the last-resort
    image source (D-06), used only when no enclosure/media image was declared."""
    if not html:
        return None
    m = _IMG_SRC_RE.search(html)
    return m.group(1) if m else None


def _find_image(el: Any) -> str | None:
    """Pull a lead image from an item's element-level sources, in priority order (D-06):
    1) an image-typed <enclosure>, 2) a direct media:thumbnail/media:content,
    3) a <media:group> (thumbnail, then image-typed content), 4) a *typeless*
    <enclosure> whose URL looks like an image. The content-HTML <img> fallback is
    applied by the caller AFTER this, so a declared image always beats a body image.

    SECURITY: an image URL is third-party (raw feed) content that ends up in a public
    <img src>. It carries the same downstream href-safety posture as `link` (the render
    layer gates it); we do NOT `safe_href` it here — that would also drop the many
    legitimate http:// feed images, and matches this function's prior behaviour.
    """
    # Captured while scanning, then resolved by priority after the loop. A typed image
    # enclosure (highest priority) short-circuits immediately.
    direct_media: str | None = None
    group_image: str | None = None
    typeless_enclosure: str | None = None
    for child in list(el):
        name = _local(child.tag)
        if name == "enclosure":
            url = child.attrib.get("url")
            if not url:
                continue
            etype = child.attrib.get("type", "")
            if etype.startswith("image"):
                return str(url)  # 1 — an explicitly image-typed enclosure wins outright
            if not etype and typeless_enclosure is None and _looks_like_image_url(url):
                typeless_enclosure = str(url)  # 4 — untyped, image-extension only
        elif name in {"content", "thumbnail"} and direct_media is None:  # 2 — media:*
            url = child.attrib.get("url")
            # media:thumbnail is always an image; a direct media:content may be a
            # video/audio (D-14 — NASA's mp4). Only take content when it's actually an
            # image, else a feed's video media:content lands in <img> as a broken image.
            if url and (name == "thumbnail" or _media_is_image(child)):
                direct_media = str(url)
        elif name == "group" and group_image is None:  # 3 — media:group
            group_image = _image_from_group(child)
    return direct_media or group_image or typeless_enclosure


_VIDEO_EXTS = (".mp4", ".webm", ".ogv", ".mov", ".m4v")


def _looks_like_video_url(url: str) -> bool:
    """True if the URL path ends in a known video extension."""
    return urlsplit(url).path.lower().endswith(_VIDEO_EXTS)


def _media_is_video(child: Any) -> bool:
    """Whether a media:content / enclosure is a video — by its `medium`/`type` hint,
    else a video-extension URL."""
    medium: str = child.attrib.get("medium", "")
    if medium:
        return medium == "video"
    mtype: str = child.attrib.get("type", "")
    if mtype:
        return mtype.startswith("video")
    return _looks_like_video_url(child.attrib.get("url", ""))


def _video_from_group(group: Any) -> str | None:
    """First video media:content in a <media:group> (a group often bundles a video
    plus its poster thumbnail — the thumbnail goes to `image`, the video here)."""
    for child in list(group):
        if _local(child.tag) == "content":
            url = child.attrib.get("url")
            if url and _media_is_video(child):
                return str(url)
    return None


def _find_video(el: Any) -> str | None:
    """Pull a video URL from an item's media, in priority order (D-14): a video-typed
    <enclosure>, a direct video media:content, or a <media:group>'s video content.
    None for a plain image/text item.

    The URL is NEVER embedded inline — the render shows a poster (`image`) + a play
    badge that links OUT to the item `link` (John's call) — so no third-party
    `media-src` is opened and the CSP posture is unchanged. Its presence is simply the
    signal that this item is a video."""
    for child in list(el):
        name = _local(child.tag)
        if name == "enclosure":
            url = child.attrib.get("url")
            if not url:
                continue
            etype = child.attrib.get("type", "")
            if etype.startswith("video"):
                return str(url)
            if not etype and _looks_like_video_url(url):
                return str(url)
        elif name == "content" and _media_is_video(child):  # direct media:content
            url = child.attrib.get("url")
            if url:
                return str(url)
        elif name == "group":
            group_video = _video_from_group(child)
            if group_video:
                return group_video
    return None


def _safe_link(raw: str) -> str:
    """Validate a third-party feed `<link>` against the public-href allow-list, or
    blank it.

    SECURITY — Finding-1 boundary (BLOCKS-02, Orly HIGH): `link` is third-party
    content (raw RSS/Atom), NOT admin-authored, so the admin-is-trusted assumption
    does not hold for it — exactly like `description_html` (bleached above). A feed
    item carrying `<link>javascript:alert(1)</link>` would otherwise reach a public
    `<a href>` once the system owns the anchor (the Blocks Media-block path).

    We reuse `core.href.safe_href` — the SINGLE public-href allow-list shared by the
    gallery/inline/Section href rules (one definition to keep airtight, PQ-4) — and
    here we BLANK an unsafe link rather than raise: a hostile link on one item must
    not 500 the whole feed parse (honest-empty for that field, not a half-render).
    A blanked link renders as a plain (un-anchored) title downstream. Note this also
    drops `http://` (non-TLS) links by the allow-list's design — the conservative,
    consistent posture across every public href in Tailor.
    """
    try:
        return safe_href(raw) or ""
    except ValueError:
        return ""


def _item_to_feeditem(el: Any) -> FeedItem:
    description_raw = _first_text(el, {"description", "summary", "content", "encoded"})
    link = _safe_link(_find_link(el))
    return FeedItem(
        title=_first_text(el, {"title"}),
        link=link,
        guid=_first_text(el, {"guid", "id"}) or link,
        description_html=_sanitize_html(description_raw),
        description_text=_to_text(description_raw),
        pub_date=_parse_date(
            _first_text(el, {"pubDate", "published", "updated", "date"}) or None
        ),
        # Element-declared image wins; the first <img> in the body HTML is the
        # last-resort fallback (D-06).
        image=_find_image(el) or _first_html_img(description_raw),
        # A video item's URL — poster+play render, links out; never embedded (D-14).
        video=_find_video(el),
    )


def _parse_feed(content: bytes) -> list[FeedItem]:
    """Parse RSS 2.0 / RSS 1.0 / Atom bytes into FeedItems (newest-first as given)."""
    try:
        root = safe_fromstring(content)
    except Exception as exc:  # defusedxml raises various parse/entity errors
        raise FeedError(f"feed did not parse as XML: {exc}") from exc

    # RSS item lives at channel/item; Atom entry at feed/entry; RSS 1.0 item at
    # the RDF root. We collect any element whose local-name is item|entry anywhere
    # in the tree — tolerant of the three layouts without hard-coding namespaces.
    items: list[FeedItem] = []
    for el in root.iter():
        if _local(el.tag) in {"item", "entry"}:
            items.append(_item_to_feeditem(el))
            if len(items) >= MAX_ITEMS_PER_FEED:
                break
    return items


class RssConnector:
    """Fetch + normalize an RSS/Atom feed. Implements `Connector`."""

    def __init__(self, url: str) -> None:
        self._url = url

    async def fetch(self) -> list[FeedItem]:
        settings = get_settings()
        content = await self._fetch_bytes(
            self._url,
            timeout=settings.FEED_FETCH_TIMEOUT_SECONDS,
            max_bytes=settings.FEED_MAX_BYTES,
        )
        return _parse_feed(content)

    @staticmethod
    async def _fetch_bytes(url: str, *, timeout: float, max_bytes: int) -> bytes:
        """GET `url` with SSRF + size + timeout guards, following redirects manually.

        Redirects are followed by hand (not httpx's follow_redirects) so the SSRF
        guard re-runs on every hop — a feed that 301s to an internal address is
        refused at the hop, not after the connection is made.
        """
        current = url
        # follow_redirects=False: we re-guard each hop ourselves (see above).
        async with httpx.AsyncClient(
            follow_redirects=False,
            timeout=httpx.Timeout(timeout),
            headers={"User-Agent": _USER_AGENT, "Accept": _ACCEPT},
        ) as client:
            for _hop in range(_MAX_REDIRECTS + 1):
                try:
                    assert_safe_public_url(current)  # guard EVERY hop
                except UnsafeFeedURL as exc:
                    raise FeedError(str(exc)) from exc
                try:
                    async with client.stream("GET", current) as resp:
                        if resp.status_code in (301, 302, 303, 307, 308):
                            location = resp.headers.get("location")
                            if not location:
                                raise FeedError("redirect without a Location header")
                            current = urljoin(current, location)
                            continue
                        if resp.status_code >= 400:
                            raise FeedError(f"feed returned HTTP {resp.status_code}")
                        # Read with a hard byte cap so an enormous body can't
                        # exhaust memory; abort the stream the moment we exceed it.
                        chunks: list[bytes] = []
                        total = 0
                        async for chunk in resp.aiter_bytes():
                            total += len(chunk)
                            if total > max_bytes:
                                raise FeedError(f"feed exceeds {max_bytes}-byte cap")
                            chunks.append(chunk)
                        return b"".join(chunks)
                except httpx.HTTPError as exc:
                    raise FeedError(f"feed fetch failed: {exc}") from exc
            raise FeedError(f"too many redirects (>{_MAX_REDIRECTS})")


def _assert_is_connector() -> Connector:
    # Cheap structural check that RssConnector satisfies the Protocol (caught by
    # mypy too; this keeps it honest if the Protocol changes).
    return RssConnector("https://example.com/feed")
