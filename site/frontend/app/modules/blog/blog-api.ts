// Blog module — client-side fetch helpers. The PUBLIC index is SERVER-WINDOWED and rendered
// from SSR props (core fetches the module's `/index` endpoint into the mount), so the browser
// needs no client fetch for it — and with the tag filter removed (2026-07-27) there is no
// client-side index fetch left. What remains is the POSTS console (MOD-ADMIN-01 / BLOG-09):
// `GET /api/modules/blog/admin/posts` returns every post under the pillar WITH its tags in ONE
// editor-gated response — the fix for the old per-post tag N+1. Same-origin + session-cookie
// posture (the ProviderAdmin pattern). Wire types are hand-declared here so the file stays free
// of the core generated types (the module posture); the backend Pydantic schemas
// (modules/blog/backend/schemas.py) are the contract.

import { croppedSrc, SQUARE_CROP_ASPECT } from "../../lib/media-url";
import { workbenchFetch } from "../../lib/session-expired";

async function getJson<T>(path: string): Promise<T> {
  const res = await workbenchFetch(path, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`blog api: ${path} → ${res.status}`);
  return (await res.json()) as T;
}

// ── Tag vocabulary for the index tag nav (change #7) ──────────────────────────
// The index tag chips (desktop) + mobile Tags panel offer the vocabulary of tags that
// PUBLISHED posts actually carry. The FILTER is server-side (`/blog?tag=X` SSRs a filtered
// slice); this vocabulary is a PROGRESSIVE ENHANCEMENT fetched client-side and hydrated into
// the chip row — the chips are real `<a href>` that work from the URL regardless, so a vocab
// miss just leaves the row empty, never a broken filter. Reintroduced 2026-07-28 after the old
// The index's tag vocabulary is no longer fetched here at all: it is the blog's OWN posts'
// tags, relayed by core from the windowed `/index` (`nav_tags`, BACKLOG-0199). The site-wide
// `/api/tags` read that fed the old chip row is gone with it.

// ── Posts console (MOD-ADMIN-01, ADR-0047 · BLOG-09 list-with-tags) ───────────
// The Posts console is the blog module's `Editor` surface: a LIST of the pillar's post pages,
// with an in-console `+Post` create-and-navigate. Blog is a NO-TABLE module (ADR-0039) — a post
// IS a core child page — so the console reads the module's editor-gated list-with-tags endpoint
// (one call, all statuses, tags batched) and composes core's page-create for `+Post`.

/** A post row for the console table: title · date · status · tags (AC-MA1.07). */
export interface PostListRow {
  pageId: string;
  slug: string;
  title: string;
  status: string;
  /** The post's PUBLISH date, formatted for display (falls back to created for a draft). */
  dateLabel: string;
  /** The same date as ISO-8601 — what the column SORTS on (BACKLOG-0212 AC-2). The label is
   *  "Sep 3, 2026", which sorts April before September whatever the year. */
  dateSort: string;
  /** A 1:1 crop of the post's effective cover (the public card's rule), or null. */
  coverUrl: string | null;
  /** Tag NAMES on the post (from the single list-with-tags response). */
  tags: string[];
}

interface AdminPostRowWire {
  page_id: string;
  slug: string;
  title: string;
  status: string;
  created_at: string;
  published_at: string | null;
  tags: string[];
  card_media_id?: string | null;
  card_focal_x?: number | null;
  card_focal_y?: number | null;
}

interface AdminPostListWire {
  items: AdminPostRowWire[];
}

/** A short, locale-formatted date for the list. An unparseable value degrades to the raw
 *  string rather than "Invalid Date". */
function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** One ISO-8601 shape for every row, so the column's string compare IS time order. An
 *  unparseable value stays raw (and sorts among the strings) rather than becoming "Invalid Date". */
function isoOrRaw(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString();
}

/** A short unique suffix so repeated `+Post` clicks never collide on slug within the
 *  pillar (a post's slug need only be unique among its siblings). */
function uniqueSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

/**
 * Every post under the pillar, as console rows — in ONE editor-gated request (BLOG-09 AC-09.03).
 * Replaces the old N+1 (list `/api/pages`, then one detail fetch PER post for its tags): the
 * `/admin/posts` endpoint returns every post (any status — the editor manages drafts) with its
 * tag names already batched server-side. Same-origin fetch carries the editor session cookie;
 * an anonymous caller gets 401 (AC-09.04), which surfaces as the console's error state.
 */
export async function fetchPostRows(): Promise<PostListRow[]> {
  const data = await getJson<AdminPostListWire>("/api/modules/blog/admin/posts");
  return data.items.map((r) => ({
    pageId: r.page_id,
    slug: r.slug,
    title: r.title,
    status: r.status,
    // The console's date is the PUBLISH date, not the create date (John, 2026-07-28). It used
    // to read `created_at`, so every seeded/imported post showed its import day rather than
    // when it was published — the same defect already fixed on the public index card
    // (commit 7c42705), and the G1 gap BLOG-06 exists to close. `published_at` is the right
    // one precisely because it does NOT move: core stamps it once on the first
    // draft->published transition and a plain Save never touches it.
    //
    // coalesce to `created_at` — the same fallback the backend uses for ordering
    // (posts.py `func.coalesce(Page.published_at, Page.created_at)`) — so a draft, or a
    // published row from before the backfill, still shows a real date instead of an em dash.
    dateLabel: formatDate(r.published_at ?? r.created_at),
    dateSort: isoOrRaw(r.published_at ?? r.created_at),
    // 400 is the smallest width the crop path serves (`CROP_WIDTHS`); any other width comes
    // back UNCROPPED. The 90px cell shows it at ~2× for a retina screen.
    coverUrl: r.card_media_id
      ? croppedSrc(r.card_media_id, 400, r.card_focal_x, r.card_focal_y, SQUARE_CROP_ASPECT)
      : null,
    tags: r.tags,
  }));
}

/**
 * `+Post` create-and-navigate (AC-MA1.08): create the core CHILD page under the pillar
 * (via core page-create, with the `under_module_pillar` opt-in past the ADR-0047
 * backstop), then return the new slug so the caller routes into its editor. Blog is
 * no-table, so there is nothing else to seed — the page IS the post.
 */
export async function createPost(pillarSlug: string): Promise<string> {
  const slug = `untitled-post-${uniqueSuffix()}`;
  const res = await workbenchFetch("/api/pages", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      slug,
      title: "Untitled post",
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: pillarSlug,
      under_module_pillar: true,
    }),
  });
  if (!res.ok) {
    throw new Error(`Could not create the post (HTTP ${res.status}).`);
  }
  const page = (await res.json()) as { slug: string };
  return page.slug;
}
