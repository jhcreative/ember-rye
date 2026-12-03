import { useEffect, useRef } from "react";
import { useRevalidator } from "react-router";

import type { Route } from "./+types/workbench.audience.statements";
import { StatementsList } from "../components/traffic/statements/StatementsList";
import { SectionError } from "../components/traffic/TrafficParts";
import s from "../components/traffic/traffic.module.scss";
import { focusLost, useFocusLandingFirst, useMountedInBrowser } from "../components/traffic/focus";
import { ingestOnOpen, signInIfLapsed } from "../lib/traffic/audience.server";
import { getStatements } from "../lib/traffic/statements.server";

// /workbench/audience/statements — Audience → Statements: one statement per closed month
// (BACKLOG-0265 S5, Jony §1.7; the old tab's fourth "period" until ADR-0105). Ingest runs first
// here too, because the first ingest on or after the 1st is what closes a month. A month opens
// as its own document at /workbench/audience/statements/:month.

export function meta(): Route.MetaDescriptors {
  return [{ title: "Workbench · Audience · Statements" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  await ingestOnOpen(context.apiUrl, request);
  const statements = await getStatements(context.apiUrl, request);
  signInIfLapsed(request, [statements]);
  return { statements };
}

export default function StatementsTab({ loaderData }: Route.ComponentProps) {
  const { statements } = loaderData;
  const revalidator = useRevalidator();
  // Focus (S6): coming back from a statement ("← All statements"), the link that brought the
  // reader here is gone, so the heading takes the landing; a "Try again" that succeeds removes
  // itself the same way. Never on a server-rendered first paint.
  const h1 = useRef<HTMLHeadingElement>(null);
  const mountedInBrowser = useMountedInBrowser();
  useEffect(() => {
    if (mountedInBrowser && focusLost()) h1.current?.focus();
  }, [mountedInBrowser]);
  useFocusLandingFirst(h1, String(statements.ok));
  return (
    <div className={s.page}>
      {/* No visible title (John, 2026-10-02): the tab names the view; the heading stays for the
          outline and as the focus target on arrival. */}
      <h1 ref={h1} tabIndex={-1} className={s.vh}>
        Statements
      </h1>
      <p className={s.periodLine}>One statement per closed month. A closed statement never changes.</p>
      {statements.ok ? (
        <StatementsList data={statements.data} />
      ) : (
        <SectionError
          reason={statements.error.message}
          onRetry={() => revalidator.revalidate()}
          busy={revalidator.state === "loading"}
        />
      )}
    </div>
  );
}
