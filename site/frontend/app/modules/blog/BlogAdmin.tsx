// The Posts console (MOD-ADMIN-01, ADR-0047) — the blog module's `Editor` surface,
// mounted on the /blog pillar's "Posts" tab. A LIST of the pillar's post pages built to
// the house admin-list pattern (ADR-0031), with an in-console `+Post` that create-and-
// navigates into the new item's editor.
//
// A post IS a core child page (ADR-0039, no-table) — this console does NOT change that.
// It composes core's page list/create so the whole post lifecycle is reachable INSIDE
// Blog, instead of the post being a loose child in All Pages. Client-side fetch (same-
// origin cookie carries the editor session) — the ProviderAdmin posture. The same shape
// as the Ecom Products console; the only differences are the columns and the item noun
// (ADR-0047 §6 — one pattern, two calibrations).
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { Badge } from "../../components/primitives/Badge";
import { Button } from "../../components/primitives/Button";
import { Cluster } from "../../components/primitives/Cluster";
import { Table } from "../../components/primitives/Table";
import type { TableColumn } from "../../components/primitives/Table";
import type { ModuleEditorProps } from "../types";
import { createPost, fetchPostRows, type PostListRow } from "./blog-api";
import styles from "./BlogAdmin.module.scss";

type Status = "loading" | "ready" | "error";

