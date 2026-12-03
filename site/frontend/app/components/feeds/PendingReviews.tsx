import { useState } from "react";
import { Badge, Button, StarRating, TextInput } from "../primitives";
import type { components } from "../../lib/api/types.gen";
import s from "./PendingReviews.module.scss";
import { workbenchFetch } from "../../lib/session-expired";

// PendingReviews (ECOM-REV-01 §5) — the queue a reviews feed's panel shows: every submission
// a visitor left through "Add your review" that no human has read yet, newest first, the text
// in full, Approve / Reject on each. A reject asks for a one-line reason and keeps it.
//
// The decision is ONE request to the backend; the backend does the work (appends the record
// through the feed's own validation, folds the declared summary) and hands back the binding
// as it now stands. The host (FeedsEditor) re-seeds its row from that, so the autosaving form
// can never overwrite the approved record with a stale copy — the reason `ReviewDecisionOut`
// carries the feed at all.

type Submission = components["schemas"]["ReviewSubmissionRead"];
type DecisionOut = components["schemas"]["ReviewDecisionOut"];

interface PendingReviewsProps {
  items: Submission[];
  /** Called with the server's answer after a decision landed, so the host can re-seed the
   *  row and refresh the counts. */
  onDecided: (out: DecisionOut) => void;
}

const DECISION_URL = (id: string) => `/api/feeds/reviews/submissions/${id}`;

export async function decide(
  id: string,
  decision: "approve" | "reject",
  note?: string,
): Promise<{ ok: true; out: DecisionOut } | { ok: false; error: string }> {
  try {
    const res = await workbenchFetch(DECISION_URL(id), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(note ? { decision, note } : { decision }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      return {
        ok: false,
        error:
          body?.error?.message ??
          (res.status === 409
            ? "Already decided — reload to see the current list."
            : `Couldn't save the decision (${res.status}).`),
      };
    }
    return { ok: true, out: (await res.json()) as DecisionOut };
  } catch {
    return { ok: false, error: "Couldn't reach the server — try again." };
  }
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function PendingReviews({ items, onDecided }: PendingReviewsProps) {
  // Which row is mid-reject (its reason field open), and the reason typed so far.
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (items.length === 0) return null;

  const run = async (id: string, decision: "approve" | "reject") => {
    setBusy(id);
    setError(null);
    const r = await decide(id, decision, decision === "reject" ? reason.trim() : undefined);
    setBusy(null);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setRejecting(null);
    setReason("");
    onDecided(r.out);
  };

  return (
    <section className={s.queue} aria-labelledby="tlr-pending-reviews-h">
      <h3 id="tlr-pending-reviews-h" className={s.heading}>
        Pending <Badge status="amber">{items.length}</Badge>
      </h3>
      <p className="tlr-admin-hint">
        Approve to publish a review. Rejects keep your reason.
      </p>
      {error ? (
        <p className={s.error} role="alert">
          {error}
        </p>
      ) : null}
      <ul className={s.list}>
        {items.map((r) => (
          <li key={r.id} className={s.item}>
            <div className={s.head}>
              <span className={s.author}>{r.author_name}</span>
              <StarRating value={r.rating} />
              <span className={s.when}>{when(r.submitted_at)}</span>
            </div>
            <p className={s.text}>{r.text}</p>
            {rejecting === r.id ? (
              <div className={s.reject}>
                <TextInput
                  label="Reason (kept, not shown to the visitor)"
                  value={reason}
                  onChange={setReason}
                  placeholder="Not about the product."
                />
                <div className="tlr-admin-actions tlr-admin-actions--inline">
                  <Button
                    variant="text"
                    disabled={busy === r.id || reason.trim() === ""}
                    onClick={() => void run(r.id, "reject")}
                  >
                    Reject
                  </Button>
                  <Button
                    variant="text"
                    onClick={() => {
                      setRejecting(null);
                      setReason("");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="tlr-admin-actions tlr-admin-actions--inline">
                <Button disabled={busy === r.id} onClick={() => void run(r.id, "approve")}>
                  Approve
                </Button>
                <Button
                  variant="text"
                  disabled={busy === r.id}
                  onClick={() => {
                    setRejecting(r.id);
                    setReason("");
                    setError(null);
                  }}
                >
                  Reject…
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
