# `templates/frontend-react/` — Tailor instance frontend (React)

The **TailorReact** variant: React Router v7 (framework mode), SSR, self-hosted
Node. One of three interchangeable frontends behind an identical behavior
contract (`docs/architecture/day-0-behavior-contract.md`); chosen per instance
via the scaffold `--frontend react` flag (ADR-0007, ADR-0008).

For `Ember and Rye` (slug `er-v1110b`) once scaffolded; this committed template is the
generic source the scaffold copies and token-substitutes.

## Develop

```sh
npm install
cp .env.example .env   # ONCE — dev auto-loads it; set PUBLIC_API_URL etc.
npm run dev            # Express + Vite middleware, HMR (server.js loads .env in dev)
npm run typecheck      # react-router typegen && tsc
npm run build          # SSR + client bundles into build/
npm start              # production: NODE_ENV=production node server.js
```

`npm run dev` auto-loads `.env` (server.js, dev only) — set it once and never
re-export env again. `env.server` still validates at request time, so a missing
required var fails fast.

### Fast loop: HMR frontend against a running backend
To iterate on this template with hot reload against real data, keep a backend up
(e.g. a generated instance's Docker stack — `docker compose -f docker-compose.yml
-f docker-compose.local.yml up -d`, Caddy on `:8080`) and point dev at it:

```sh
# in .env
PUBLIC_API_URL=http://localhost:8080   # the running stack's Caddy → backend
```

Then `npm run dev` here renders live pages (home, [slug]) with HMR — no image
rebuild, no scaffold, no re-config per change. Develop in the template; generate
an instance only to verify the scaffolded output.

## Shape

- `server.js` — custom Node/Express server. SSR handler + the per-request
  context seam (`getLoadContext`: apiUrl / CSP nonce / cookie-presence authed).
  The SvelteKit variant's `hooks.server.ts` analog.
- `app/root.tsx` — document shell + sitewide chrome + root loader (auth gate +
  menu + env-derived head/footer) + ErrorBoundary.
- `app/routes/` — home + `:slug` (scoped page render), login/logout, editor +
  ops (gated stubs at v1), AEO artifacts (robots/sitemap/llms/AGENTS), `/home`
  308→`/`.
- `app/lib/` — `scope` (CSS scoping + IIFE), `auth`, `menu`, `reserved-slugs`,
  `csp` (ported, framework-agnostic), `env.server` (RR7 env validation),
  `render-page.server` (the shared SCSS→scope pipeline), `api/types.gen.ts`
  (generated from the backend OpenAPI — never hand-edit; run
  `node scripts/gen-api-types.mjs`).
- `app/_theme.scss` — theme tokens; the scaffold overwrites this per instance
  (ADR-0006). `app/app.scss` consumes it.

## Parity notes

- SSR is mandatory on public routes; self-hosted Node only — no Vercel/edge/ISR
  (ADR-0007).
- No Tailwind — hand-rolled SCSS on the shared token set (BP-3).
- Unlike the Svelte variant, per-instance head values come from `.env` (the root
  loader), not scaffold tokens in source — keeping every `.tsx` buildable
  standalone.
- Follow-ups: the page editor (Monaco) and the analytics/consent/flags/error
  Day-0 modules are stubs to flesh out, matching the Svelte variant's sequencing.
