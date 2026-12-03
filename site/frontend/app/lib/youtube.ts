// YouTube URL → 11-char video-id normalization (BLOCKS-12).
//
// A DELIBERATE MIRROR of the backend `core/youtube.py`. The editor parses a pasted URL
// here for instant own-UI feedback (PQ-12), but the persisted value is ALWAYS the id, and
// the backend re-validates the shape regardless of this parse — the client is a
// convenience, never the authority. Keep the two in lockstep: the accepted forms, the
// host allow-list, and the final 11-char shape gate are identical on both sides.
//
// SECURITY POSTURE (matching the backend): this is an allow-list, not a scrubber. A
// non-YouTube host or a malformed id returns null; the editor then blocks the commit. The
// id flows into a `youtube-nocookie.com/embed/{id}` iframe + an `i.ytimg.com/vi/{id}`
// poster, so pinning it to ^[A-Za-z0-9_-]{11}$ means neither URL can be broken out of.

// The canonical id shape — 11 chars of the YouTube base64url alphabet. Final gate.
export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

const PATH_PREFIXES = ["/embed/", "/shorts/", "/v/", "/live/"];

/**
 * Extract the 11-char YouTube id from any accepted form, or return null.
 * Accepts (with/without scheme, www./m., extra query params): a bare id,
 * watch?v=ID, youtu.be/ID, embed/ID, shorts/ID, v/ID, live/ID. Refuses every
 * non-YouTube host and every malformed id.
 */
export function parseYoutubeId(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (v === "") return null;

  // Already a bare id (the normalized stored form, or a hand-typed id).
  if (YOUTUBE_ID_RE.test(v)) return v;

  // The URL constructor needs a scheme; a pasted "youtube.com/…" would otherwise throw.
  const withScheme = v.includes("://") ? v : `https://${v}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null; // allow-list boundary.

  let candidate: string | null = null;
  if (host === "youtu.be" || host === "www.youtu.be") {
    candidate = url.pathname.replace(/^\/+/, "").split("/", 1)[0] || null;
  } else if (url.pathname.replace(/\/+$/, "") === "/watch") {
    candidate = url.searchParams.get("v");
  } else {
    for (const prefix of PATH_PREFIXES) {
      if (url.pathname.startsWith(prefix)) {
        candidate = url.pathname.slice(prefix.length).split("/", 1)[0] || null;
        break;
      }
    }
  }

  if (candidate && YOUTUBE_ID_RE.test(candidate)) return candidate;
  return null;
}
