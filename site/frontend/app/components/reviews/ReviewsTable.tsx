import { useCallback, useEffect, useState } from "react";
import {
  Badge,
  type BadgeStatus,
  Button,
  ConfirmModal,
  DeleteButton,
  SidePanel,
  Stack,
  StarRating,
  Table,
  type TableColumn,
  TextInput,
} from "../primitives";
import { decide } from "../feeds/PendingReviews";
import type { components } from "../../lib/api/types.gen";
import { reviewExcerpt } from "../../lib/feed-reviews";
import s from "./ReviewsTable.module.scss";
import { workbenchFetch } from "../../lib/session-expired";

// ReviewsTable (ECOM-REV-02, John 2026-09-18) — the Reviews tab of a page a module calls a
// review target: the page's WHOLE review dataset on the Table primitive, every row the same
// height, the review itself read in full in the SidePanel primitive when a row is opened.
//
// THE DATASET, not the feed. The Feeds tab shows what a reviews feed is CONFIGURED to carry
// (the records and the envelope an author placed) — that is the feed's editor. This is what
// the product's reviews ARE, in one list: the imported records the feed came with (John,
// 2026-09-18 pm: "can we get the historical imported reviews in this table") beside what
// visitors LEFT through "Add your review", in every state — pending (waiting for a human),
// approved (its record joined the feed), rejected (kept, with the reason), imported (live by
// definition). One read (`/api/feeds/reviews/dataset`), one delete by identity. Approve/Reject
// are the same two requests the Feeds-tab queue makes (`decide`, reused); Delete is honest end
// to end for every kind: an approved review's record leaves the feed with it, an imported one
// leaves the feed and the declared rating summary the same way, so "deleted" means gone from
// the page, not filed out of sight.
//
// SAME-HEIGHT ROWS (John): the review column shows one line, ellipsised — the table is for
// scanning and deciding; reading is the panel's job. Nothing in a cell wraps.

type Submission = components["schemas"]["ReviewRow"];
type RowStatus = Submission["status"];

const LIST_URL = (pageId: string) =>
  `/api/feeds/reviews/dataset?page_id=${encodeURIComponent(pageId)}`;
const ROW_URL = (id: string, pageId: string) =>
  `/api/feeds/reviews/dataset/${encodeURIComponent(id)}?page_id=${encodeURIComponent(pageId)}`;

// Four states, four badges — and the two greys differ: Rejected is the disabled tone (a
// decision that ended things), Imported the neutral one (live, just not ours to decide).
const STATUS_BADGE: Record<RowStatus, { label: string; tone: BadgeStatus }> = {
  pending: { label: "Pending", tone: "amber" },
  approved: { label: "Approved", tone: "green" },
  rejected: { label: "Rejected", tone: "disabled" },
  imported: { label: "Imported", tone: "neutral" },
};

/** The badge's word. An on-site record whose submission row is gone (BACKLOG-0185 — the
 *  table did not travel through a rebuild) is on the page, so it is Approved; the label says
 *  its decision is not on file, so the owner is never shown a review she cannot account for. */
function statusLabel(r: Submission): string {
  return r.submission_missing ? "Approved · no submission" : STATUS_BADGE[r.status].label;
}

/** The submission's own instant, as a date the owner scans by — the card's idiom. */
function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
}

async function remove(
  id: string,
  pageId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await workbenchFetch(ROW_URL(id, pageId), { method: "DELETE", credentials: "include" });
    if (res.status === 204) return { ok: true };
    if (res.status === 404) return { ok: false, error: "Already gone — reload to see the current list." };
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return { ok: false, error: body?.error?.message ?? `Couldn't delete (${res.status}).` };
  } catch {
    return { ok: false, error: "Couldn't reach the server — try again." };
  }
}

interface ReviewsTableProps {
  /** The page whose reviews these are — the filter, and the only thing the tab knows. */
  pageId: string;
  /** The page's title, for the panel's accessible naming and the delete button's label. */
  pageTitle: string;
}

