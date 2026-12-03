import { useMemo, useState } from "react";

import type { FeedRecord } from "../../routes/workbench.$slug";
import { renderRecord } from "../../lib/feed-template";
import { Button, Label, Stack, TextInput,
  DeleteButton,
} from "../primitives";
import { CodeEditor } from "../code/CodeEditor";
import { FeedFileImport } from "./FeedFileImport";
import { useScrollNewestIntoView } from "../../lib/useScrollNewestIntoView";
import { useTextFilter } from "../../lib/useTextFilter";
import s from "./ReviewsEditor.module.scss";
import c from "./CustomFeedEditor.module.scss";

// FEEDS-03b — the Static / CUSTOM authoring surface. Data comes in the same way as reviews
// (import a CSV, seeded in the New Feed panel; edit + add more here), but the DISPLAY is the
// handlebars composer we already built for RSS — not the bespoke review card. So a custom
// feed is: open records (any fields) + an author template that references those fields as
// {{tokens}}, all escaped (no raw path — custom values are untrusted).

const STARTER_HTML = `<article class="feed-item">
  {{#title}}<h3>{{title}}</h3>{{/title}}
  <p>{{summary}}</p>
</article>`;

export const CUSTOM_IMPORT_HINT = (
  <>
    Upload a <code>.csv</code>. The header row becomes the fields.
  </>
);

export interface CustomFeedEditorProps {
  feedName: string;
  records: FeedRecord[];
  onRecords: (records: FeedRecord[]) => void;
  itemHtml: string;
  onItemHtml: (v: string) => void;
  itemCss: string;
  onItemCss: (v: string) => void;
}

