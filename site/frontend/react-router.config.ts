import type { Config } from "@react-router/dev/config";

// SSR is mandatory on public routes (ADR-0007, behavior-contract C-1): migrated
// clients arrive with SEO we must not break, and answer engines need server HTML.
// Self-hosted Node only — no Vercel/edge/ISR (ADR-0007). The custom server.js
// (Node + Express) is the deploy target; `react-router build` emits the SSR
// bundle it serves.
//
// v8 future flags: we opt INTO the behavior/build-only changes now (forward-
// compat, no code change) to silence their warnings and de-risk the v8 bump.
// We deliberately leave `v8_middleware` OFF — opting in rewrites the `context`
// API (loaders would read `context.get(...)` instead of `context.apiUrl`), a
// migration of server.js + every loader for zero current benefit. We stay on
// the stable `getLoadContext` seam and adopt middleware deliberately when v8
// ships or when we actually need route middleware (tracked follow-up).
export default {
  ssr: true,
  future: {
    v8_splitRouteModules: true,
    v8_viteEnvironmentApi: true,
    v8_passThroughRequests: true,
    v8_trailingSlashAwareDataRequests: true,
  },
} satisfies Config;