export function ReviewsTable({ pageId, pageTitle }: ReviewsTableProps) {
  const [rows, setRows] = useState<Submission[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<Submission | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The row pending a delete confirmation (D-04) — the one ConfirmModal below, whether the
  // trash was pressed in the table row or in the panel. A live review leaves the public
  // page and the rating on confirm, with no undo; a first click never does that (Cesar,
  // DOD-3 on #219 — the Pages and Tags tables already gate their row delete this way).
  const [pendingDelete, setPendingDelete] = useState<Submission | null>(null);

  // Fetched on mount and after every act — the list is the truth, never a client-side
  // edit of it (a decision changes `decided_at`/`decided_by` the server sets, and a delete
  // may or may not have taken a feed record with it). Same idiom as FeedsEditor's queue.
  const load = useCallback(async () => {
    try {
      const res = await workbenchFetch(LIST_URL(pageId), { credentials: "include" });
      if (!res.ok) {
        setLoadError(`Couldn't load reviews (HTTP ${res.status}).`);
        return;
      }
      const body = (await res.json()) as { items: Submission[] };
      setRows(body.items);
      setLoadError(null);
    } catch {
      setLoadError("Couldn't reach the server — try again.");
    }
  }, [pageId]);
  useEffect(() => {
    void load();
  }, [load]);

  const close = () => {
    setOpen(null);
    setRejecting(false);
    setReason("");
    setError(null);
  };

  const act = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    setError(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    close();
    await load();
  };
  const approve = (r: Submission) => act(() => decide(r.id, "approve"));
  const reject = (r: Submission) => act(() => decide(r.id, "reject", reason.trim()));
  const del = (r: Submission) => act(() => remove(r.id, pageId));

  const columns: TableColumn<Submission>[] = [
    {
      key: "at",
      header: "Date",
      sortable: true,
      width: "7.5rem",
      accessor: (r) => r.at,
      cell: (r) => <time dateTime={r.at}>{when(r.at)}</time>,
    },
    {
      key: "rating",
      header: "Stars",
      sortable: true,
      filter: "select",
      filterOptions: "sorted",
      width: "7rem",
      accessor: (r) => r.rating,
      cell: (r) => <StarRating value={r.rating} />,
    },
    {
      key: "author_name",
      header: "Author",
      sortable: true,
      filter: "text",
      width: "11rem",
      accessor: (r) => r.author_name,
    },
    {
      // The one column that absorbs the slack — one line of it. The cell is the PUBLIC
      // card's reading pattern (BACKLOG-0187): the text cut at the same TRUNCATE_CHARS the
      // card keys on, and — only when it was actually cut — an inline `more` that opens the
      // side panel the card's own `more` opens. A short review shows whole, no link. The
      // row's activate (Enter / click on the first column) is the keyboard's way in.
      key: "text",
      header: "Review",
      accessor: (r) => r.text,
      cell: (r) => {
        const { text, truncated } = reviewExcerpt(r.text);
        return (
          <span className={s.excerptCell}>
            <span className={s.excerpt}>{text}</span>
            {truncated ? (
              // The visible word is the card's ("more"); the accessible name says what it
              // opens — `Button` carries no aria-label, so the name is hidden text (PQ-6).
              <Button variant="text" className={s.more} onClick={() => setOpen(r)}>
                <span aria-hidden="true">more</span>
                <span className={s.srOnly}>Read the full review by {r.author_name}</span>
              </Button>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      sortable: true,
      filter: "select",
      width: "7rem",
      accessor: (r) => statusLabel(r),
      cell: (r) => <Badge status={STATUS_BADGE[r.status].tone}>{statusLabel(r)}</Badge>,
    },
    {
      key: "actions",
      header: "",
      width: "8rem",
      cell: (r) => (
        <div className="tlr-admin-row-actions">
          <DeleteButton
            label={`Delete the review by ${r.author_name}`}
            disabled={busy}
            onClick={() => setPendingDelete(r)}
          />
        </div>
      ),
    },
  ];

  if (loadError) {
    return (
      <p role="alert" className="tlr-admin-error">
        {loadError}
      </p>
    );
  }

  const pending = rows?.filter((r) => r.status === "pending").length ?? 0;

  return (
    <div className={s.tab}>
      {/* A row-level act that failed has no panel to report in — it reports here (DOD-5). */}
      {error && open === null ? (
        <p role="alert" className="tlr-admin-error">
          {error}
        </p>
      ) : null}
      <p className="tlr-admin-hint">
        Approve to publish a review. Delete to take it down.
      </p>
      <Table
        columns={columns}
        rows={rows ?? []}
        rowKey={(r) => r.id}
        searchable
        countUnit="review"
        caption={`Reviews of ${pageTitle}${pending ? ` — ${pending} pending` : ""}`}
        emptyMessage={rows === null ? "Loading…" : "No reviews yet."}
        initialState={{ sort: { key: "at", dir: "desc" } }}
        onRowActivate={(r) => setOpen(r)}
      />

      <SidePanel open={open !== null} onClose={close} title={open ? `Review by ${open.author_name}` : "Review"}>
        {open ? (
          <Stack gap="medium">
            <div className={s.head}>
              <StarRating value={open.rating} />
              <Badge status={STATUS_BADGE[open.status].tone}>{statusLabel(open)}</Badge>
              <time className={s.when} dateTime={open.at}>
                {new Date(open.at).toLocaleString()}
              </time>
            </div>
            {/* The text in full, paragraphs kept — the reason the panel exists. */}
            <p className={s.full}>{open.text}</p>
            {open.kind === "imported" ? (
              <p className="tlr-admin-hint">
                Imported with the feed
                {open.source_url ? (
                  <>
                    {" — "}
                    <a href={open.source_url} target="_blank" rel="noopener noreferrer">
                      Source
                    </a>
                  </>
                ) : null}
                .
              </p>
            ) : open.submission_missing ? (
              // A consequence the owner cannot see from the row: the review renders on the
              // page, but the submission behind it is gone, so who approved it and when is
              // not on file. Delete still works — it takes the record out of the feed.
              <p className="tlr-admin-hint">On the page; its submission is not on file.</p>
            ) : open.status !== "pending" ? (
              <p className="tlr-admin-hint">
                {STATUS_BADGE[open.status].label}
                {open.decided_at ? ` ${new Date(open.decided_at).toLocaleString()}` : ""}
                {open.decided_by ? ` by ${open.decided_by}` : ""}
                {open.decision_note ? ` — “${open.decision_note}”` : ""}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="tlr-admin-error">
                {error}
              </p>
            ) : null}
            {open.status === "pending" && rejecting ? (
              <Stack gap="narrow">
                <TextInput
                  label="Reason (kept, not shown to the visitor)"
                  value={reason}
                  onChange={setReason}
                  placeholder="Not about the product."
                />
                <div className="tlr-admin-actions tlr-admin-actions--inline">
                  <Button disabled={busy || reason.trim() === ""} onClick={() => void reject(open)}>
                    Reject
                  </Button>
                  <Button variant="text" onClick={() => setRejecting(false)}>
                    Cancel
                  </Button>
                </div>
              </Stack>
            ) : (
              <div className="tlr-admin-actions tlr-admin-actions--inline">
                {open.status === "pending" ? (
                  <>
                    <Button disabled={busy} onClick={() => void approve(open)}>
                      Approve
                    </Button>
                    <Button variant="text" disabled={busy} onClick={() => setRejecting(true)}>
                      Reject…
                    </Button>
                  </>
                ) : null}
                <DeleteButton
                  label={`Delete the review by ${open.author_name}`}
                  disabled={busy}
                  onClick={() => setPendingDelete(open)}
                />
              </div>
            )}
          </Stack>
        ) : null}
      </SidePanel>

      <ConfirmModal
        open={pendingDelete !== null}
        title={
          pendingDelete ? `Delete the review by ${pendingDelete.author_name}?` : "Delete review?"
        }
        message={
          pendingDelete && (pendingDelete.status === "approved" || pendingDelete.status === "imported")
            ? "It comes off the page and out of the product's rating. This can't be undone."
            : "This can't be undone."
        }
        destructive
        confirmLabel="Delete"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const r = pendingDelete;
          setPendingDelete(null);
          if (r) void del(r);
        }}
      />
    </div>
  );
}
