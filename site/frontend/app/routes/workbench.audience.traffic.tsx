import { useEffect, useRef, useState } from "react";
import { useRevalidator, useSearchParams } from "react-router";

import type { Route } from "./+types/workbench.audience.traffic";
import { SmallMultiples } from "../components/traffic/SmallMultiples";
import { RequestExplorer } from "../components/traffic/explorer/RequestExplorer";
import { PeriodHead } from "../components/traffic/PeriodHead";
import { SectionError } from "../components/traffic/TrafficParts";
import s from "../components/traffic/traffic.module.scss";
import { focusLost, useFocusLandingFirst, useMountedInBrowser } from "../components/traffic/focus";
import { getTraffic } from "../lib/traffic/api.server";
import { ingestOnOpen, signInIfLapsed } from "../lib/traffic/audience.server";
import { parseClassFilter, parsePeriod, toggleClassFilter, withClassParam } from "../lib/traffic/filter";
import { beaconSentence, formatPeriodLine, ingestLine } from "../lib/traffic/format";
import { audienceShouldRevalidate } from "../lib/traffic/revalidate";
import { buildTrafficView } from "../lib/traffic/view-model";

// /workbench/audience — Audience → Traffic, the section's index (BACKLOG-0265 S3, Jony's views
// D-1 … D-57; split into tabs by ADR-0105).
//
// WHAT IT IS FOR. On 2026-09-28 an owner read a Cloudflare chart that had quietly stopped
// measuring and took it for a traffic collapse. This page exists so she can tell a traffic
// loss from a measurement change without asking anyone: every number names its source, a
// period with no record looks different from a period with no traffic, and nothing moves while
// she's reading it.
//
// DATA FLOW (contract §3, "loader order"). The loader POSTs ingest (bounded, idempotent,
// single-flight on the server; C-7), then GETs the period. Both carry PAGE_FETCH_TIMEOUT_MS.
// Ingest is on demand — opening the tab is the event, there is no schedule (compute restraint).
// A failed ingest never fails the page: the GET carries the ingest state and says it plainly.
//
// URL IS STATE (D-3): ?period= and ?class=. The class filter is a REPLACE navigation (the back
// button doesn't fill with toggles) and doesn't re-run the loader: the chart always shows every
// class, and the filter narrows the request explorer here and the Crawlers and Not found tabs,
// which the Audience layout's tab links carry it to. The period switch sits right after the
// title and pins by itself (PeriodHead; ADR-0105 canon, John 2026-09-30).
//
// WHAT MOVED (ADR-0105, John 2026-09-29: organise the Ledger "into something that doesn't
// require long scroll/context switching"). The crawl matrix is Audience → Crawlers, the 404
// ledger and its "Add redirect" Audience → Not found, the closed months Audience → Statements.
// The request explorer stays here, under the chart whose filter it follows.