export function BlogAdmin({ pillarSlug }: ModuleEditorProps) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<Status>("loading");
  const [rows, setRows] = useState<PostListRow[]>([]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      // BLOG-09 — one editor-gated list-with-tags call (no per-post N+1). The endpoint
      // resolves the blog pillar server-side, so no pillar arg is needed here.
      setRows(await fetchPostRows());
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // +Post create-and-navigate (AC-MA1.08): make the child page, then route straight into
  // the new item's editor. The list is left behind, so no reload is needed here.
  const onAdd = useCallback(async () => {
    setCreating(true);
    setCreateError(null);
    try {
      const slug = await createPost(pillarSlug);
      navigate(`/workbench/${slug}`);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "Could not create the post.");
      setCreating(false);
    }
  }, [pillarSlug, navigate]);

  // Loading is the Table's own skeleton (BACKLOG-0451, PQ-33), drawn below: the toolbar and six
  // rows in these columns' shapes, not an empty box the table then snaps into.
  if (status === "error") {
    return (
      <p className={styles.state} role="alert">
        The posts could not be loaded.
      </p>
    );
  }

  // Every column left of Tags holds a fixed floor at least as wide as anything it can show, so
  // the skeleton's columns are the loaded columns and nothing moves sideways when the posts land
  // (BACKLOG-0451 AC-2, John 2026-10-31: fixed widths). Measured: the auto widths moved Status,
  // Published and Tags up to 350px on arrival. Tags is last, so its own width moves nothing.
  // Each floor is border-box: the content plus the cell's 0.875rem a side (workbench.scss).
  const columns: TableColumn<PostListRow>[] = [
    // BACKLOG-0212 — the THUMBNAIL leads (John, 2026-09-23: "put thumbnail column first on left,
    // then title"). Column 0 is the Table's row-activate button, so the cell carries the title
    // as hidden text: the button's accessible name is the post, not an image. The crop is the
    // public card's cover, square, so the list shows what a reader sees.
    {
      key: "cover",
      header: "",
      skeleton: "thumb",
      cell: (p) => (
        <>
          {p.coverUrl ? (
            <img className={styles.thumb} src={p.coverUrl} alt="" width={90} height={90} loading="lazy" />
          ) : (
            <span className={styles.thumbEmpty} aria-hidden="true" />
          )}
          <span className={styles.srName}>{p.title}</span>
        </>
      ),
    },
    {
      key: "title",
      header: "Title",
      sortable: true,
      minWidth: "calc(400px + 1.75rem)", // `.title` wraps at 400px
      accessor: (p) => p.title,
      cell: (p) => <span className={`tlr-page-title ${styles.title}`}>{p.title}</span>,
    },
    // The Edit door sits SECOND, directly after the title — the All Pages order (John,
    // 2026-07-28), where the columns run title · Edit · slug · status. The action belongs
    // beside the thing it acts on, not stranded past four columns of metadata, and the two
    // tables should teach one habit. `.tlr-admin-row-actions` is core's global (app.scss),
    // reused rather than forked, so the ink comes from the same `--tlr-btn-link-color`.
    //
    // It goes exactly where a row click goes. That is the house rule the Tags/Feeds consoles
    // already encode in e2e (workbench-admin-lists.spec.ts): the first-column activate and
    // the row's Edit control must open the SAME thing, so `onRowActivate` below and this href
    // are deliberately the same expression. Column 0 stays the title, so the Table primitive's
    // first-cell activate is unaffected by the move.
    {
      key: "actions",
      header: "",
      // No bar: a 5rem `short` would widen this column past the link it stands for.
      skeleton: "none",
      minWidth: "3.25rem", // the Edit link
      cell: (p) => (
        <div className="tlr-admin-row-actions">
          <Button variant="text" to={`/workbench/${p.slug}/content`}>
            Edit
          </Button>
        </div>
      ),
    },
    {
      key: "date",
      header: "Published",
      skeleton: "short",
      minWidth: "7rem", // the header and its sort pointer, wider than any date
      sortable: true,
      // Sorts on the ISO date, shows the label (BACKLOG-0212 AC-2). The value is "2026-09-03
      // Sep 3, 2026": the ISO prefix makes the string order chronological, and the label keeps
      // search ("Sep") and the Table's hover title readable (the cold review's P3).
      accessor: (p) => `${p.dateSort.slice(0, 10)} ${p.dateLabel}`,
      cell: (p) => <span className={styles.date}>{p.dateLabel}</span>,
    },
    {
      key: "status",
      header: "Status",
      skeleton: "short",
      minWidth: "7.25rem", // a "published" badge or the header and its pointer
      sortable: true,
      filter: "select",
      accessor: (p) => p.status,
      cell: (p) => (
        <Badge status={p.status === "published" ? "green" : "neutral"}>{p.status}</Badge>
      ),
    },
    {
      key: "tags",
      header: "Tags",
      skeleton: "short",
      // Sorts on the alphabetical tag list; a post with none sorts last (null). The filter
      // offers each tag once and keeps every post that carries it (BACKLOG-0212 AC-3/4).
      sortable: true,
      filter: "select",
      filterOptions: "sorted",
      filterValues: (p) => p.tags,
      accessor: (p) => (p.tags.length > 0 ? p.tags.join(", ") : null),
      cell: (p) =>
        p.tags.length > 0 ? (
          <div className={styles.tagsCell}>
            <Cluster gap="narrow">
              {p.tags.map((t) => (
                <Badge key={t} status="neutral">
                  {t}
                </Badge>
              ))}
            </Cluster>
          </div>
        ) : (
          <span className={styles.hint}>—</span>
        ),
    },
  ];

  return (
    <>
      {createError ? (
        <p role="alert" className="tlr-admin-error">
          {createError}
        </p>
      ) : null}
      {/* Scopes this console's row height and first column (BACKLOG-0212) without touching the
          Table primitive every other admin list shares. */}
      <div className={styles.posts}>
        <Table
          columns={columns}
          rows={rows}
          rowKey={(p) => p.pageId}
          loading={status === "loading"}
          // Newest first on arrival (BACKLOG-0212 AC-1); the header shows it and a click reverses.
          initialState={{ sort: { key: "date", dir: "desc" } }}
          searchable
          countUnit="post"
          // AC-MA1.11 honest empty state — a post-less blog says so, with the +action.
          emptyMessage="No posts yet — write your first."
          // EDITING an existing post opens its CONTENT (John, 2026-07-28) — you came here to
          // write, not to adjust settings. A NEW post is the exception and still lands on the
          // settings tab (see `onAdd`): it has no content yet, and its title/meta/focus are the
          // first things that need filling in. Same target as the row's Edit control below.
          onRowActivate={(p) => navigate(`/workbench/${p.slug}/content`)}
          toolbarAction={
            <Button
              variant="text"
              className="tlr-view-link"
              onClick={onAdd}
              disabled={creating}
            >
              {creating ? "Adding…" : "+Post"}
            </Button>
          }
        />
      </div>
    </>
  );
}
