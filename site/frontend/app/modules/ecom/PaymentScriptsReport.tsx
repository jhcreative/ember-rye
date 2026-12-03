// Ecom module — the payment-script evidence document (ECOM-FRESH-M6b).
//
// Mounted generically by core at /workbench/commerce/:moduleKey/:view, so core names no module
// (ADR-0047). Reached from the Payments panel; deliberately NOT in the nav — this is read a few
// times a year, and a permanent nav item for it is ink that does not earn its place (PQ-2).
//
// NOTHING HERE CLAIMS COMPLIANCE (AC-M6b.08). Not a heading, not a caption, not the export
// button. This produces the evidence a merchant needs to answer their questionnaire honestly;
// the attestation is theirs, the ASV scan is procured externally, and copy implying otherwise
// would stop them doing something they still have to do — the most expensive kind of fake
// status there is.
//
// THE UI IS NOT THE ENFORCEMENT. Every disposition rule below is re-checked server-side
// (AC-M6a.05): the transitions offered come from the endpoint, and a refusal renders the
// server's own message, which is written to tell the operator what to do next.

import { useEffect, useState } from "react";
import { Link } from "react-router";

import { ECOM_PILLAR_SLUG } from "./ecom-api";

import { Button } from "../../components/primitives/Button";
import { Pointer } from "../../components/primitives/Pointer";
import { Select } from "../../components/primitives/Select";
import { Stack } from "../../components/primitives/Stack";
import { Table } from "../../components/primitives/Table";
import type { TableColumn } from "../../components/primitives/Table";
import { TextInput } from "../../components/primitives/TextInput";
import { Textarea } from "../../components/primitives/Textarea";
import type { SelectOption } from "../../components/primitives/Select";

import styles from "./PaymentScriptsReport.module.scss";

import {
  fetchExceptions,
  fetchInventory,
  fetchObservations,
  patchDisposition,
  requestExport,
  type InventoryEntry,
  type Observation,
  type ScriptException,
} from "./evidence-api";
import {
  canSubmitDisposition,
  exportFilename,
  needsReviewDate,
  offeredTransitions,
  stateLabel,
} from "./evidence-view";

// The four columns the report always had (PP-8). An unauthorised origin is the row that
// matters, so its status keeps the emphasis it had.
const OBSERVATION_COLUMNS: TableColumn<Observation>[] = [
  { key: "observed_on", header: "Date", accessor: (row) => row.observed_on },
  { key: "origin", header: "Origin", accessor: (row) => row.origin },
  {
    key: "status",
    header: "Status",
    accessor: (row) => (row.authorized ? "Authorised" : "Unauthorised"),
    cell: (row) =>
      row.authorized ? (
        "Authorised"
      ) : (
        <span className={styles.warn}>Unauthorised</span>
      ),
  },
  {
    key: "seen",
    header: "Times seen",
    accessor: (row) => String(row.observations),
  },
];

