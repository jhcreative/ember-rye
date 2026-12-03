import { data, redirect, useRevalidator, useSearchParams } from "react-router";

import type { Route } from "./+types/workbench.audience.not-found";
import { NotFoundLedger } from "../components/traffic/notfound/NotFoundLedger";
import { PeriodHead } from "../components/traffic/PeriodHead";
import type { RedirectActionResult } from "../components/traffic/redirect/AddRedirectPanel";
import s from "../components/traffic/traffic.module.scss";
import { backendErrorMessage, backendHeaders, forwardedForHeaders } from "../lib/api.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { ingestOnOpen, signInIfLapsed } from "../lib/traffic/audience.server";
import { parseClassFilter, parsePeriod } from "../lib/traffic/filter";
import { getNotFound, getPublishedPages } from "../lib/traffic/ledger-api.server";
import type { RedirectBulkResult } from "../lib/traffic/ledger-types";
import { validateSitePath } from "../lib/traffic/redirect";
import { audienceShouldRevalidate } from "../lib/traffic/revalidate";

// /workbench/audience/not-found — Audience → Not found: "Pages that weren't there" (BACKLOG-0265
// S4, Jony §4; its own tab since ADR-0105). The 404 ledger for the chosen window, with "Add
// redirect" on each page-shaped path (the action below). The period switch sits in the Audience
// layout's sticky header; the published page list is what a redirect can point at.

export function meta(): Route.MetaDescriptors {
  return [{ title: "Workbench · Audience · Not found" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const period = parsePeriod(new URL(request.url).searchParams);
  await ingestOnOpen(context.apiUrl, request);
  const [notFound, pages] = await Promise.all([
    getNotFound(context.apiUrl, request, period),
    getPublishedPages(context.apiUrl, request),
  ]);
  signInIfLapsed(request, [notFound, pages]);
  return { period, notFound, pages: pages.ok ? pages.data : [] };
}

/**
 * "Add redirect" (S4, Jony D-35): ONE rule through `PUT /api/redirects`, on the owner's click
 * only (Orly M-5). Both paths are checked against the site-path rules here as well as in the
 * panel; the backend is still the authority and answers with its honest manifest, and a skip
 * comes back as its reason for the panel to put into words (D-36). The write is audited with
 * `actor_ip`, so the viewer's address rides along (forwardedForHeaders, BACKLOG-0086).
 */
export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const rawFrom = String(form.get("from") ?? "");
  const rawTo = String(form.get("to") ?? "");
  const fail = (message: string, status: number): ReturnType<typeof data<RedirectActionResult>> =>
    data({ ok: false, from: rawFrom, to: rawTo, message }, { status });
  if (form.get("intent") !== "add-redirect") return fail("Unknown action.", 400);
  const from = validateSitePath(rawFrom);
  const to = validateSitePath(rawTo);
  if (!from.ok) return fail(from.reason, 400);
  if (!to.ok) return fail(to.reason, 400);

  let res: Response;
  try {
    res = await fetch(`${context.apiUrl}/api/redirects`, {
      method: "PUT",
      headers: {
        ...backendHeaders(request, true),
        ...forwardedForHeaders(request),
      },
      body: JSON.stringify({
        rules: [{ old_path: from.path, new_path: to.path }],
      }),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch {
    return fail("The server didn't answer in time.", 504);
  }
  if (res.status === 401) throw redirect("/login?next=/workbench/audience/not-found");
  if (!res.ok)
    return fail(await backendErrorMessage(res, `The redirect wasn't added (${res.status}).`), res.status);
  const manifest = (await res.json().catch(() => null)) as RedirectBulkResult | null;
  const skip = manifest?.skipped?.[0]?.reason;
  if (skip)
    return data<RedirectActionResult>({
      ok: false,
      from: from.path,
      to: to.path,
      skip,
    });
  if (!manifest || manifest.upserted !== 1) return fail("The server's answer couldn't be read.", 502);
  return data<RedirectActionResult>({ ok: true, from: from.path, to: to.path });
}

export const shouldRevalidate = audienceShouldRevalidate;

export default function NotFoundTab({ loaderData }: Route.ComponentProps) {
  const { period, notFound, pages } = loaderData;
  const [searchParams] = useSearchParams();
  const revalidator = useRevalidator();
  return (
    <div className={`${s.page} ${s.withPeriod}`}>
      <PeriodHead title="Not found" hideTitle />
      <NotFoundLedger
        result={notFound}
        period={period}
        selected={parseClassFilter(searchParams)}
        pages={pages}
        onRetry={() => revalidator.revalidate()}
        busy={revalidator.state === "loading"}
      />
    </div>
  );
}
