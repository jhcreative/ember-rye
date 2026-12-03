import { useRevalidator, useSearchParams } from "react-router";

import type { Route } from "./+types/workbench.audience.crawlers";
import { CrawlMatrix } from "../components/traffic/crawl/CrawlMatrix";
import s from "../components/traffic/traffic.module.scss";
import { getTraffic } from "../lib/traffic/api.server";
import { ingestOnOpen, signInIfLapsed } from "../lib/traffic/audience.server";
import { parseAiMode, type AiMode } from "../lib/traffic/crawl";
import { parseClassFilter, parsePeriod } from "../lib/traffic/filter";
import { getCrawlMatrix, getPublishedPages } from "../lib/traffic/ledger-api.server";
import { audienceShouldRevalidate } from "../lib/traffic/revalidate";

// /workbench/audience/crawlers — Audience → Crawlers: "Who can find each page" (BACKLOG-0265
// S4, Jony §3; its own tab since ADR-0105). The matrix always reads the last 30 days (D-24), so
// this tab carries no period switch. Both AI views load at once, so the toggle never re-runs the
// loader; the traffic read is only for where the record starts (`coverage_start`), which keeps a
// young record's blank from reading as a 30-day gap.

export function meta(): Route.MetaDescriptors {
  return [{ title: "Workbench · Audience · Crawlers" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const period = parsePeriod(new URL(request.url).searchParams);
  const now = new Date().toISOString();
  await ingestOnOpen(context.apiUrl, request);
  // Side by side, each bounded by PAGE_FETCH_TIMEOUT_MS, each failing on its own (D-22).
  const [traffic, answer, training, pages] = await Promise.all([
    getTraffic(context.apiUrl, request, period),
    getCrawlMatrix(context.apiUrl, request, "answer"),
    getCrawlMatrix(context.apiUrl, request, "training"),
    getPublishedPages(context.apiUrl, request),
  ]);
  signInIfLapsed(request, [traffic, answer, training, pages]);
  return {
    now,
    coverageStart: traffic.ok ? traffic.data.coverage_start : null,
    answer,
    training,
    pages: pages.ok ? pages.data : [],
  };
}

export const shouldRevalidate = audienceShouldRevalidate;

export default function CrawlersTab({ loaderData }: Route.ComponentProps) {
  const { now, coverageStart, answer, training, pages } = loaderData;
  const [searchParams, setSearchParams] = useSearchParams();
  const revalidator = useRevalidator();
  const titles = new Map(pages.map((p) => [p.path, p.title]));
  const onChoose = (mode: AiMode) => {
    const sp = new URLSearchParams(searchParams);
    sp.set("ai", mode);
    setSearchParams(sp, { replace: true, preventScrollReset: true });
  };
  return (
    <div className={s.page}>
      {/* No visible title (John, 2026-10-02): the tab names the view; the heading stays for the outline. */}
      <h1 className={s.vh}>Crawlers</h1>
      <CrawlMatrix
        answer={answer}
        training={training}
        titles={titles}
        chosen={parseAiMode(searchParams)}
        onChoose={onChoose}
        selected={parseClassFilter(searchParams)}
        now={now}
        coverageStart={coverageStart}
        onRetry={() => revalidator.revalidate()}
        busy={revalidator.state === "loading"}
      />
    </div>
  );
}
