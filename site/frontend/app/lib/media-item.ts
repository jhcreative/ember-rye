// The library row as the media endpoints return it, shared by the Workbench's media surfaces. Moved
// out of routes/workbench.$slug.tsx, which is past its BACKLOG-0233 length limit, when BACKLOG-0342
// added the caption and credit; the route re-exports it, so no import path changed.

export type MediaItem = {
  id: string;
  url: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  /** BACKLOG-0251 — the library's description; null = not written. */
  alt?: string | null;
  /** BACKLOG-0342 — the picture's caption and credit (and link); null = not written. */
  caption?: string | null;
  credit?: string | null;
  credit_url?: string | null;
  /** BACKLOG-0511 — the stable name `/api/media/named/{alias}` resolves; null = unnamed. */
  alias?: string | null;
  created_at: string;
};
