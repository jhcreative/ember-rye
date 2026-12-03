"""YouTube URL → 11-char video-id normalization (BLOCKS-12).

ONE source of truth for "what is a YouTube video id" on the backend edge. The editor
parses a pasted URL client-side (app/lib/youtube.ts — a deliberate mirror) for instant
feedback, but the persisted value is ALWAYS re-derived/re-validated here: the client is
a convenience, never the authority (the VideoBlock schema re-checks the stored id shape).

SECURITY POSTURE — this is an allow-list, not a scrubber. We refuse everything that is
not a recognized YouTube URL form (or a bare id), returning None; the caller then 422s.
That matters because the id flows into a `youtube-nocookie.com/embed/{id}` iframe src and
an `i.ytimg.com/vi/{id}/…` poster: constraining it to `^[A-Za-z0-9_-]{11}$` means the
downstream URL cannot be broken out of (no `/`, `?`, `#`, `"` or whitespace can survive
the final shape gate), and a non-YouTube host can never reach the embed path. Vimeo,
Loom, self-hosted, arbitrary https — all refused by decision (ADR-0035).
"""

from __future__ import annotations

import re
from urllib.parse import parse_qs, urlparse

# The canonical id shape. 11 chars of the YouTube base64url alphabet. This is the FINAL
# gate every candidate passes through, so any extracted segment carrying trailing junk
# (an extra char, a stray `/`) fails closed rather than being truncated to look valid.
YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")

# Hosts we recognize as YouTube. Anything else → None (the allow-list boundary). We accept
# the nocookie host too so a already-privacy-hardened embed URL round-trips to the same id.
_YOUTUBE_HOSTS = frozenset(
    {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "youtu.be",
        "www.youtu.be",
        "youtube-nocookie.com",
        "www.youtube-nocookie.com",
    }
)

# Path forms that carry the id as the segment immediately after the prefix.
_PATH_PREFIXES = ("/embed/", "/shorts/", "/v/", "/live/")


def parse_youtube_id(value: str | None) -> str | None:
    """Extract the 11-char YouTube id from any accepted form, or return None.

    Accepts (with or without scheme, `www.`/`m.`, and extra query params):
      - a bare 11-char id
      - youtube.com/watch?v=ID
      - youtu.be/ID
      - youtube.com/embed/ID, /shorts/ID, /v/ID, /live/ID
    Refuses every non-YouTube host and every malformed id (returns None → caller 422s).
    """
    if not value:
        return None
    v = value.strip()
    if not v:
        return None

    # A value that is ALREADY a bare id (the normalized stored form, or a hand-typed id).
    if YOUTUBE_ID_RE.match(v):
        return v

    # urlparse only fills `.hostname` when a scheme is present; a pasted "youtube.com/…"
    # would otherwise land entirely in `.path`. Prepend a scheme so the host is parsed.
    if "://" not in v:
        v = "https://" + v
    try:
        parsed = urlparse(v)
    except ValueError:
        return None

    host = (parsed.hostname or "").lower()
    if host not in _YOUTUBE_HOSTS:
        return None  # allow-list boundary — a non-YouTube link never reaches the embed.

    candidate: str | None = None
    if host in ("youtu.be", "www.youtu.be"):
        # youtu.be/<id>[/…] — the id is the first path segment.
        candidate = parsed.path.lstrip("/").split("/", 1)[0] or None
    elif parsed.path.rstrip("/") == "/watch":
        # /watch?v=<id> — the id is the `v` query param.
        v_params = parse_qs(parsed.query).get("v")
        candidate = v_params[0] if v_params else None
    else:
        for prefix in _PATH_PREFIXES:
            if parsed.path.startswith(prefix):
                candidate = parsed.path[len(prefix) :].split("/", 1)[0] or None
                break

    if candidate and YOUTUBE_ID_RE.match(candidate):
        return candidate
    return None
