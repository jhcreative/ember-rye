import type { FeedRecord, ReviewRow } from "../../routes/workbench.$slug";
import { Button, Label, StarRating, TextInput,
  DeleteButton,
} from "../primitives";
import { useScrollNewestIntoView } from "../../lib/useScrollNewestIntoView";
import { useTextFilter } from "../../lib/useTextFilter";
import s from "./ReviewsEditor.module.scss";

// FEEDS-03b — the reviews Display surface. The import lives in the New Feed panel now (John,
// 2026-07-11); a static feed carries NO declared aggregate (too brittle — the real rating
// comes from the Google API source later). This view is purely the reviews: a horizontal
// gallery of fixed-width cards with a +Review control above it. The form stores OPEN records;
// this editor maps to/from a ReviewRow VIEW at its boundary.

function blankReviewRow(): ReviewRow {
  // A new review starts UNRATED (0 gold stars) — the author clicks a star to rate (John,
  // 2026-07-11). rating < 1 keeps it incomplete, so a blank +Review never saves. published_at
  // is required — a hand-added review is stamped now (the analogue of the import's default).
  return {
    author_name: "",
    rating: 0,
    text: "",
    published_at: new Date().toISOString(),
    source_url: "",
    image_url: "",
  };
}

function recordToRow(rec: FeedRecord): ReviewRow {
  const str = (k: string): string => (rec[k] == null ? "" : String(rec[k]));
  const rating = Number(rec.rating);
  return {
    author_name: str("author_name"),
    rating: Number.isFinite(rating) ? rating : 0,
    text: str("text"),
    published_at: str("published_at"),
    source_url: str("source_url"),
    image_url: str("image_url"),
  };
}

function rowToRecord(r: ReviewRow): FeedRecord {
  const rec: FeedRecord = { author_name: r.author_name.trim(), rating: r.rating, text: r.text };
  if (r.published_at.trim()) rec.published_at = r.published_at.trim();
  if (r.source_url.trim()) rec.source_url = r.source_url.trim();
  if (r.image_url.trim()) rec.image_url = r.image_url.trim();
  return rec;
}

export const REVIEWS_IMPORT_HINT = (
  <>
    Upload a Google reviews <code>.json</code> or a template <code>.csv</code>.
  </>
);

export interface ReviewsEditorProps {
  records: FeedRecord[];
  onRecords: (records: FeedRecord[]) => void;
}

export function ReviewsEditor({ records, onRecords }: ReviewsEditorProps) {
  const rows = records.map(recordToRow);
  const emitRows = (next: ReviewRow[]) => onRecords(next.map(rowToRecord));
  const patch = (index: number, next: Partial<ReviewRow>) =>
    emitRows(rows.map((r, i) => (i === index ? { ...r, ...next } : r)));

  // Scroll a freshly-added card into view (John, 2026-09-01) — appended cards land off the
  // right edge of the horizontal gallery once there are more than a screen's worth. Kept
  // appended, not prepended: review order here is author-controlled display order, same
  // reasoning as GalleriesEditor's addItems (findability via scroll, not array reshuffling).
  const { justAdded: justAddedIndex, markAdded: setJustAddedIndex, ref: justAddedRef } =
    useScrollNewestIntoView<HTMLDivElement>({ block: "nearest", inline: "nearest", behavior: "smooth" });

  // Filter-as-you-type (John/Nathan, 2026-09-01) — indexed rows so filtering never disturbs
  // `patch`'s real index into the unfiltered array. Same threshold as the other grids.
  const REVIEW_SEARCH_THRESHOLD = 12;
  const indexedRows = rows.map((r, i) => ({ r, i }));
  const { query: reviewQuery, setQuery: setReviewQuery, filtered: shownRows } = useTextFilter(
    indexedRows,
    ({ r }) => `${r.author_name} ${r.text}`,
  );

  return (
    <div className={s.reviews}>
      {/* Utility-blue add control, above the gallery, left-aligned (John, 2026-07-11). */}
      <button
        type="button"
        className={s.addReview}
        onClick={() => {
          setJustAddedIndex(rows.length);
          emitRows([...rows, blankReviewRow()]);
        }}
      >
        +Review
      </button>
      {rows.length > REVIEW_SEARCH_THRESHOLD ? (
        <TextInput
          id="reviews-search"
          type="search"
          label="Search reviews"
          hideLabel
          placeholder="Search by author or text…"
          value={reviewQuery}
          onChange={setReviewQuery}
        />
      ) : null}

      {rows.length === 0 ? (
        <p className="tlr-admin-hint">No reviews yet — add one, or upload a file from Edit.</p>
      ) : shownRows.length === 0 ? (
        <p className="tlr-admin-hint">No reviews match “{reviewQuery}”.</p>
      ) : (
        // Horizontal gallery of fixed-width review cards (450px), scrolls sideways.
        <div className={s.gallery}>
          {shownRows.map(({ r, i }) => (
            <div key={i} className={s.card} ref={i === justAddedIndex ? justAddedRef : undefined}>
              <div className={s.cardHead}>
                <TextInput
                  label="Author"
                  value={r.author_name}
                  onChange={(v) => patch(i, { author_name: v })}
                  placeholder="Jane D."
                />
                <div className="tlr-admin-field-stack">
                  <Label htmlFor={`rating-${i}`}>Rating</Label>
                  <StarRating
                    id={`rating-${i}`}
                    value={r.rating}
                    onChange={(v) => patch(i, { rating: v })}
                  />
                </div>
                <DeleteButton
                  label={`Remove review ${i + 1}`}
                  onClick={() => emitRows(rows.filter((_, j) => j !== i))}
                />
              </div>
              <div className="tlr-admin-field-stack">
                <Label htmlFor={`text-${i}`}>Review</Label>
                <textarea
                  id={`text-${i}`}
                  className={s.text}
                  rows={3}
                  value={r.text}
                  onChange={(e) => patch(i, { text: e.currentTarget.value })}
                  placeholder="What they said…"
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
