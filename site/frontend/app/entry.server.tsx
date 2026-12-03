/**
 * Server entry — the SSR render that streams HTML to the client.
 *
 * WHY THIS FILE EXISTS (the bug it fixes): React Router's *default* server entry
 * renders without a CSP nonce. But the framework emits inline `<script>` blocks
 * during streaming — `window.__reactRouterContext.streamController.enqueue(...)`
 * (the loader data) and `.close()`. Those are NOT the scripts that `<Scripts>`
 * renders in root.tsx (which already get the nonce); they are injected by the
 * server renderer here. With `script-src 'self' 'nonce-...'` (server.js / csp.ts)
 * and no nonce on these inline blocks, the browser BLOCKS them — so the loader
 * data never reaches the client and hydration/interactivity dies (the editor's
 * create flow among them). curl-level checks miss this because curl doesn't
 * enforce CSP; only a real browser does.
 *
 * WHAT THIS DEFENDS / how: we read the per-response nonce from `loadContext`
 * (server.js `getLoadContext` → `cspNonce`, the SAME value used in the CSP header)
 * and pass it to BOTH `<ServerRouter nonce>` (tags the framework's streaming
 * inline scripts) AND `renderToPipeableStream({ nonce })` (tags React's own
 * bootstrap module script). One nonce, header and every inline script agree, so
 * script-src stays nonce-gated (no `unsafe-inline`) and T-T1 (XSS) holds.
 */

import { PassThrough } from "node:stream";

import { createReadableStreamFromReadable } from "@react-router/node";
import { isbot } from "isbot";
import { renderToPipeableStream } from "react-dom/server";
import type { AppLoadContext, EntryContext } from "react-router";
import { ServerRouter } from "react-router";

// Abort the stream well after the slowest expected loader so a hung render can't
// pin a connection open forever.
export const streamTimeout = 5_000;

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  loadContext: AppLoadContext,
) {
  // The per-response CSP nonce, from server.js getLoadContext. Typed loosely
  // because AppLoadContext is app-defined (see app/load-context.ts).
  const nonce = (loadContext as { cspNonce?: string }).cspNonce;

  return new Promise((resolve, reject) => {
    let shellRendered = false;
    const userAgent = request.headers.get("user-agent");

    // Bots / SPA mode want the fully-rendered document (onAllReady); browsers get
    // the streamed shell ASAP (onShellReady). Matches the RR7 default entry.
    const readyOption: "onAllReady" | "onShellReady" =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode
        ? "onAllReady"
        : "onShellReady";

    const { pipe, abort } = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} nonce={nonce} />,
      {
        // Nonce for React's bootstrap script (the module import that boots
        // hydration). ServerRouter's `nonce` prop covers the framework's
        // streaming data scripts.
        nonce,
        [readyOption]() {
          shellRendered = true;
          const body = new PassThrough();
          const stream = createReadableStreamFromReadable(body);

          responseHeaders.set("Content-Type", "text/html");
          resolve(
            new Response(stream, {
              headers: responseHeaders,
              status: responseStatusCode,
            }),
          );
          pipe(body);
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          // Log streaming errors once the shell is already out (can't change
          // the status at that point) — never swallow them (PQ-5).
          if (shellRendered) {
            console.error(error);
          }
        },
      },
    );

    // Give loaders the full streamTimeout before forcibly aborting.
    setTimeout(abort, streamTimeout + 1000);
  });
}
