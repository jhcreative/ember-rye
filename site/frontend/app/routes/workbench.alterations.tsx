import { useState } from "react";
import { redirect } from "react-router";

import type { Route } from "./+types/workbench.alterations";
import { backendHeaders } from "../lib/api.server";
import type { components } from "../lib/api/types.gen";
import {
  Badge,
  SeamBand,
  Table,
  formatAbsoluteDate,
  type TableColumn,
} from "../components/primitives";
import { workbenchFetch } from "../lib/session-expired";
import { backendFailureMessage, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

type AlterationOut = components["schemas"]["AlterationOut"];
type VerifyResponse = components["schemas"]["VerifyResponse"];

// The Alterations Ledger (ALT-04) — the record of how this site differs from the house cut,
// and the instrument that proves a rebuild carried it.
//
// READ-ONLY, AND THAT IS THE DESIGN (ALT-00 D5, John: "I dont want to code in workbench I
// want to direct team"). No editor, no textarea, no save, no DeleteButton. Alterations are
// authored by the team and written by whatever applies them; this surface is the ticket.
// Because it offers no mutation it needs none of the mutation policies, which is most of the
// reason it is an M and not an L.
//
// WHY IT EARNS ITS PLACE AT ALL (PQ-2). A read-only list of three rows would not. What earns
// it is the second half: "did the rebuild bring everything?" is answered today by page counts
// and by looking at the site, and BACKLOG-0046 is the proof that does not work — a rebuild
// reset a client's typeface and spacing rhythm while every page was present, every count
// matched, and the §3 verification passed. The thing that changed is exactly the thing no
// count covers.

export function meta(): Route.MetaDescriptors {
  return [{ title: "Workbench · Alterations" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  let res: Response;
  try {
    res = await fetch(`${context.apiUrl}/api/alterations`, {
      headers: backendHeaders(request),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      alterations: [] as AlterationOut[],
      error: backendFailureMessage(err, PAGE_FETCH_TIMEOUT_MS),
    };
  }
  if (res.status === 401) throw redirect("/login?next=/workbench/alterations");
  if (!res.ok) {
    return {
      alterations: [] as AlterationOut[],
      error: `Failed to load the ledger (HTTP ${res.status}).`,
    };
  }
  return { alterations: (await res.json()) as AlterationOut[], error: null as string | null };
}

// ABSOLUTE dates, never "3 weeks ago". This table exists to be compared against another
// instance's, and a relative date is unusable for that — two ledgers read a week apart would
// disagree about alterations that are identical.
//
// AND IT USES THE PRIMITIVE'S FORMATTER (BACKLOG-0071). The hand-rolled version here passed
// locale `undefined` and no `timeZone`, where the `Date` primitive deliberately pins both — so
// the same alteration rendered as "8 Jun 2026" on one operator's machine and "Jun 7, 2026" on
// another's, west of UTC, on the one surface whose entire job is eye-comparison between two
// instances. Two ledgers that disagree about a date they share is the failure this table
// exists to prevent, produced by the table itself.
function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return formatAbsoluteDate(iso);
}

// The route's own default export — a thin wrapper so `/workbench/alterations` still
// resolves directly (a bookmark, a stale link) even though nothing links to it as a tab
// anymore (John, 2026-09-02 — moved into a SidePanel off the Site tab's Brand column,
// opened from a blue text link at its bottom). Read-only, so unlike Tags this needed no
// fetcher/redirect rework — the ledger has no write path of its own to break, and
// `VerifyPanel` below already talks to its endpoint with a plain client fetch.
export default function AlterationsTab({ loaderData }: Route.ComponentProps) {
  const { alterations, error } = loaderData;
  return <AlterationsLedgerAndCompare alterations={alterations} error={error} />;
}

// The full-page composition — the route's own default render (AlterationsTab, above)
// only. Site → Brand shows AlterationsLedger in its column (AlterationsPanel, in components/)
// and VerifyPanel in a SidePanel opened from the "Compare" link (John, 2026-10-02).
//
// COMPARE MOVES BEHIND THE SEAM (BACKLOG-0071 item 2; John, 2026-08-12: "move 'compare' ui
// to the sidebar experience like Galleries or export with vertical saddle stitch on right").
//
// Export's semantics apply verbatim, and both halves matter:
//   - NO `prefKey`, so the band ALWAYS starts closed. Comparing manifests is "a rare,
//     deliberate act rather than a working surface someone returns to" (John, 2026-08-08).
//     It is also what gives the ledger the whole plane on arrival, which is the point.
//   - NO `bleed`. Site does not take it, and turning it on is what cost the Site tab its
//     gutter once (UI-03) — the bleed belongs to the surface that asked for it, never to the
//     primitive.
//
// THE THREE NUMBERS ARE SITE'S, UNCHANGED, AND THAT IS DELIBERATE. `minMain + SPINE +
// minBand` is the stack threshold, and SeamBand assumes a 1024px plane before its
// ResizeObserver has measured anything. 560 + 30 + 380 = 970 is under 1024, so the first
// render is already the shape the measurement confirms. Raising minBand to 480 on the Site
// tab pushed that sum to 1070, the first render came out stacked, the measurement flipped it,
// React unmounted one subtree and mounted the other — and everything typed into the export
// form vanished. A pasted manifest is exactly the kind of content that must not evaporate,
// so this surface inherits the numbers that were paid for rather than picking its own.
export function AlterationsLedgerAndCompare({
  alterations,
  error,
}: {
  alterations: AlterationOut[];
  error: string | null;
}) {
  return (
    <SeamBand
      label="Compare"
      main={<AlterationsLedger alterations={alterations} error={error} />}
      band={<VerifyPanel />}
      minMain={560}
      minBand={380}
      fullBand={700}
      mainVariant="alterations"
      bandVariant="verify"
    />
  );
}

// The ledger table alone (John, 2026-09-02) — split out of the SeamBand composition
// above so the Site tab's SidePanel (AlterationsPanel, in components/) can stack this
// and VerifyPanel in plain document flow instead. SeamBand sizes itself against a real
// VIEWPORT plane (the numbers below its own comment are tuned against that assumption);
// nested inside a SidePanel's own flex/scroll box that assumption breaks — measured: the
// SeamBand's main pane collapsed to a 0px-tall parent while its content still wanted
// ~319px, so the ledger table was in the DOM but invisible. A SidePanel is not the
// "whole plane" SeamBand was built for, so it doesn't get SeamBand at all there — the
// ledger and Compare just stack, which needs no viewport-relative sizing to work.
export function AlterationsLedger({
  alterations,
  error,
}: {
  alterations: AlterationOut[];
  error: string | null;
}) {
  const columns: TableColumn<AlterationOut>[] = [
    {
      key: "label",
      header: "Changes", // was "Alteration" (John, 2026-09-02)
      sortable: true,
      accessor: (r) => r.label,
      // The summary rides on a second line in the utility voice at its lightest (PQ-20) —
      // it assists, it never competes with the row's own name.
      // The workbench's established conventions, which this route re-implemented instead of
      // reaching for (BACKLOG-0071): a title is the DISPLAY face (`.tlr-page-title`, the Pages
      // and Users tabs), a scope reads as a TAG (`users.tsx:203` — "a role reads as a tag"),
      // and a date is the UTILITY face (John, 2026-08-12: "dates are utility and so can use
      // roboto everywhere" — a convention now, not a one-off).
      cell: (r) => (
        <span className="tlr-alt-name">
          <span className="tlr-page-title">{r.label}</span>
          {r.summary ? <span className="tlr-admin-hint tlr-alt-summary">{r.summary}</span> : null}
        </span>
      ),
      // No floor of its own (BACKLOG-0313 aligns a lead column to the search box; this list has
      // none), so it sizes to its wrapped summary and the ledger fits the Site tab's right column
      // as cells, without scrolling sideways (John, 2026-10-02).
      minWidth: "0px",
    },
    {
      key: "scope",
      header: "Scope",
      sortable: true,
      accessor: (r) => r.scope,
      cell: (r) => <Badge status="neutral">{r.scope}</Badge>,
    },
    {
      key: "authored_at",
      header: "Authored",
      sortable: true,
      accessor: (r) => r.authored_at,
      cell: (r) => <span className="tlr-admin-date">{formatDate(r.authored_at)}</span>,
    },
    {
      key: "applied_at",
      header: "Applied", // was "Applied here" (John, 2026-09-02)
      sortable: true,
      accessor: (r) => r.applied_at ?? "",
      // NULL is not missing data — it is the CARRIED-BUT-NOT-APPLIED state, and the one that
      // makes ADR-0075's warn-and-proceed honest. Rendering it as an em dash would read as
      // "no information"; it is information.
      cell: (r) =>
        r.applied_at ? (
          <span className="tlr-admin-date">{formatDate(r.applied_at)}</span>
        ) : (
          <span className="tlr-alt-carried">Carried, not applied</span>
        ),
    },
    {
      key: "fingerprint",
      header: "Fingerprint",
      accessor: (r) => r.fingerprint,
      // Truncated to 7, full value in `title`. It exists to be compared by eye against the
      // other instance's ledger, and 64 characters of hex would own the row (PQ-15).
      cell: (r) => (
        <code className="tlr-alt-fp" title={r.fingerprint}>
          {r.fingerprint.slice(0, 7)}
        </code>
      ),
    },
  ];

  // A failed load is the error and nothing else (BACKLOG-0295 AC-4, PQ-5). The table would
  // render its count as "0" and its empty message as "no alterations yet" — a true-looking
  // answer to a question the fetch never got to ask.
  if (error) {
    return (
      <div className="tlr-alterations">
        <p className="tlr-admin-error">{error}</p>
      </div>
    );
  }

  return (
    <div className="tlr-alterations">
      <Table
        columns={columns}
        rows={alterations}
        rowKey={(r) => r.key}
        // Still the table's accessible name and the search field's — it just no longer
        // RENDERS (BACKLOG-0071 item 1; `Table.module.scss` .caption). Removing the prop would
        // strip an accessible name from a table and a control, which is BACKLOG-0018's erosion.
        caption="Alterations on this site"
        countUnit={{ one: "alteration", other: "alterations" }}
        // A brand-new instance has none, and that is normal — it must not read as an error.
        // Utility voice at its lightest (PQ-20).
        emptyMessage={
          <span className="tlr-admin-hint">No alterations on this site yet.</span>
        }
      />
    </div>
  );
}

// The rebuild-verification affordance. Paste the OTHER instance's manifest, get a verdict.
//
// ITS HONEST STATES ARE THE WHOLE POINT (AC-12). "Verified" must be unreachable without a
// manifest having actually been compared — a green result whose precondition was absent is
// not a result (PP-10), and it would be the most embarrassing possible defect in a story
// whose entire purpose is to stop exactly that. So the verdict is rendered only from a
// server response, the response carries `compared_against`, and the count is shown beside
// the verdict rather than trusted silently.
export function VerifyPanel({ headless = false }: { headless?: boolean } = {}) {
  const [manifest, setManifest] = useState("");
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function compare() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const parsed = JSON.parse(manifest);
      const res = await workbenchFetch("/api/alterations/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manifest: parsed }),
      });
      if (!res.ok) {
        setError(`The comparison failed (HTTP ${res.status}).`);
        return;
      }
      setResult((await res.json()) as VerifyResponse);
    } catch {
      setError("That is not a manifest. Paste the JSON from the other instance's /api/alterations/manifest.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="tlr-alt-verify">
      {/* `headless` inside a SidePanel, whose own title already says this (John, 2026-10-02). */}
      {headless ? null : (
        <div className="tlr-section-head">
          <h2>Compare with another instance</h2>
        </div>
      )}
      <p className="tlr-admin-hint">
        Paste the other instance&rsquo;s <code>/api/alterations/manifest</code>.
      </p>

      <textarea
        className="tlr-alt-manifest"
        value={manifest}
        onChange={(e) => setManifest(e.target.value)}
        placeholder="Paste the manifest JSON…"
        aria-label="The other instance's manifest"
        rows={5}
      />

      <button
        type="button"
        className="tlr-alt-compare"
        onClick={compare}
        // Disabled until there is something to compare — the control must never offer a
        // verdict it cannot honestly reach (FORMS-02's disable-until-valid, applied to a
        // read).
        disabled={busy || manifest.trim() === ""}
      >
        {busy ? "Comparing…" : "Compare"}
      </button>

      {error ? <p className="tlr-admin-error">{error}</p> : null}

      {result ? (
        <div className="tlr-alt-verdict" role="status">
          <p className={result.verified ? "tlr-alt-pass" : "tlr-alt-fail"}>
            {result.verified ? "Verified" : "NOT verified"}
            {/* The count is rendered WITH the verdict, always. It is what makes a pass
                auditable: "verified against 0 alterations" is visibly not a pass. */}
            <span className="tlr-admin-hint">
              {" "}
              — compared against {result.compared_against}{" "}
              {result.compared_against === 1 ? "alteration" : "alterations"}
            </span>
          </p>
          {result.note ? <p className="tlr-admin-hint">{result.note}</p> : null}
          {result.missing.length > 0 ? (
            <p>Did not arrive: {result.missing.join(", ")}</p>
          ) : null}
          {result.changed.length > 0 ? (
            <p>Arrived but differ: {result.changed.map((c) => c.key).join(", ")}</p>
          ) : null}
          {result.unapplied.length > 0 ? (
            <p>Carried but not applied here: {result.unapplied.join(", ")}</p>
          ) : null}
          {result.extra.length > 0 ? (
            <p className="tlr-admin-hint">
              Present here only (reported, not a failure): {result.extra.join(", ")}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