export function CustomFeedEditor({
  feedName,
  records,
  onRecords,
  itemHtml,
  onItemHtml,
  itemCss,
  onItemCss,
}: CustomFeedEditorProps) {
  const [newField, setNewField] = useState("");

  // The fields are the union of keys across records, in first-seen order — the tokens
  // the author templates against.
  const fields = useMemo(() => {
    const seen: string[] = [];
    for (const rec of records) for (const k of Object.keys(rec)) if (!seen.includes(k)) seen.push(k);
    return seen;
  }, [records]);

  const setCell = (rowIdx: number, field: string, value: string) =>
    onRecords(records.map((r, i) => (i === rowIdx ? { ...r, [field]: value } : r)));

  // Scroll a freshly-added row into view (John, 2026-09-01) — same reasoning as
  // ReviewsEditor/GalleriesEditor: records stay appended (order is content, author-
  // controlled), findability comes from scrolling the new row into view, not resorting.
  // `justAddedIndex` names where the new run starts, whether it's one hand-added row or a
  // whole CSV import's worth.
  const { justAdded: justAddedIndex, markAdded: setJustAddedIndex, ref: justAddedRef } =
    useScrollNewestIntoView<HTMLTableRowElement>();

  const addRow = () => {
    setJustAddedIndex(records.length);
    onRecords([...records, Object.fromEntries(fields.map((f) => [f, ""]))]);
  };

  const addField = () => {
    const name = newField.trim();
    if (!name || fields.includes(name)) return;
    onRecords(records.length ? records.map((r) => ({ ...r, [name]: "" })) : [{ [name]: "" }]);
    setNewField("");
  };

  // Filter-as-you-type (John/Nathan, 2026-09-01) — indexed so filtering never disturbs
  // setCell/removal's real index into the unfiltered `records` array. Searches every
  // field's value, since a custom feed's fields are open/author-defined.
  const RECORD_SEARCH_THRESHOLD = 12;
  const indexedRecords = records.map((rec, i) => ({ rec, i }));
  const { query: recordQuery, setQuery: setRecordQuery, filtered: shownRecords } = useTextFilter(
    indexedRecords,
    ({ rec }) => Object.values(rec).map(String).join(" "),
  );

  const previewDoc = useMemo(() => {
    const sample = records[0];
    if (!sample) return null;
    const body = renderRecord(itemHtml || STARTER_HTML, sample);
    return (
      `<!doctype html><meta charset="utf-8">` +
      `<style>body{margin:12px;font-family:system-ui,sans-serif;color:#111}` +
      `img{max-width:100%;height:auto}${itemCss}</style>${body}`
    );
  }, [records, itemHtml, itemCss]);

  return (
    <Stack gap="wide">
      <FeedFileImport
        feedType="custom"
        heading="Import data"
        hint={CUSTOM_IMPORT_HINT}
        onImported={(data) => {
          setJustAddedIndex(records.length);
          onRecords([...records, ...((data.records ?? []) as FeedRecord[])]);
        }}
      />

      {/* Records grid — fields as columns; add/edit/delete rows + add a field. */}
      <section className={s.rows}>
        <div className={s.rowsHead}>
          <h3 className={s.h3}>
            Records <span className={s.count}>{records.length}</span>
          </h3>
          <div className={c.fieldAdd}>
            <input
              className={c.fieldAddInput}
              value={newField}
              onChange={(e) => setNewField(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addField();
                }
              }}
              placeholder="new field…"
              aria-label="New field name"
            />
            <Button variant="text" onClick={addField}>
              + Add Field
            </Button>
          </div>
        </div>
        {records.length > RECORD_SEARCH_THRESHOLD ? (
          <TextInput
            id="custom-feed-search"
            type="search"
            label="Search records"
            hideLabel
            placeholder="Search records…"
            value={recordQuery}
            onChange={setRecordQuery}
          />
        ) : null}
        {fields.length === 0 ? (
          <p className="tlr-admin-hint">
            No fields yet — import a CSV, or add a field to start building records by hand.
          </p>
        ) : (
          <div className={c.gridScroll}>
            <table className={c.grid}>
              <thead>
                <tr>
                  {fields.map((f) => (
                    <th key={f}>{f}</th>
                  ))}
                  <th aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {shownRecords.length === 0 ? (
                  <tr>
                    <td colSpan={fields.length + 1} className="tlr-admin-hint">
                      No records match “{recordQuery}”.
                    </td>
                  </tr>
                ) : null}
                {shownRecords.map(({ rec, i }) => (
                  <tr key={i} ref={i === justAddedIndex ? justAddedRef : undefined}>
                    {fields.map((f) => (
                      <td key={f} data-label={f}>
                        <input
                          className={c.cell}
                          value={rec[f] == null ? "" : String(rec[f])}
                          onChange={(e) => setCell(i, f, e.currentTarget.value)}
                          aria-label={`${f} row ${i + 1}`}
                        />
                      </td>
                    ))}
                    <td>
                      <DeleteButton
                        label={`Remove record ${i + 1}`}
                        onClick={() => onRecords(records.filter((_, j) => j !== i))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {fields.length > 0 ? (
          <div>
            <Button variant="text" onClick={addRow}>
              + Add Record
            </Button>
          </div>
        ) : null}
      </section>

      {/* Template — the handlebars composer. Reference fields as {{tokens}} (all escaped). */}
      <section className={c.composer}>
        <h3 className={s.h3}>Template</h3>
        {fields.length > 0 ? (
          <ul className={c.chips} aria-label="Available fields">
            {fields.map((f) => (
              <li key={f}>
                <button
                  type="button"
                  className={c.chip}
                  title={`Copy {{${f}}}`}
                  onClick={() => void navigator.clipboard?.writeText(`{{${f}}}`)}
                >
                  {`{{${f}}}`}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className={c.editorHost}>
          <Label htmlFor="custom-html">Item HTML</Label>
          <CodeEditor
            value={itemHtml}
            language="html"
            onChange={onItemHtml}
            ariaLabel={`${feedName || "feed"} item HTML`}
          />
        </div>
        <div className={c.editorHost}>
          <Label htmlFor="custom-css">Item CSS</Label>
          <CodeEditor
            value={itemCss}
            language="scss"
            onChange={onItemCss}
            ariaLabel={`${feedName || "feed"} item CSS`}
          />
        </div>
        {previewDoc ? (
          <div className={c.preview}>
            <span className={s.h3}>Preview (first record)</span>
            <iframe className={c.previewFrame} title="Custom feed item preview" srcDoc={previewDoc} />
          </div>
        ) : (
          <p className="tlr-admin-hint">Add or import a record to preview your template.</p>
        )}
      </section>
    </Stack>
  );
}
