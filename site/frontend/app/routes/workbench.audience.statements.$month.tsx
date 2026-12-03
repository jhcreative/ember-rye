import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  data,
  Link,
  redirect,
  useLocation,
  useNavigate,
  useRevalidator,
  useRouteLoaderData,
  type ShouldRevalidateFunctionArgs,
} from "react-router";

import type { Route } from "./+types/workbench.audience.statements.$month";
import type { loader as rootLoader } from "../root";
import { StatementSheet } from "../components/traffic/statements/StatementSheet";
import st from "../components/traffic/statements/statement.module.scss";
import { isMonth, monthName, monthStart } from "../lib/traffic/months";
import { getStatement } from "../lib/traffic/statements.server";
import { stampOnce } from "../lib/traffic/statement-view";

// /workbench/audience/statements/:month — one closed month (BACKLOG-0265 S5, Jony D-4, §1.8, §5).
//
// ITS OWN LAZY ROUTE, ITS OWN BUDGET (C-16): ≤ 6 KB gz of JS, measured by the chunk-budget gate.
// It renders inside the Workbench layout (the Audience tab stays lit); the print stylesheet takes
// the chrome away, and the browser's print-to-PDF is the PDF (no PDF library).
//
// HONEST STATUS (DOD-5). The loader validates the month BEFORE fetching (a malformed segment is a
// 404 that never reaches the backend and is never echoed), and passes the backend's 404 / 409
// through as this page's status with words for each: no 200 on a statement that doesn't exist.
//
// ?print=1 (§5.1, the list's "PDF"): once fonts are ready the page drops the flag (a replace, which
// shouldRevalidate keeps from refetching) and opens the print dialog — once, even under StrictMode's
// double effects, and never again on reload or back.
//
// THE CLOSED STAMP (§7.4, D-50) animates the first time this viewer opens this statement, and only
// when the page was rendered in the browser (a navigation from the list): on a server-rendered first
// paint the stamp is already on screen, and animating it after hydration would blink it. That open
// isn't recorded, so the stamp still gets its one moment on the next open.

type Failure = { kind: "not_a_month" | "missing" | "open" | "error"; status: number | null; message: string };

export function meta({ data: d, matches }: Route.MetaArgs): Route.MetaDescriptors {
  const root = matches.find((m) => m?.id === "root")?.data as { siteName?: string } | undefined;
  const month = d?.month ? monthName(d.month) : "Statement";
  // The document title is the browser's default PDF filename.
  return [{ title: `${root?.siteName ?? "Workbench"} · Traffic statement · ${month}` }];
}

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const month = params.month ?? "";
  if (!isMonth(month)) {
    const failure: Failure = { kind: "not_a_month", status: 404, message: "" };
    return data({ month: null, statement: null, failure }, { status: 404 });
  }
  const res = await getStatement(context.apiUrl, request, month);
  if (res.ok) return data({ month, statement: res.data, failure: null }, { status: 200 });
  if (res.error.kind === "unauthenticated") {
    throw redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  const status = res.error.status;
  const kind: Failure["kind"] = status === 404 ? "missing" : status === 409 ? "open" : "error";
  const failure: Failure = { kind, status, message: res.error.message };
  return data({ month, statement: null, failure }, { status: status ?? 504 });
}

/** Dropping `?print=1` is the only URL change that skips the loader; a Try again (same URL) runs. */
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  if (currentUrl.pathname !== nextUrl.pathname || currentUrl.href === nextUrl.href)
    return defaultShouldRevalidate;
  const strip = (u: URL) => {
    const sp = new URLSearchParams(u.search);
    sp.delete("print");
    return sp.toString();
  };
  return strip(currentUrl) === strip(nextUrl) ? false : defaultShouldRevalidate;
}

const noSubscribe = () => () => {};

function failureWords(f: Failure, month: string | null): string {
  if (f.kind === "not_a_month") return "That address isn't a statement month.";
  const name = month ? monthName(month) : "This month";
  if (f.kind === "missing") return `There's no statement for ${name}.`;
  if (f.kind === "open") {
    const closes = month
      ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(
          monthStart(month, 1),
        )
      : "the 1st";
    return `${name} is still open. Its statement is issued after it closes, on ${closes}.`;
  }
  return `Couldn't read this statement right now. ${f.message}`;
}

export default function StatementPage({ loaderData }: Route.ComponentProps) {
  const { month, statement, failure } = loaderData;
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const location = useLocation();

  // true on a browser render, false on the server and during hydration (getServerSnapshot).
  const client = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  const [renderedInBrowser] = useState(client);
  const [animateStamp, setAnimateStamp] = useState(false);
  useLayoutEffect(() => {
    if (!renderedInBrowser || !month || !statement) return;
    let store: Storage | null = null;
    try {
      store = window.localStorage;
    } catch {
      store = null;
    }
    if (stampOnce(store, month)) setAnimateStamp(true);
  }, [renderedInBrowser, month, statement]);

  // Focus (S6): arriving by client navigation (the list's period cell, a PDF link) removed the
  // control the reader pressed, so focus fell to <body>; the statement's title takes it, and the
  // next Tab continues into the document. A server-rendered open never moves focus.
  useEffect(() => {
    const a = document.activeElement;
    if (renderedInBrowser && (!a || a === document.body)) document.getElementById("statement-title")?.focus();
  }, [renderedInBrowser]);

  const printed = useRef(false);
  const wantsPrint = new URLSearchParams(location.search).get("print") === "1";
  useEffect(() => {
    if (!wantsPrint || !statement || printed.current) return;
    printed.current = true;
    const ready = document.fonts?.ready ?? Promise.resolve();
    void ready.then(() => {
      const sp = new URLSearchParams(location.search);
      sp.delete("print");
      const search = sp.toString();
      navigate({ search: search ? `?${search}` : "" }, { replace: true, preventScrollReset: true });
      window.print();
    });
  }, [wantsPrint, statement, location.search, navigate]);

  if (!statement) {
    const f = failure ?? { kind: "error", status: null, message: "" };
    return (
      <div className={st.sheet}>
        <div className={st.toolbar}>
          <Link to="/workbench/audience/statements" className={st.back}>
            ← All statements
          </Link>
        </div>
        <h1 id="statement-title" tabIndex={-1}>
          {month ? `Traffic statement · ${monthName(month)}` : "Traffic statement"}
        </h1>
        <p className={f.kind === "error" ? st.error : st.empty} role="status">
          {f.kind === "error" ? <span aria-hidden="true">△ </span> : null}
          {failureWords(f, month)}
          {f.kind === "error" ? (
            <>
              {" "}
              <button
                type="button"
                className={st.print}
                onClick={() => revalidator.state === "idle" && revalidator.revalidate()}
                aria-disabled={revalidator.state === "loading"}
              >
                Try again
              </button>
            </>
          ) : null}
        </p>
      </div>
    );
  }

  return <StatementSheet body={statement} siteName={root?.siteName ?? ""} animateStamp={animateStamp} />;
}
