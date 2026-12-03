import { redirect } from "react-router";

import type { Route } from "./+types/workbench.audience.requests";
import { getRequests } from "../lib/traffic/ledger-api.server";
import { parsePeriod } from "../lib/traffic/filter";

// /workbench/audience/requests — a resource route (no component): the request explorer's data,
// loaded by a fetcher only when an owner opens the explorer (BACKLOG-0265 S4, Jony D-38). The
// browser never talks to /api/analytics/* itself; this hop carries the cookie and the timeout
// (`getRequests` → PAGE_FETCH_TIMEOUT_MS) and returns a Result the explorer puts into words.

export async function loader({ request, context }: Route.LoaderArgs) {
  const period = parsePeriod(new URL(request.url).searchParams);
  const result = await getRequests(context.apiUrl, request, period);
  if (!result.ok && result.error.kind === "unauthenticated")
    throw redirect("/login?next=/workbench/audience");
  return result;
}
