// Types the `context` argument every loader/action receives — the shape
// server.js's getLoadContext returns. This module augmentation makes
// `context.apiUrl` / `.cspNonce` / `.authed` type-safe across the app.
//
// (SvelteKit analog: the `App.Locals` interface in app.d.ts. RR7 analog of
// `event.locals` is this AppLoadContext.)
import "react-router";

declare module "react-router" {
  interface AppLoadContext {
    /** Backend base URL (env PUBLIC_API_URL). Server-to-server fetch target. */
    apiUrl: string;
    /** Per-response CSP nonce; injected page <script> tags must carry it. */
    cspNonce: string;
    /** Session-cookie presence only. The backend is the real auth authority. */
    authed: boolean;
    /**
     * The public bootstrap script's URL (ADR-0093): the hashed `public-enhance-*.js` from the
     * manifest server.js reads once at boot, or the source path in dev. Emitted on a brochure
     * document in place of <Scripts>.
     */
    publicEnhanceUrl: string;
    /**
     * BACKLOG-0205 — true for a DOCUMENT request, false for a client navigation's `.data`
     * request. A document already carries the page's rendered strings, so its loader data
     * need not ship them twice (lib/in-document). Optional, and absent means "not a
     * document": the fail-safe direction ships full data.
     */
    documentRequest?: boolean;
  }
}