export function meta(): Route.MetaDescriptors {
  return [{ title: "Workbench · Traffic" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const period = parsePeriod(new URL(request.url).searchParams);
  // The server's clock, sent down so the server render and the hydrated page agree about
  // which hour is "now" (Today's line stops there, D-11).
  const now = new Date().toISOString();
  await ingestOnOpen(context.apiUrl, request);
  const traffic = await getTraffic(context.apiUrl, request, period);
  signInIfLapsed(request, [traffic]);
  return { period, now, traffic };
}

export const shouldRevalidate = audienceShouldRevalidate;

export default function TrafficTab({ loaderData }: Route.ComponentProps) {
  const { period, now, traffic } = loaderData;
  const [searchParams, setSearchParams] = useSearchParams();
  const revalidator = useRevalidator();
  const busy = revalidator.state === "loading";
  const selected = parseClassFilter(searchParams);
  // Draw-in happens once per mount, and only if the mount arrived with data (§7, D-47): not on
  // a revalidation, a period change or a filter change. True for the first commit only: each
  // line reads it when IT mounts, so the lines of the first paint keep their wipe and any line
  // mounted afterwards (table → chart) doesn't replay it (S6).
  const [drawIn, setDrawIn] = useState(() => traffic.ok);
  useEffect(() => setDrawIn(false), []);

  // Focus (S6): a client navigation INTO this tab can drop focus with the link that brought the
  // reader here, and a "Try again" that succeeds removes itself; either way the heading takes
  // the landing. Never on a server-rendered first paint.
  const h1 = useRef<HTMLHeadingElement>(null);
  const mountedInBrowser = useMountedInBrowser();
  useEffect(() => {
    if (mountedInBrowser && focusLost()) h1.current?.focus();
  }, [mountedInBrowser]);
  useFocusLandingFirst(h1, String(traffic.ok));

  const onToggle = (key: string) => {
    const next = toggleClassFilter(selected, key);
    setSearchParams(new URLSearchParams(withClassParam(searchParams.toString(), next)), {
      replace: true,
      preventScrollReset: true,
    });
  };

  // John, 2026-10-02: one pinned bar — the period switch, then the server/browser counts inline,
  // then the request explorer link — and the table below it. No period line, no beacon prose, no
  // "No visits recorded yet", no section eyebrow. A count that is NOT current still says so, in
  // the bar: a table that is catching up must never read as complete (PQ-5).
  return (
    <div className={`${s.page} ${s.withPeriod}`}>
      <PeriodHead title="Traffic" headingRef={h1} hideTitle>
        {traffic.ok ? (
          <TrafficBar
            data={traffic.data}
            now={now}
            onKeepCounting={() => revalidator.revalidate()}
            busy={busy}
          />
        ) : null}
        <RequestExplorer period={period} selected={selected} />
      </PeriodHead>

      {!traffic.ok ? (
        traffic.error.kind === "log_unavailable" ? (
          <p className={s.notice}>
            This site isn&apos;t keeping a record of its visits yet, so there&apos;s nothing to count. Ask
            your developer to turn on the server log.
          </p>
        ) : (
          <SectionError reason={traffic.error.message} onRetry={() => revalidator.revalidate()} busy={busy} />
        )
      ) : (
        <SmallMultiples
          view={buildTrafficView(traffic.data, now)}
          bucket={traffic.data.bucket}
          range={formatPeriodLine(traffic.data).split(" · ")[0]}
          selected={selected}
          onToggle={onToggle}
          drawIn={drawIn}
        />
      )}
    </div>
  );
}

/**
 * The bar's own content after the switch: the two counts of page views by people, inline, and —
 * only when the count is not current — what it is doing and "Keep counting".
 *
 * "Keep counting" (S6, §2.9): while it is still catching up the button stays, focus stays on it,
 * and a status line says the new count once; when the count is current the button is gone, and
 * focus lands on the counts. Nothing is announced that the reader didn't ask for.
 */
function TrafficBar({
  data,
  now,
  onKeepCounting,
  busy,
}: {
  data: Parameters<typeof buildTrafficView>[0];
  now: string;
  onKeepCounting: () => void;
  busy: boolean;
}) {
  const state = ingestLine(data.ingest, now);
  const b = beaconSentence(data.beacon.server_people_pages, data.beacon.beacon_pageviews);
  const countsRef = useRef<HTMLParagraphElement>(null);
  const asked = useRef(false);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (busy || !asked.current) return;
    asked.current = false;
    if (focusLost()) countsRef.current?.focus();
    else setSaid(`${state.text}.`);
  }, [busy, state.text]);

  return (
    <>
      <p ref={countsRef} tabIndex={-1} className={s.barCounts}>
        <span className={s.vh}>Page views by people: </span>
        Server <strong className={s.barFigure}>{b.server}</strong>
        <span aria-hidden="true"> · </span>
        <span className={s.vh}>, </span>
        Browser <strong className={s.barFigure}>{b.browser}</strong>
      </p>
      {state.kind === "current" ? null : (
        <p className={state.kind === "stale" ? `${s.barState} ${s.stale}` : s.barState}>
          {state.text}
          {state.kind === "catching_up" ? (
            <>
              {" "}
              <button
                type="button"
                className={s.linkButton}
                // aria-disabled, not disabled: a focused button that turns `disabled` loses focus
                // to <body> mid-press (the focus fixup rule), which is the loss this block avoids.
                aria-disabled={busy}
                onClick={() => {
                  if (busy) return;
                  asked.current = true;
                  onKeepCounting();
                }}
              >
                Keep counting
              </button>
            </>
          ) : null}
        </p>
      )}
      <p className={s.vh} role="status">
        {said}
      </p>
    </>
  );
}
