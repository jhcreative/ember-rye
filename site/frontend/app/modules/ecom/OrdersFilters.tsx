// Ecom module — the Orders header: the state, the search, the dates, the two CSVs and the pager
// (BACKLOG-0323). Every control writes the URL through `onView`; nothing here filters a row.
//
// ONE LINK VOICE. Clear Filters, both CSVs and Previous / Next are text actions in the util-link
// voice (PQ-22), each on the 40px control row and centred on it (PQ-19). The shared Button's text
// variant is not used here: it is RC 700 · 13px, and fixing it Workbench-wide is BACKLOG-0326.
// The state is a Segmented control, so the selected view is shown by contrast, never brand paint.

import { useEffect, useState } from "react";

import { Checkbox } from "../../components/primitives/Checkbox";
import { Segmented } from "../../components/primitives/Segmented";
import { TextInput } from "../../components/primitives/TextInput";

import styles from "./OrdersAdmin.module.scss";

import {
  DEFAULT_VIEW,
  browserTimeZone,
  csvHref,
  isDefaultView,
  withDates,
  type OrdersView,
  type ViewState,
} from "./orders-query";
import { ORDERS_WORDS as W } from "./orders-words";

const STATE_OPTIONS: { value: ViewState; label: string }[] = [
  { value: "paid", label: W.states.paid },
  { value: "fulfilled", label: W.states.fulfilled },
  { value: "refunded", label: W.states.refunded },
  { value: "all", label: W.states.all },
];

export function OrdersFilters({
  view,
  pages,
  onView,
}: {
  view: OrdersView;
  pages: number;
  onView: (next: OrdersView) => void;
}) {
  // The box holds what is being typed; the URL holds what was searched. Enter, leaving the box,
  // or clearing it searches — not every keystroke, so Back steps through searches, not letters.
  const [draft, setDraft] = useState(view.q);
  useEffect(() => setDraft(view.q), [view.q]);
  // The browser's zone, read after mount: SSR would bake the server's into the CSV hrefs (S4 #3).
  const [tz, setTz] = useState<string | undefined>(undefined);
  useEffect(() => setTz(browserTimeZone()), []);

  const narrow = (over: Partial<OrdersView>) =>
    onView({ ...view, ...over, page: 1 });
  const search = (q: string) => {
    if (q.trim() !== view.q.trim()) narrow({ q: q.trim() });
  };

  return (
    <div className={styles.controls} data-tlr-orders-controls="">
      <div className={styles.row} data-tlr-control-row="">
        <Segmented
          label={W.stateGroup}
          hideLabel
          options={STATE_OPTIONS}
          value={view.state}
          onChange={(state) => narrow({ state })}
        />
        {isDefaultView(view) ? null : (
          <button
            type="button"
            className={styles.link}
            data-tlr-text-action=""
            onClick={() => onView(DEFAULT_VIEW)}
          >
            {W.clearFilters}
          </button>
        )}
      </div>
      <form
        role="search"
        className={styles.row}
        data-tlr-control-row=""
        onSubmit={(e) => {
          e.preventDefault();
          search(draft);
        }}
      >
        <div className={styles.search}>
          <TextInput
            type="search"
            label={W.search}
            hideLabel
            placeholder={W.searchPlaceholder}
            value={draft}
            maxLength={100}
            onChange={(next) => {
              setDraft(next);
              if (!next) search("");
            }}
            onBlur={() => search(draft)}
          />
        </div>
        <div className={styles.dates}>
          <span className={styles.caption} aria-hidden="true">
            {W.from}
          </span>
          <div className={styles.date}>
            <TextInput
              type="date"
              label={W.from}
              hideLabel
              value={view.from}
              onChange={(from) => onView(withDates(view, { from }))}
            />
          </div>
          <span className={styles.caption} aria-hidden="true">
            {W.to}
          </span>
          <div className={styles.date}>
            <TextInput
              type="date"
              label={W.to}
              hideLabel
              value={view.to}
              onChange={(to) => onView(withDates(view, { to }))}
            />
          </div>
        </div>
      </form>
      <div className={styles.row} data-tlr-control-row="">
        <Checkbox
          id="tlr-orders-gift"
          label={W.giftOnly}
          value={view.gift}
          onChange={(gift) => narrow({ gift })}
        />
        <Checkbox
          id="tlr-orders-has-note"
          label={W.hasNote}
          value={view.note}
          onChange={(note) => narrow({ note })}
        />
      </div>
      <div className={styles.row} data-tlr-control-row="">
        <div className={styles.linkGroup} role="group" aria-label={W.downloads}>
          <a
            href={csvHref("shipping", view, tz)}
            download
            className={styles.link}
            data-tlr-text-action=""
          >
            {W.shippingCsv}
          </a>
          <span className={styles.dot} aria-hidden="true">
            ·
          </span>
          <a
            href={csvHref("books", view, tz)}
            download
            className={styles.link}
            data-tlr-text-action=""
          >
            {W.booksCsv}
          </a>
        </div>
        {pages > 1 ? (
          <div className={styles.linkGroup} role="group" aria-label={W.pages}>
            <button
              type="button"
              className={styles.link}
              data-tlr-text-action=""
              disabled={view.page <= 1}
              onClick={() => onView({ ...view, page: view.page - 1 })}
            >
              {W.previous}
            </button>
            <button
              type="button"
              className={styles.link}
              data-tlr-text-action=""
              disabled={view.page >= pages}
              onClick={() => onView({ ...view, page: view.page + 1 })}
            >
              {W.next}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
