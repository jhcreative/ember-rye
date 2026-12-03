import { useRef, useState, type ReactNode } from "react";

import type { components } from "../../lib/api/types.gen";
import s from "./ReviewsEditor.module.scss";
import { workbenchFetch } from "../../lib/session-expired";

// FEEDS-03b — the one shared feed-import control (DRY, Rule of Three): used in the New
// Feed panel (the REQUIRED upload that populates a static feed at creation), and in the
// Reviews / Custom Display editors (to add more). Stateless import: POST /api/feeds/import
// → the parent merges the result. A static feed is unusable until this has run, so the
// panel gates the save on it — no saving empty entries.

type FeedImportResult = components["schemas"]["FeedImportResult"];

export interface FeedFileImportProps {
  feedType: "reviews" | "custom";
  /** Called with the parsed result on a successful (200) import. */
  onImported: (result: FeedImportResult) => void;
  heading: string;
  hint: ReactNode;
  /** Reviews shows the CSV-template download link; custom does not. */
  showTemplate?: boolean;
  disabled?: boolean;
}

export function FeedFileImport({
  feedType,
  onImported,
  heading,
  hint,
  showTemplate,
  disabled,
}: FeedFileImportProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FeedImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function runImport(file: File) {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      // Reviews accepts a Google JSON export or the CSV template (format by extension);
      // custom is CSV-first. Both hit the same endpoint; the backend owns the parsing.
      const format =
        feedType === "reviews" && file.name.toLowerCase().endsWith(".json") ? "google_json" : "csv";
      const body = new FormData();
      body.append("file", file);
      body.append("format", format);
      body.append("feed_type", feedType);
      const res = await workbenchFetch("/api/feeds/import", { method: "POST", credentials: "include", body });
      if (res.status === 413) {
        setError("That file is too large to import.");
        return;
      }
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        setError(detail?.error?.message ?? `Import failed (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json()) as FeedImportResult;
      setResult(data);
      onImported(data);
    } catch {
      setError("Could not reach the import endpoint. Try again.");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <section className={s.importBox}>
      <div className={s.importHead}>
        <h3 className={s.h3}>{heading}</h3>
        {showTemplate ? (
          <a className={s.templateLink} href="/api/feeds/templates/reviews.csv">
            Download CSV Template
          </a>
        ) : null}
      </div>
      <p className="tlr-admin-hint">{hint}</p>
      {/* Branded file picker: the styled <label> IS the button (secondary voice), the real
          <input> is visually hidden inside it — the same pattern + focus model as ImageUpload
          (unified, not the raw native "Choose File"). Import runs the moment a file is chosen. */}
      <label className={s.fileTrigger} aria-disabled={busy || disabled || undefined}>
        {busy ? "Importing…" : "Choose File"}
        <input
          ref={fileRef}
          type="file"
          accept={feedType === "reviews" ? ".json,.csv,application/json,text/csv" : ".csv,text/csv"}
          className={s.fileInput}
          disabled={busy || disabled}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            if (f) void runImport(f);
          }}
        />
      </label>
      {error ? <p className={s.importError}>{error}</p> : null}
      {result ? (
        <p className={s.importResult}>
          <strong>{result.accepted ?? 0}</strong> imported
          {(result.skipped ?? []).length > 0 ? (
            <>
              , <strong>{(result.skipped ?? []).length}</strong> skipped:
              <ul className={s.skippedList}>
                {(result.skipped ?? []).map((sk) => (
                  <li key={sk.row}>
                    Row {sk.row}: {sk.reason}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>. All rows valid.</>
          )}
        </p>
      ) : null}
    </section>
  );
}
