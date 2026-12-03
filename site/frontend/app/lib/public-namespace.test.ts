// BACKLOG-0383 regression — a public static directory must never take a page's address.
//
// THE LOOP (proven on jh-demo, v1.0.6 lane, 2026-10-06). 0383 shipped the Tailor icons in
// `public/tailor/`, and johnhiemstra.com has a real page slugged `tailor`. Two rules, each
// correct alone, composed into a redirect loop:
//   1. server.js's `express.static("build/client")` (serve-static, `redirect` defaults to true)
//      sees `/tailor` name a DIRECTORY and answers 301 → `/tailor/`
//      (node_modules/serve-static/index.js, `createRedirectDirectoryListener`).
//   2. Caddy's one-URL-per-page rule (BACKLOG-0222, Caddyfile.template `@trailing_slash`)
//      strips the slash: `/tailor/` → 301 → `/tailor`.
// The page never renders. Reserving `tailor` would fix it by taking John's page away, so the
// rule here is the other way round: the static surface yields to pages.
//
// Two guards, both needed:
//   • NAMESPACE — every top-level entry in public/ is a name no page slug can take: outside the
//     slug alphabet (SLUG_REGEX, reserved-slugs.ts ≡ core/pages.py), or already reserved.
//   • MECHANISM — every express.static in server.js passes `redirect: false`, so even a public
//     directory that does collide falls through to the SSR page instead of redirecting.

import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { describe, expect, it } from "vitest";

import { RESERVED_SLUGS, SLUG_REGEX } from "./reserved-slugs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PUBLIC = join(ROOT, "public");

// `public/fonts/` predates 0383 and is the one named exception: moving it touches emit-fonts,
// the scaffold, the importer, alterations and every client's generated font tokens, so it is
// filed as its own item (BACKLOG-0383 "Follow-up"). Until then the MECHANISM guard below is what
// keeps a page slugged `fonts` reachable. Nothing new joins this list.
const FILED_EXCEPTIONS = new Set(["fonts"]);

describe("public/ never takes a page's address (0383 regression)", () => {
  it("every top-level public entry is outside the slug alphabet or a reserved slug", () => {
    const colliding = readdirSync(PUBLIC).filter(
      (name) => SLUG_REGEX.test(name) && !RESERVED_SLUGS.has(name) && !FILED_EXCEPTIONS.has(name),
    );
    expect(colliding).toStrictEqual([]);
  });

  it("a page slugged `tailor` is not shadowed: no public/tailor entry", () => {
    expect(readdirSync(PUBLIC)).not.toContain("tailor");
  });

  it("every express.static in server.js passes redirect: false", () => {
    const src = readFileSync(join(ROOT, "server.js"), "utf8");
    const calls = [...src.matchAll(/express\.static\(([^)]*)\)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) expect(args).toMatch(/redirect:\s*false/);
  });
});

// The mechanism itself, on a real express + serve-static, so the guard above is not a string
// match on faith: with the default options the directory answers 301; with redirect:false the
// request reaches the next handler (in server.js, the SSR page).
async function get(app: express.Express, path: string) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual" });
    return { status: res.status, location: res.headers.get("location"), body: await res.text() };
  } finally {
    server.close();
  }
}

function appWith(opts: Parameters<typeof express.static>[1]) {
  const dir = mkdtempSync(join(tmpdir(), "public-ns-"));
  mkdirSync(join(dir, "tailor"));
  writeFileSync(join(dir, "tailor", "icon.ico"), "x");
  const app = express();
  app.use(express.static(dir, opts));
  app.get("*", (_req, res) => res.status(200).send("the page"));
  return app;
}

describe("the loop's two halves", () => {
  it("serve-static's default redirects a directory path to its slashed form", async () => {
    const res = await get(appWith({ maxAge: "1h" }), "/tailor");
    expect(res.status).toBe(301);
    expect(res.location).toBe("/tailor/");
  });

  it("Caddy's @trailing_slash regex sends that slashed form straight back", () => {
    const caddy = readFileSync(join(ROOT, "../docker/Caddyfile.template"), "utf8");
    const m = caddy.match(/path_regexp trailing (\S+)/);
    expect(m).not.toBeNull();
    expect("/tailor/".replace(new RegExp(m![1]), "$1")).toBe("/tailor");
  });

  it("with redirect: false the request falls through to the page", async () => {
    const res = await get(appWith({ maxAge: "1h", redirect: false }), "/tailor");
    expect(res.status).toBe(200);
    expect(res.body).toBe("the page");
    // and a real asset under the directory is still served
    const asset = await get(appWith({ maxAge: "1h", redirect: false }), "/tailor/icon.ico");
    expect(asset.body).toBe("x");
  });
});
