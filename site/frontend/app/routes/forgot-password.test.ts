/**
 * BACKLOG-0271 / PR #240 J-2 — /forgot-password says who can fix a site with no reset origin.
 *
 * The backend answers 503 RESET_UNAVAILABLE when neither APP_BASE_URL nor ORIGIN names a host
 * (before the account lookup, so it is a fact about the SITE, not an address). "Try again"
 * would be a lie there — no retry can fix configuration — so the page shows the backend's own
 * message. Any OTHER 503 (a proxy's HTML error page, a body that is not our envelope) is not
 * that fact, and still gets the generic message.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { action } from "./forgot-password";

const MESSAGE =
  "Password reset isn't available on this site right now. Please contact the site's administrator.";

function post(): never {
  return {
    request: new Request("https://example.com/forgot-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "someone@example.test" }),
    }),
    context: { apiUrl: "http://backend:8000" },
    params: {},
  } as never;
}

function backendAnswers(res: Response) {
  vi.stubGlobal("fetch", vi.fn(async () => res));
}

afterEach(() => vi.unstubAllGlobals());

describe("forgot-password action on a 503", () => {
  it("shows the backend's RESET_UNAVAILABLE message, not 'try again'", async () => {
    backendAnswers(
      new Response(JSON.stringify({ error: { code: "RESET_UNAVAILABLE", message: MESSAGE } }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
    expect(await action(post())).toEqual({ error: MESSAGE });
  });

  it("falls through to the generic message on a 503 that is not our envelope", async () => {
    backendAnswers(new Response("<html>502 Bad Gateway</html>", { status: 503 }));
    expect(await action(post())).toEqual({ error: "Something went wrong. Please try again." });
  });

  it("still reports 'sent' on a 200 (T-I5: the page never branches on the account)", async () => {
    backendAnswers(new Response(JSON.stringify({ status: "ok", message: "x" }), { status: 200 }));
    expect(await action(post())).toEqual({ sent: true });
  });
});