export function PaymentScriptsReport() {
  const [inventory, setInventory] = useState<InventoryEntry[] | null>(null);
  const [observations, setObservations] = useState<Observation[] | null>(null);
  const [exceptions, setExceptions] = useState<ScriptException[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([fetchInventory(), fetchObservations(), fetchExceptions()])
      .then(([i, o, e]) => {
        if (!live) return;
        setInventory(i);
        setObservations(o);
        setExceptions(e);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  async function download() {
    setExporting(true);
    try {
      const result = await requestExport();
      // THE BROWSER SAVES THE SERVER'S BYTES, UNMODIFIED (AC-M6b.09). The digest in the header
      // covers exactly this string; re-rendering it client-side — even reformatting whitespace
      // — would invalidate the one property that makes the document worth handing over.
      const blob = new Blob([result.document], {
        type: "text/plain;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFilename(result.generated_at);
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  }

  if (failed) {
    return (
      <p className="tlr-admin-error">
        Couldn’t load the payment script evidence.
      </p>
    );
  }
  if (!inventory || !observations || !exceptions) {
    return <p className="tlr-admin-hint">Loading…</p>;
  }

  return (
    <Stack gap="wide">
      {/* PQ-9 — the top of the viewport is the document's own title and meaning, not chrome. */}
      {/* BACK FIRST, on a row of its own across the full width (John, 2026-08-04). It was a
          link trailing the download button, three elements into the page; the way out of a
          sub-view is the first thing a reader should find. The Pointer turns LEFT — the
          wayfinding standard's "back" (ADR-0019), the same mark the rest of the product turns. */}
      <p className={styles.backRow}>
        <Link
          className={styles.back}
          to={`/workbench/${ECOM_PILLAR_SLUG}/x/orders`}
        >
          <Pointer direction="left" />
          Back
        </Link>
      </p>

      {/* The report splits: what this site DECLARES on the left (its allowlist, the exceptions
          against it, and the artifact to hand to an assessor), what was actually SEEN on the
          right. The shared config template carries it, so it stacks to one column and rotates
          its seam below 1024px exactly like every other two-column surface. */}
      <div className="tlr-config-grid tlr-config-grid--evidence">
        <Stack gap="wide">
          <section>
            <h2 className={styles.heading}>Authorised scripts</h2>
            {/* Each justification comes from the adapter that declared the origin, not from free
              text somebody typed — a hand-written reason rots the day a provider changes its CDN. */}
            <dl className={styles.inventory}>
              {inventory.map((entry) => (
                <div key={entry.origin}>
                  <dt>{entry.origin}</dt>
                  <dd>{entry.justification}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section>
            <h2 className={styles.heading}>Exceptions</h2>
            {exceptions.length === 0 ? (
              <p className={styles.empty}>
                No unauthorised script origin has been observed.
              </p>
            ) : (
              <Stack gap="medium">
                {exceptions.map((exception) => (
                  <ExceptionCard
                    key={exception.id}
                    exception={exception}
                    onUpdated={(next) =>
                      setExceptions((rows) =>
                        (rows ?? []).map((r) => (r.id === next.id ? next : r)),
                      )
                    }
                  />
                ))}
              </Stack>
            )}
          </section>

          {/* The title and what this document is NOT, sat at the top of the page; they read
              better as the caption on the artifact itself (John, 2026-08-04) — the reader has
              just been through the allowlist and the exceptions, and this is the thing they
              hand to an assessor. */}
          <div>
            <h1 className={styles.heading}>Payment script evidence</h1>
            <p className={styles.lede}>
              What has executed on this site’s payment page, and what was done
              about anything unexpected. This is a record for answering your
              payment questionnaire — it does not state that this site meets any
              requirement, and it does not cover HTTP response headers.
            </p>
          </div>

          {/* The artifact itself, at the foot of what the site declares — an assessor downloads
              this after reading the allowlist and the exceptions above it, so it sits with them
              rather than in the page header (John, 2026-08-04). */}
          <p className={styles.actions}>
            <Button onClick={download} disabled={exporting}>
              {exporting ? "Preparing…" : "Download the report"}
            </Button>
          </p>
        </Stack>

        {/* Saddle-stitch seam — decorative; both columns carry their own <h2>. */}
        <div className="tlr-seam tlr-seam--vertical" aria-hidden="true" />

        <Stack gap="wide">
          <section>
            <h2 className={styles.heading}>Observations</h2>
            {observations.length === 0 ? (
              // AC-M6b.06 — "not run yet" is its own answer. An empty table under a tidy header
              // reads as a clean result, which is a claim nobody has earned here.
              <p className={styles.empty}>
                No observations recorded yet. The check runs when a buyer
                reaches the payment step, so this means it has not run — not
                that nothing changed.
              </p>
            ) : (
              // BACKLOG-0279: the Table primitive, like every Workbench list. It rules edge to edge
              // and stacks on a phone (0268), so the page body never scrolls sideways.
              <Table
                columns={OBSERVATION_COLUMNS}
                rows={observations}
                rowKey={(row) => `${row.observed_on}-${row.origin}`}
                caption="Observations"
                pageSize={observations.length}
              />
            )}
          </section>
        </Stack>
      </div>
    </Stack>
  );
}

function ExceptionCard({
  exception,
  onUpdated,
}: {
  exception: ScriptException;
  onUpdated: (next: ScriptException) => void;
}) {
  const [state, setState] = useState("");
  const [note, setNote] = useState("");
  const [reviewDate, setReviewDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The SERVER's transitions, never a list of our own — the state machine lives in one place,
  // and a hardcoded copy would drift into offering moves that submit and are refused.
  const options: SelectOption[] = offeredTransitions(exception).map(
    (value) => ({
      value,
      label: stateLabel(value),
    }),
  );

  const ready = canSubmitDisposition({ state, note, reviewDate });

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      const next = await patchDisposition(exception.id, {
        state,
        note,
        review_date: needsReviewDate(state) ? reviewDate : null,
      });
      onUpdated(next);
      setState("");
      setNote("");
      setReviewDate("");
    } catch (err) {
      // The server's own words. "That origin is not in the installed processor's declared
      // allowlist — allow it first" tells the operator what to DO; a generic failure throws
      // away the only useful part of the refusal.
      setError(err instanceof Error ? err.message : "That change was refused.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.card}>
      <h3 className={styles.origin}>{exception.origin}</h3>
      <p className={styles.meta}>
        {stateLabel(exception.state)} · first seen{" "}
        {exception.first_seen_at.slice(0, 10)} · last seen{" "}
        {exception.last_seen_at.slice(0, 10)}
        {exception.review_date ? ` · review by ${exception.review_date}` : ""}
        {exception.reopened_count > 0
          ? ` · came back ${exception.reopened_count}× after being recorded as removed`
          : ""}
      </p>

      {exception.notes.length > 0 ? (
        // Read-only, always. Notes append and nothing edits them — an operator who could
        // rewrite a disposition has a record that says what they want it to say.
        <ol className={styles.notes}>
          {exception.notes.map((n, i) => (
            <li key={i}>
              <span className={styles.noteMeta}>
                {n.created_at.slice(0, 10)} · {n.author} ·{" "}
                {stateLabel(n.state_from)} → {stateLabel(n.state_to)}
              </span>
              <span className={styles.noteBody}>{n.body}</span>
            </li>
          ))}
        </ol>
      ) : null}

      <Stack gap="narrow">
        <Select
          label="Change to"
          value={state}
          onChange={setState}
          options={options}
          placeholder="Choose…"
        />
        {needsReviewDate(state) ? (
          // Only for accepted_risk, and required — there is no permanent acceptance, and an
          // accepted risk with no date is how a finding goes invisible.
          <TextInput
            label="Review by"
            type="date"
            value={reviewDate}
            onChange={setReviewDate}
          />
        ) : null}
        <Textarea
          id={`note-${exception.id}`}
          label="What was done"
          value={note}
          onChange={setNote}
          rows={2}
        />
        {/* The wrapper exists to stop the Stack stretching the button across the card. A
            control is sized to its content and flows from the left; filling the row is what
            PQ-15 forbids, and a full-width "Record this" reads as a page-level commit rather
            than one action on one exception.

            Disabled until the change is complete AND valid — the same rule the rest of the
            editor follows, so a control that cannot succeed is never offered as though it can. */}
        <div className={styles.submit}>
          <Button onClick={submit} disabled={!ready || saving}>
            {saving ? "Saving…" : "Record this"}
          </Button>
        </div>
        {error ? <p className="tlr-admin-error">{error}</p> : null}
      </Stack>
    </div>
  );
}
