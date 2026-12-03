# TailorReact frontend — self-hosted Node (ADR-0007: no Vercel/edge/ISR).
# Multi-stage: install → build → prod-deps → runtime. Node 22 (ADR-0003).
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
# BACKLOG-0394 — modes set HERE, not inherited. The build context carries whatever modes the
# caller's umask gave the tree (a 077 shell writes 0600 / 0700, and IMAGES=local extracts
# `git archive` under that umask), and Vite copies public/ into build/ keeping them. The runtime
# stage below copies these two trees as root-owned, so `node` reads them only if others can.
# u=rwX,go=rX: files 0644, directories and anything already executable 0755.
RUN chmod -R u=rwX,go=rX build app/styles

FROM node:22-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# --chmod=0644 on every file taken straight from the build context, for the same reason (0394).
COPY --chmod=0644 package.json package-lock.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --chmod=0644 server.js ./
# BACKLOG-0311 — the site's SCSS token tree, so `apply-alteration.sh --css site.scss` compiles on a
# deployed box. A box's /srv/<slug> holds compose, Caddyfile, .env and scripts/, not the source
# tree; the image is the only place this site's `_taste-generated.scss` exists there. Carrying it
# here means the layer compiles against the SAME tokens the running build was made from. Sources
# only (a few KB), root-owned and read-only to `node`, like everything else in /app.
COPY --from=build /app/app/styles ./app/styles
# BACKLOG-0238 — the SSR server parses every public request with the whole production npm
# tree, so it does not run as root. node:alpine ships a non-root `node` user (uid 1000).
# The files above stay root-owned on purpose: `node` can read /app and cannot rewrite it,
# and the server writes nothing to disk (checked: no fs write in server.js or app/**).
# Port 3000 is unprivileged, so nothing here needs root.
USER node
EXPOSE 3000
# The custom Express server serves the SSR build (createRequestHandler) and is
# the per-request context seam (apiUrl / CSP nonce / authed). Started directly —
# self-hosted Node, no platform runtime.
CMD ["node", "server.js"]
