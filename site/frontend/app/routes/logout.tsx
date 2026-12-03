import { redirect } from "react-router";

import type { Route } from "./+types/logout";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// GET /logout → bounce to /login. The real logout is the POST action below,
// which asks the backend to clear the HttpOnly session cookie and forwards the
// resulting Set-Cookie to the browser.
export function loader(_: Route.LoaderArgs) {
  throw redirect("/login");
}

export async function action({ context }: Route.ActionArgs) {
  const res = await fetch(`${context.apiUrl}/api/auth/logout`, {
    method: "POST",
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  const headers = new Headers();
  // Forward all Set-Cookie clears — both the session and the expiry companion
  // (ADR-0018). `.getSetCookie()` returns every value; `.get` would drop one.
  for (const cookie of res.headers.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }
  throw redirect("/login", { headers });
}
