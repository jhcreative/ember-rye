import { expect, test as setup, type APIRequestContext } from "@playwright/test";

import { solidPng } from "./png";
import { expectOk } from "./expect-response";

/**
 * Provision the pages the suite authors against.
 *
 * Why this file exists: the specs assumed seeded pages were in Blocks mode. That was
 * never true on a FRESH scaffold, which is the only kind CI builds. Migration 0015
 * flipped the `content_mode` server-default 'code' → 'blocks', but deliberately did NOT
 * rewrite existing rows ("Code-mode pages stay Code") — so the pages seeded before it
 * (`about`) is still Code, and `home` is the only Blocks page, converted explicitly by
 * 0017. The rest of the slugs the specs reference never existed on a cold scaffold at all.
 *
 * The visible symptom was a stale-selector error: specs clicked a button named
 * "New Panel" and timed out. "New Panel" is the TITLE of the add-block dialog — the
 * dialog only exists once the block editor renders, and the block editor only renders
 * in Blocks mode. Every spec was authoring against a Code-mode page, so nothing it
 * needed was on screen. One cause, eighteen apparent rots.
 *
 * Provisioning them here (rather than relying on seed data, or on a developer's warm
 * instance) makes the suite hermetic: it passes against a cold scaffold, which per
 * PP-14 is the gate that actually matters. PQ-7 — clean state by construction.
 *
 * Fixture pages are created with `nav_area: "private"`. Top-level *header* pages are
 * "pillars" and capped at 5 (MAX_PILLARS, routers/pages.py); private pages are
 * top-level but excluded from that cap and from the public nav, so provisioning
 * cannot trip PILLAR_LIMIT or alter what a visitor sees.
 */

/** Every slug the specs author against, with the title used if it must be created.
 *
 * `parent` makes a row a CHILD of that pillar. The pages table's grouped view — indented
 * children, and the indent dropping while sorted — needs a parent/child pair to assert
 * against, and it had been borrowing migration 0027's seeded `services/web-design`.
 * Migration 0035 removed that from the client seed on purpose: it is JHC's own agency
 * service list, and a client site should not ship with it.
 *
 * The same reasoning applied to the fixture (John, 2026-07-27): that pair should not exist
 * anywhere, including in test data. The first fix replaced it with neutral, obviously
 * test-owned names — `Team`, `Sub Page`, `Services`, `Contact`.
 *
 * That was half the answer, and John closed the other half (2026-07-30): the fixture should
 * not invent NEUTRAL filler either. The e2e suite exists to prove the REFERENCE SITE, so its
 * content is Ember & Rye's — the same jazz supper club the showcase seed dresses an instance
 * into (tools/showcase/seed_showcase.py). A spec that authors into `Our Story` and
 * `Winter Sessions` is exercising the pages we actually ship and demo; one that authored into
 * `Team` and `Sub Page` was proving the editor against ephemeral randomness that exists
 * nowhere else. Same structural roles, real names.
 *
 * It pays a second dividend: on an instance already dressed by the showcase seed these pages
 * EXIST, so the fixture adopts them instead of adding another top-level pillar — which is
 * what made the suite unrunnable against a showcase site (it tripped PILLAR_LIMIT at 5 while
 * the seed ships 10).
 *
 * `about` and `blog` keep their names: About is a baked default on every scaffold (migration,
 * footer nav) and Blog is the blog module's own pillar. Both are genuine Ember & Rye pages
 * too, so neither is filler.
 */
const FIXTURE_PAGES = [
  { slug: "about", title: "About" },
  { slug: "menu", title: "Menu" },
  { slug: "visit", title: "Visit" },
  // `our-story` is the ONE header pillar the fixture owns, because the pages table only nests
  // children under HEADER pillars — flattenForTable renders footer and private pages flat,
  // so a child of a private parent is not merely un-indented, it is absent from the table
  // entirely. Every other fixture page stays private and out of the public nav.
  { slug: "our-story", title: "Our Story", nav: "header" as const },
  { slug: "blog", title: "Blog" },
  { slug: "winter-sessions", title: "Winter Sessions", parent: "our-story" },
  // QA-04 — `signup-block` gets its OWN authoring page. It used to author on `our-story`,
  // which `blocks08-offsite-links` also clears and rewrites; the suite passed only because
  // `blocks08` happens to sort first. That is ordering luck, not a property.
  { slug: "e2e-signup-editor", title: "Signup Editor Fixture" },
  // BLOCKS-08 gets its own two pages for the same reason, 2026-09-10 — the lesson above was
  // learned once and not applied here. It authored on `about` and round-tripped on
  // `our-story`, both slugs a real site has; the round-trip page PERSISTS AND PUBLISHES.
  { slug: "e2e-blocks-authoring", title: "Blocks Authoring Fixture" },
  { slug: "e2e-blocks-roundtrip", title: "Blocks Round-trip Fixture" },
] as const;

/**
 * A real 2×2 PNG. The picker's "Single image" flow inserts the block WITH a chosen image
 * (John, 2026-07-10) — cancelling the picker inserts nothing — so an EMPTY media library
 * makes every image-authoring spec unaddable. A cold scaffold ships no media, so the suite
 * has to provide its own. Bytes, not a stub: the upload path sniffs the magic number and
 * 415s anything it cannot identify as an image.
 */
const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

setup("seed one library image", async ({ request }) => {
  const existing = await request.get("/api/media?limit=1");
  if (existing.ok()) {
    const body = await existing.json();
    const items = Array.isArray(body) ? body : (body.items ?? []);
    if (items.length > 0) return; // idempotent — a prior run already seeded one
  }
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: "e2e-seed.png", mimeType: "image/png", buffer: PNG_2X2 },
      name: "e2e-seed.png",
    },
  });
  expect(
    res.status(),
    `could not seed a library image: ${await res.text()}`,
  ).toBe(201);
});

/**
 * Why the readback below is instrumented rather than trusted.
 *
 * On 2026-07-26 a CI run aborted the WHOLE suite (`78 did not run`) with
 * `fixture page unreadable (404)`: the create returned 2xx and the very next
 * read 404'd. A re-run of the identical commit passed. Three sessions assumed a
 * read-after-write hazard in the API. **That was measured and is wrong** — 76 consecutive
 * create-then-preview-read cycles against a cold instance, sequential AND under six
 * concurrent readers, produced zero misses.
 *
 * What makes the symptom unreadable is that `GET /{slug}?preview=1` reveals a draft only
 * when the caller is BOTH asking to preview AND authenticated (`routers/pages.py`
 * `get_page`; `core/auth.py` `authenticated_claims_or_none` NEVER raises). An
 * unauthenticated preview read therefore returns **404, not 401** — deliberately, so page
 * existence does not leak to anonymous callers. The consequence for this fixture is that
 * one 404 means two completely different things:
 *
 *   · the row genuinely is not there, or is not TOP-LEVEL (`/{slug}` does not resolve a
 *     child), or
 *   · the row is fine and *we* stopped being an authenticated editor.
 *
 * So we do not guess. On a failed readback we retry a bounded number of times (a genuine
 * transient must not cost 78 tests), we say LOUDLY when a retry was needed so a real
 * defect cannot hide behind the retry, and if it still fails we report the facts that
 * discriminate the two causes instead of the bare status.
 */
const READBACK_ATTEMPTS = 5;

async function readBackFixturePage(
  request: APIRequestContext,
  // A PATH, not a bare slug: a child is addressed as `{pillar}/{child}` (UPM-01 makes
  // slugs unique per parent, not globally), and the name mattering here is the difference
  // between reading the right row and reading none.
  path: string,
) {
  let res = await request.get(`/api/pages/${path}?preview=1`);
  for (let attempt = 2; attempt <= READBACK_ATTEMPTS && !res.ok(); attempt++) {
    await new Promise((r) => setTimeout(r, 150 * attempt));
    res = await request.get(`/api/pages/${path}?preview=1`);
    if (res.ok()) {
      // NOT silent. If this ever prints, the create→read gap is real and this message is
      // the evidence that it is being papered over — chase it, do not raise the retries.
      console.warn(
        `[fixtures] '${path}' was unreadable on the first try and needed ${attempt} ` +
          `reads. The retry MASKED something — this is not normal, see fixtures.setup.ts.`,
      );
    }
  }
  return res;
}

/** The facts that tell "the row isn't there" apart from "we aren't an editor any more". */
async function diagnoseUnreadable(
  request: APIRequestContext,
  slug: string,
): Promise<string> {
  const parts: string[] = [];

  const me = await request.get("/api/auth/me");
  parts.push(
    me.ok()
      ? "session: still authenticated"
      : `session: NOT authenticated (${me.status()}) — a preview read 404s when anonymous, ` +
        `so THIS is the cause, not a missing row`,
  );

  const list = await request.get("/api/pages");
  if (!list.ok()) {
    parts.push(`page list: unreadable (${list.status()})`);
  } else {
    const body = await list.json();
    const rows = Array.isArray(body) ? body : (body.items ?? []);
    const hit = rows.find((p: { slug?: string }) => p?.slug === slug);
    parts.push(
      hit
        ? `row: EXISTS (status=${hit.status ?? "?"}, parent_slug=${hit.parent_slug ?? "null"}) — ` +
          `if parent_slug is non-null the row is a CHILD and /{slug} cannot resolve it`
        : `row: absent from /api/pages (${rows.length} pages listed)`,
    );
  }
  return parts.join(" · ");
}

setup("provision blocks-mode fixture pages", async ({ request }) => {
  for (const entry of FIXTURE_PAGES) {
    const { slug, title } = entry;
    const parent = "parent" in entry ? (entry.parent as string) : undefined;
    // Default private — a fixture page must not appear in the client's public nav unless
    // a test needs it there.
    const navArea = "nav" in entry ? (entry.nav as string) : "private";
    // A child is addressed by its COMPOSITE path (`/pillar/child`) — slugs are unique per
    // parent, not globally (UPM-01), so the bare slug would read the wrong row or none.
    const path = parent ? `${parent}/${slug}` : slug;
    // `?preview=1` is load-bearing: a page we created on a previous run is status=draft,
    // and the plain GET serves published pages only — it 404s on a draft. Without preview
    // the check reports "missing", the create then collides with the existing slug, and
    // the whole setup fails with an opaque VALIDATION_ERROR. Ask the question that
    // actually means "does this row exist".
    let res = await request.get(`/api/pages/${path}?preview=1`);

    if (res.status() === 404) {
      // html/js/scss are REQUIRED by PageCreate even though Blocks mode ignores them.
      const created = await request.post("/api/pages", {
        data: {
          slug,
          title,
          html: "",
          js: "",
          scss: "",
          nav_area: navArea,
          ...(parent ? { parent_slug: parent } : {}),
        },
      });
      expect(
        created.ok(),
        `could not create fixture page '${path}' (${created.status()}): ${await created.text()}`,
      ).toBeTruthy();
      res = await readBackFixturePage(request, path);
    }

    if (!res.ok()) {
      expect(
        res.ok(),
        `fixture page '${path}' unreadable (${res.status()}) after ${READBACK_ATTEMPTS} ` +
          `attempts — ${await diagnoseUnreadable(request, path)}`,
      ).toBeTruthy();
    }
    const page = await res.json();

    // ── THIS SUITE IS DESTRUCTIVE, AND IT NOW SAYS SO BEFORE THE FIRST WRITE ──────────
    //
    // The PUT below sends `blocks: []` unconditionally, because the suite must start from
    // ONE known state (PQ-7). Against a cold scaffold that replaces a seeded example. Against
    // an instance carrying a real site it DESTROYS THAT PAGE, silently — no error, no
    // warning; the page simply renders empty afterwards.
    //
    // That happened on 2026-09-10: a full run against an instance loaded with a live client
    // site blanked `/about` (8 authored blocks → 0). The slug is not an accident of that one
    // instance — `about` is a baked default on every scaffold and is a slug essentially every
    // real site has, so this suite and real content collide by construction.
    //
    // WHY AN ACKNOWLEDGEMENT AND NOT A HEURISTIC. "Has blocks" cannot separate a seeded
    // example from authored work: migration 0035 seeds `about` WITH a section, so refusing on
    // content would fail every honest cold run, and any block-count threshold is a number
    // nobody chose. Whether an instance is disposable is a fact only the operator has.
    //
    // Cheap for the gate: set it once in the documented command. Loud for a human who points
    // the suite at something real — which is the case that costs work.
    const destructiveOk = process.env.E2E_DESTRUCTIVE_OK === "1";
    const wouldDestroy = (page.blocks?.length ?? 0) > 0 || Boolean(page.html);
    if (wouldDestroy && !destructiveOk) {
      const what =
        (page.blocks?.length ?? 0) > 0
          ? `${page.blocks.length} block(s)`
          : `${(page.html as string).length} chars of html`;
      throw new Error(
        `REFUSING TO BLANK '${path}': it holds ${what} this suite did not author.\n` +
          `\n` +
          `  The e2e fixtures rewrite these slugs from empty and will DESTROY that content:\n` +
          `    ${FIXTURE_PAGES.map((f) => f.slug).join(", ")}\n` +
          `\n` +
          `  If this instance is disposable, say so:  E2E_DESTRUCTIVE_OK=1 npx playwright test\n` +
          `  If it is not, run the gate against a cold scaffold instead — an instance cannot\n` +
          `  be both the gate and a site anyone is looking at.`,
      );
    }

    // Already in the exact state we want — nothing to do. `html` is part of the test:
    // a page can sit in Blocks mode while still carrying leftover Code-mode html, and
    // skipping on mode alone would leave that drift in place run after run. The suite
    // must start from ONE known state (PQ-7), not "whatever the last run left".
    if (
      page.content_mode === "blocks" &&
      (page.blocks?.length ?? 0) === 0 &&
      !(page.html ?? "")
    ) {
      continue;
    }

    const common = {
      title: page.title ?? title,
      js: page.js ?? "",
      scss: page.scss ?? "",
    };

    // The API enforces ONE source of content, and the two rules interlock:
    //   · `content_mode: "blocks"` with non-empty `html` is a 422 — any html, even
    //     "<p>x</p>" (verified). So the seeded Code-mode html cannot ride along.
    //   · In Blocks mode the `html` field is VALIDATED BUT IGNORED — sending "" does
    //     not clear stored html. Only a Code-mode write clears it (verified).
    // Hence: clear from Code first, then flip. Skipping step 1 leaves inert leftover
    // html that reappears the moment a spec flips the page back to Code.
    if (page.html) {
      const cleared = await request.put(`/api/pages/${path}`, {
        data: { ...common, html: "", content_mode: "code", blocks: [] },
      });
      expect(
        cleared.ok(),
        `could not clear html on '${path}' (${cleared.status()}): ${await cleared.text()}`,
      ).toBeTruthy();
    }

    // Flip to Blocks and start from an empty stack.
    const put = await request.put(`/api/pages/${path}`, {
      data: { ...common, html: "", content_mode: "blocks", blocks: [] },
    });
    expect(
      put.ok(),
      `could not put fixture page '${path}' into Blocks mode (${put.status()}): ${await put.text()}`,
    ).toBeTruthy();
  }
});

/**
 * ALBUM-03 — provision the album pillar the card-grid spec asserts against.
 *
 * WHY A FIXTURE AND NOT THE SHOWCASE SEED: the spec originally pointed at the showcase
 * seed's `our-story` (tools/showcase/seed_showcase.py), which CI does not run — so on a
 * cold scaffold the whole file had to skip. It is now hermetic, per this file's own
 * contract: it passes against a cold scaffold, which per PP-14 is the gate that matters.
 *
 * The four children deliberately walk EVERY rung of the ALBUM-02 cover resolver, so the
 * rendered grid is the proof each rung resolves rather than a claim that it does:
 *   1. thumbnail_media_id   — the authored cover
 *   2. hero_media_id        — no thumbnail; falls back to the hero
 *   3. first gallery image  — no thumbnail, no hero; falls into the gallery
 *   4. nothing              — the typographic cover (Jony's constant form)
 *
 * `nav_area: "header"` ON THE PILLAR, and it has to be (2026-09-11): a child may only hang
 * off a pillar — top-level AND header — so the `private` this used to use is no longer a
 * legal parent. It was private to stay out of the 5-pillar cap; the cap is not at risk here
 * (a cold scaffold seeds ONE header pillar, `our-story` adds a second, this is the third of
 * five), and the cap failing loudly beats children living somewhere nothing links to.
 *
 * Pillar AND children are PUBLISHED, because a draft parent makes every child URL 404 and
 * would leave the grid empty. Idempotent: re-running re-PUTs the same state (PQ-7 — one
 * known state, not "whatever the last run left").
 */
const ALBUM_PILLAR = "album-fixture";

setup("provision the ALBUM-03 album pillar", async ({ request }) => {
  // A DISTINCT cover per rung, each large enough to prove a real 4:5 crop.
  //
  // Both properties are load-bearing and the suite's shared 2×2 seed image has neither:
  //   • SIZE — the media route downscales only and caps at the source width, so a 2×2
  //     source can never yield the 400×500 rendition E2E-2 reads pixels from. 1000×1250
  //     covers both allowlisted crop widths (400 and 900).
  //   • DISTINCTNESS — three rungs sharing one image produce three identical URLs, which
  //     is indistinguishable from ONE rung firing three times. Different colours make
  //     "the ladder is wired" an actual assertion (E2E-4).
  const COVERS: Array<{ rung: string; rgb: [number, number, number] }> = [
    { rung: "thumb", rgb: [24, 42, 74] },
    { rung: "hero", rgb: [122, 58, 32] },
    { rung: "gallery", rgb: [40, 84, 60] },
  ];
  const mediaIds: Record<string, string> = {};
  for (const { rung, rgb } of COVERS) {
    const name = `album-fixture-${rung}.png`;
    const res = await request.post("/api/media", {
      multipart: {
        file: { name, mimeType: "image/png", buffer: solidPng(1000, 1250, rgb) },
        name,
      },
    });
    // 201 on a fresh upload; a re-run dedupes on the exact filename (409), so read the
    // existing row rather than failing — this setup must be idempotent (PQ-7).
    if (res.status() === 201) {
      mediaIds[rung] = (await res.json()).id;
      continue;
    }
    const list = await request.get(`/api/media?limit=200`);
    await expectOk(list, `could not list media to resolve '${name}'`);
    const body = await list.json();
    const items: Array<{ id: string; filename: string }> = Array.isArray(body)
      ? body
      : (body.items ?? []);
    const found = items.find((m) => m.filename === name);
    expect(found, `upload of '${name}' returned ${res.status()} and it is not in the library`).toBeTruthy();
    mediaIds[rung] = found!.id;
  }

  const ensure = async (slug: string, parent?: string) => {
    const path = parent ? `${parent}/${slug}` : slug;
    const got = await request.get(`/api/pages/${path}?preview=1`);
    if (got.status() === 404) {
      const data: Record<string, unknown> = { slug, title: slug, html: "", js: "", scss: "" };
      if (parent) data.parent_slug = parent;
      // header, not private — a child may only hang off a pillar (see this block's note).
      else data.nav_area = "header";
      const created = await request.post("/api/pages", { data });
      expect(
        created.ok(),
        `could not create '${path}' (${created.status()}): ${await created.text()}`,
      ).toBeTruthy();
    }
  };

  const put = async (path: string, data: Record<string, unknown>) => {
    const res = await request.put(`/api/pages/${path}`, {
      data: { html: "", js: "", scss: "", status: "published", content_mode: "blocks", ...data },
    });
    expect(
      res.ok(),
      `could not put '${path}' (${res.status()}): ${await res.text()}`,
    ).toBeTruthy();
  };

  // THE PILLAR IS MADE **AND PUT INTO `header`** BEFORE ANY CHILD EXISTS.
  //
  // Ordering, not decoration. A child may only hang off a pillar (top-level AND header),
  // so the parent has to already be one when the child is created. This used to create
  // the pillar, then the children, then PUT the pillar's nav_area last — which was fine
  // while any top-level page could parent, and became a guaranteed 422 the moment that
  // stopped being true. It also only bit on a WARM instance: `ensure` skips a page that
  // already exists, so a pillar left `private` by an earlier run stayed private while its
  // children were created against it.
  await ensure(ALBUM_PILLAR);
  await put(ALBUM_PILLAR, { title: "Album Fixture", nav_area: "header" });

  for (const s of ["af-thumb", "af-hero", "af-gallery", "af-bare"]) {
    await ensure(s, ALBUM_PILLAR);
  }
  // Rung 1 — the authored thumbnail.
  await put(`${ALBUM_PILLAR}/af-thumb`, {
    title: "Thumb Cover",
    thumbnail_media_id: mediaIds.thumb,
  });
  // Rung 2 — no thumbnail; the hero becomes the cover.
  await put(`${ALBUM_PILLAR}/af-hero`, {
    title: "Hero Cover",
    hero_layout: "image_hero",
    hero_media_id: mediaIds.hero,
  });
  // Rung 3 — no thumbnail, no hero; the first gallery item becomes the cover.
  await put(`${ALBUM_PILLAR}/af-gallery`, {
    title: "Gallery Cover",
    galleries: [
      {
        name: "af",
        title: "Fixture gallery",
        layout: "grid",
        items: [{ media_id: mediaIds.gallery, alt: "fixture image" }],
      },
    ],
  });
  // Rung 4 — nothing to resolve; the typographic cover renders.
  await put(`${ALBUM_PILLAR}/af-bare`, { title: "No Cover" });
});

/**
 * QA-04 — the PUBLIC signup page, provisioned through the API rather than by another test.
 *
 * `AC-M1b.08` (signup-block, the public-submit test) used to visit a page whose signup block
 * existed only because the AUTHORING test above it had published one minutes earlier in the
 * same file. Nothing declared that; a comment claimed the dependency was "explicit", but a
 * comment is not a mechanism. So when the authoring test failed — or its publish had not
 * propagated — the submit test waited twenty seconds for a form that was never put there and
 * reported it as a Signup-block defect, in the email module, on a story that was not at fault.
 *
 * That is a direct PQ-7 violation (no test depends on another's output) and, worse, a LYING
 * failure: anyone taking it at face value debugs the wrong subsystem. It had been carried
 * across several carry-forwards as background noise, which is how a genuine regression in that
 * block would now go unmissed.
 *
 * This page is deliberately a DIFFERENT page from the one the authoring test uses. The
 * authoring test clears the block stack as its first act; a shared page would re-create the
 * coupling in a new form.
 *
 * Written through the block API, not the editor: the submit test is about what a PUBLISHED
 * signup block does in a browser, and driving the editor to get there would put the whole
 * authoring surface on its critical path for no assertion it makes.
 *
 * A site with the email module but no ESP configured still renders the form — it refuses at
 * SUBMIT, honestly, which is the branch a cold scaffold exercises and the test already knows
 * how to expect.
 */
const SIGNUP_PUBLIC = "e2e-signup-public";

setup("provision the QA-04 published signup page", async ({ request }) => {
  // Module-gated, exactly as the spec that consumes it is: the Signup block only exists where
  // the `email` module is installed, and the block API 422s an unknown type. The probe is the
  // public signup route — 405 where the module is installed, 404 where it is not; no auth, no
  // side effects, so a dead session cannot masquerade as "module absent".
  const probe = await request.get("/api/modules/email/signup");
  if (probe.status() === 404) return;

  const existing = await request.get(`/api/pages/${SIGNUP_PUBLIC}?preview=1`);
  if (!existing.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: SIGNUP_PUBLIC,
        title: "Signup Fixture",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(
      created.ok(),
      `could not create the signup fixture page (${created.status()}): ${await created.text()}`,
    ).toBeTruthy();
  }

  // PUBLISHED in the same write. The public route is published-only, so a fixture left as a
  // draft 404s — and a 404 here would present as "the signup block is missing", which is the
  // very confusion this fixture exists to remove.
  const put = await request.put(`/api/pages/${SIGNUP_PUBLIC}`, {
    data: {
      title: "Signup Fixture",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [
        {
          type: "signup",
          // `title` / `description` — renamed from heading/body by ADR-0085. A fixture is a
          // PRODUCER of blocks, so it moves with the schema: `extra="forbid"` gives no window
          // in which both spellings validate, and the old ones 422 the whole page.
          title: "Join the fixture list",
          description: "One email a month.",
          submit_label: "Count me in",
        },
      ],
    },
  });
  expect(
    put.ok(),
    `could not publish the signup fixture page (${put.status()}): ${await put.text()}`,
  ).toBeTruthy();

  // The precondition, verified rather than assumed. A generator that fails and a generator
  // that finds nothing exit the same way — so read the PUBLIC page back and confirm the form
  // is actually there. If this fixture is going to be the reason a test passes, it has to be
  // the thing that proves it did its job.
  const publicRes = await request.get(`/${SIGNUP_PUBLIC}`);
  expect(
    publicRes.ok(),
    `the signup fixture page is not publicly readable (${publicRes.status()})`,
  ).toBeTruthy();
  expect(
    await publicRes.text(),
    "the signup fixture page published without a signup form in its markup",
  ).toContain("tlr-signup-form");
});

/**
 * BACKLOG-0018 — the page the media-library a11y scan reaches, WITH a gallery on it.
 *
 * `a11y-media-library.spec.ts` pointed at `about` and said in a comment that `about` "is the
 * page the seed binds galleries to". That was true of a developer's warm ClientTest and of
 * nothing else: `tools/clienttest/seed.sh` binds two galleries to `about`, and a cold
 * scaffold — the only kind CI builds — binds none. The spec's Galleries test therefore
 * failed its own precondition the first time it ran anywhere but a warm box, which was on
 * `develop` rather than on its PR (`scaffold-e2e (react)` skipped on PR #124 because the
 * `changed paths` job it gates on was cancelled mid-run).
 *
 * It failed CORRECTLY — the precondition it asserts is "the band is open and binds at least
 * one gallery", and scanning a closed, `inert` band would have been a green that proved
 * nothing. The defect is that the precondition was ambient rather than provided. This is the
 * same class QA-04 closed one fixture above: a test must not depend on state it did not put
 * there (PQ-7).
 *
 * ITS OWN PAGE, not a gallery added to `about`. `about` is `E2E_BLOCKS_SLUG` — both
 * `block-controls-tab` and `blocks08-offsite-links` author on it, and a page PUT replaces the
 * whole document, so a gallery seeded onto `about` survives only for as long as the a11y spec
 * keeps sorting alphabetically first. That is ordering luck, which is exactly what
 * BACKLOG-0020 was spent removing from this suite.
 *
 * TWO ITEMS, deliberately: one fully authored, one carrying only what the edge REQUIRES. The
 * item editor is where most of the labelling and contrast risk on that surface lives, and an
 * empty field and a filled one do not render the same controls.
 */
const MEDIA_LIBRARY_FIXTURE = "e2e-media-library";

setup("provision the BACKLOG-0018 media-library page", async ({ request }) => {
  // Any library image will do — this fixture is scanned, not measured, so the ONE property
  // that matters is that the gallery binds a real `media_id` (an item with a dangling id
  // renders a broken tile, which is a different surface than the one under test). The
  // library is non-empty by construction: "seed one library image" runs above, in this file.
  const list = await request.get("/api/media?limit=1");
  expect(list.ok(), `could not read the media library (${list.status()})`).toBeTruthy();
  const body = await list.json();
  const items: Array<{ id: string }> = Array.isArray(body) ? body : (body.items ?? []);
  expect(
    items.length,
    "the media library is empty — the gallery fixture below needs one image, and the " +
      "'seed one library image' setup above is what puts it there",
  ).toBeGreaterThan(0);
  const mediaId = items[0].id;

  const existing = await request.get(`/api/pages/${MEDIA_LIBRARY_FIXTURE}?preview=1`);
  if (!existing.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: MEDIA_LIBRARY_FIXTURE,
        title: "Media Library Fixture",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(
      created.ok(),
      `could not create the media-library fixture page (${created.status()}): ${await created.text()}`,
    ).toBeTruthy();
  }

  const put = await request.put(`/api/pages/${MEDIA_LIBRARY_FIXTURE}`, {
    data: {
      title: "Media Library Fixture",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [],
      galleries: [
        {
          name: "fixture-gallery",
          title: "Fixture gallery",
          layout: "grid",
          lightbox: true,
          items: [
            {
              media_id: mediaId,
              alt: "a fixture image",
              caption: "Authored item — alt, caption and keywords all filled.",
              keywords: ["fixture"],
            },
            // The lean item. `alt` is REQUIRED at the edge (schemas/galleries.py, PRD AC-2)
            // so "bare" means everything OPTIONAL left empty — caption, keywords, href,
            // credit — which is the state most of the item editor's fields render in.
            { media_id: mediaId, alt: "a second fixture image" },
          ],
        },
      ],
    },
  });
  expect(
    put.ok(),
    `could not put the media-library fixture page (${put.status()}): ${await put.text()}`,
  ).toBeTruthy();

  // Read the binding back. A fixture that is the reason a test passes has to prove it did its
  // job — and the failure this replaces was precisely "the gallery was not there", reported
  // one layer too late as an a11y-spec failure.
  const readback = await request.get(`/api/pages/${MEDIA_LIBRARY_FIXTURE}?preview=1`);
  expect(
    readback.ok(),
    `the media-library fixture page is unreadable (${readback.status()})`,
  ).toBeTruthy();
  const page = await readback.json();
  expect(
    page.galleries?.[0]?.items?.length ?? 0,
    "the media-library fixture page saved without its gallery items",
  ).toBe(2);

  // AND BIND IT SITE-WIDE, which is the binding the Galleries pane actually lists
  // (BACKLOG-0119). The page copy above is kept because other specs read it, but since
  // BIND-01 `BindingReference` — the pane the a11y spec scans — renders `bindings.galleries`
  // from the SITE registry and never looks at a page. A page-only binding therefore drew an
  // EMPTY pane, the accordion had no `button[aria-expanded]`, and the spec failed with
  // "element(s) not found" — read for months as stale markup, when the selector was right and
  // the fixture was binding where the product had stopped reading. Same disease as
  // BACKLOG-0124, one layer up.
  const settings = await request.get("/api/site-settings");
  expect(settings.ok(), `site settings unreadable (${settings.status()})`).toBeTruthy();
  const current = await settings.json();
  const galleries = (current.galleries ?? []).filter(
    (g: { name?: string }) => g?.name !== "fixture-gallery",
  );
  const bound = await request.put("/api/site-settings", {
    data: { galleries: [...galleries, page.galleries[0]] },
  });
  expect(
    bound.ok(),
    `could not bind the fixture gallery site-wide (${bound.status()}): ${await bound.text()}`,
  ).toBeTruthy();
});

// ── ALT-03 — a published page carrying primitive mount points ────────────────
// Code mode, because a mount point is authored HTML: `<div data-tlr-primitive>` inside the
// page's `html` buffer, exactly as the team would write one. Provisioned here rather than
// created by the spec so the spec measures the RENDER and not its own setup.
//
// The page carries four cases on purpose — one that must mount and three that must not — so a
// single cold load exercises the whole failure surface. A fixture with only the happy case
// would let every "show the authored content instead" path rot unnoticed.
const PRIMITIVE_PUBLIC = "e2e-primitive-mount";

setup("provision the ALT-03 primitive-mount page", async ({ request }) => {
  const existing = await request.get(`/api/pages/${PRIMITIVE_PUBLIC}?preview=1`);
  if (!existing.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: PRIMITIVE_PUBLIC,
        title: "Primitive Mount Fixture",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(
      created.ok(),
      `could not create the ALT-03 fixture page (${created.status()}): ${await created.text()}`,
    ).toBeTruthy();
  }

  const html = [
    '<p id="alt03-intro">A page that mounts a primitive.</p>',
    '<button data-tlr-opens="sizing" id="alt03-trigger">Sizing guide</button>',
    '<button data-tlr-opens="nothing-here" id="alt03-dead">Dead trigger</button>',
    '<div data-tlr-primitive="side-panel" data-tlr-id="sizing"',
    '     data-tlr-props=\'{"title":"Sizing guide"}\'>',
    '  <p id="alt03-content">Chest, waist and inseam, measured flat.</p>',
    "</div>",
    // Unknown primitive — must render its own content and warn, never blank (AC-3.2).
    '<div data-tlr-primitive="side-drawer" data-tlr-id="bogus"',
    '     data-tlr-props=\'{"title":"Nope"}\'>',
    '  <p id="alt03-unknown">Unknown primitive fallback.</p>',
    "</div>",
    // Malformed JSON — a different failure layer, same visible outcome.
    '<div data-tlr-primitive="side-panel" data-tlr-id="broken" data-tlr-props="{not json}">',
    '  <p id="alt03-badjson">Bad JSON fallback.</p>',
    "</div>",
    // A DECOY MOUNT HOST (Orly, BP-6). An authored `data-tlr-mount-host` used to win the
    // enhancer's lookup, because it sits earlier in document order than the real host — and
    // the React root would then be created inside the DOM React re-syncs. It lives on the
    // happy-path page on purpose: AC-1.1 now asserts the mount works WITH an adversarial
    // decoy present, so a regression in the guard fails the test that matters.
    '<div data-tlr-mount-host=""><p id="alt03-decoy">Decoy host.</p></div>',
  ].join("\n");

  const put = await request.put(`/api/pages/${PRIMITIVE_PUBLIC}`, {
    data: {
      title: "Primitive Mount Fixture",
      html,
      js: "",
      scss: "",
      status: "published",
      content_mode: "code",
    },
  });
  expect(
    put.ok(),
    `could not publish the ALT-03 fixture page (${put.status()}): ${await put.text()}`,
  ).toBeTruthy();

  // Read back: `html` is an editor-tier buffer and a silent tier refusal would leave an empty
  // page that presents as "the mount never rendered" — the confusion this read-back removes.
  const back = await request.get(`/api/pages/${PRIMITIVE_PUBLIC}?preview=1`);
  const page = (await back.json()) as { html?: string };
  expect(page.html ?? "", "the fixture page saved without its authored HTML").toContain(
    "data-tlr-primitive",
  );
});

// A SECOND page, for the duplicate-id rule (AC-2.4). Separate from the main fixture because a
// duplicate must not be present on the page that asserts the happy path — the dedupe would
// then be load-bearing for AC-1.1, and a regression in it would surface as a confusing failure
// three tests away from its cause.
const PRIMITIVE_DUP = "e2e-primitive-dup";

setup("provision the ALT-03 duplicate-id page", async ({ request }) => {
  const existing = await request.get(`/api/pages/${PRIMITIVE_DUP}?preview=1`);
  if (!existing.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: PRIMITIVE_DUP,
        title: "Primitive Duplicate Fixture",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(
      created.ok(),
      `could not create the ALT-03 duplicate fixture (${created.status()}): ${await created.text()}`,
    ).toBeTruthy();
  }

  const html = [
    '<button data-tlr-opens="twice" id="alt03-dup-trigger">Open</button>',
    '<div data-tlr-primitive="side-panel" data-tlr-id="twice"',
    '     data-tlr-props=\'{"title":"First"}\'>',
    '  <p id="alt03-dup-first">The first panel, and the one a trigger opens.</p>',
    "</div>",
    '<div data-tlr-primitive="side-panel" data-tlr-id="twice"',
    '     data-tlr-props=\'{"title":"Second"}\'>',
    '  <p id="alt03-dup-second">The second, which keeps its content visible.</p>',
    "</div>",
  ].join("\n");

  const put = await request.put(`/api/pages/${PRIMITIVE_DUP}`, {
    data: {
      title: "Primitive Duplicate Fixture",
      html,
      js: "",
      scss: "",
      status: "published",
      content_mode: "code",
    },
  });
  expect(
    put.ok(),
    `could not publish the ALT-03 duplicate fixture (${put.status()}): ${await put.text()}`,
  ).toBeTruthy();
});

// ── FEEDS-04 — a published page carrying a feed placed in a PANEL ────────────────
// Blocks mode, because a panel placement is a BLOCK setting, not authored HTML: the whole
// point of the feature is that the mount point is system-generated. A static/custom feed
// rather than a module feed, so the fixture exercises the core render path without needing
// any particular module installed — the placement is feed-kind agnostic by design.
//
// Two records, and only one carries an image: the empty-portrait tile is a REAL state (7 of
// Bloom's 18 providers have no portrait) and a fixture where every row has a picture would
// let the placeholder rot unnoticed.
const FEED_PANEL_PUBLIC = "e2e-feed-panel";

setup("provision the FEEDS-04 panel-placement page", async ({ request }) => {
  const existing = await request.get(`/api/pages/${FEED_PANEL_PUBLIC}?preview=1`);
  if (!existing.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: FEED_PANEL_PUBLIC,
        title: "Feed Panel Fixture",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(
      created.ok(),
      `could not create the FEEDS-04 fixture page (${created.status()}): ${await created.text()}`,
    ).toBeTruthy();
  }

  const put = await request.put(`/api/pages/${FEED_PANEL_PUBLIC}`, {
    data: {
      title: "Feed Panel Fixture",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [
        {
          type: "media",
          feed_name: "e2e-consult",
          placement: "panel",
          panel: {
            title: "Book a call",
            trigger_label: "Book a call",
            intro: "15 minutes, by video.",
          },
        },
      ],
    },
  });
  expect(
    put.ok(),
    `could not publish the FEEDS-04 fixture page (${put.status()}): ${await put.text()}`,
  ).toBeTruthy();

  // THE BINDING IS SITE DATA (BIND-01, 2026-08-17): the renderer resolves a block's
  // `feed_name` against `/api/site-settings` `feeds`, never against the page. This fixture
  // bound the feed on the PAGE for a month after that change — the page PUT still accepts
  // `feeds`, so nothing complained — and every feed-panel spec failed with "element(s) not
  // found" on the trigger, because a block naming a feed the site does not know renders
  // nothing. Same disease as the fixture-gallery step above (BACKLOG-0119 / 0124), and
  // BACKLOG-0154 is where it was finally attributed.
  const settings = await request.get("/api/site-settings");
  expect(settings.ok(), `site settings unreadable (${settings.status()})`).toBeTruthy();
  const current = await settings.json();
  const feeds = (current.feeds ?? []).filter((f: { name?: string }) => f?.name !== "e2e-consult");
  const bound = await request.put("/api/site-settings", {
    data: {
      feeds: [
        ...feeds,
        {
          name: "e2e-consult",
          kind: "static",
          feed_type: "custom",
          count: 10,
          records: [
            {
              title: "Abigail Hagan MT-BC",
              link: "https://booking.example.com/book#/staff_member/36/treatment/20",
              cta_label: "Book Abigail Hagan MT-BC",
              image_url: "https://cdn.example.com/a.jpg",
              services: "Initial Consultation",
            },
            {
              // No image_url — the empty-tile state. And a markup-shaped name, so the
              // escaping assertion has something real to bite on.
              title: "Ethan <script>alert(1)</script> Owens",
              link: "https://booking.example.com/book#/staff_member/2/treatment/173",
              cta_label: "Book Ethan Owens",
              services: "Initial Consultation",
            },
          ],
        },
      ],
    },
  });
  expect(
    bound.ok(),
    `could not bind the FEEDS-04 feed site-wide (${bound.status()}): ${await bound.text()}`,
  ).toBeTruthy();
});

/**
 * GALLERY-04 — a LOGOS-layout strip with more logos than the eager count, so
 * `logo-marquee-loading.spec.ts` has something real to measure (John, 2026-09-11).
 *
 * WHY IT NEEDS ITS OWN IMAGES. The strip's defect was `loading="lazy"` on a marquee that
 * moves by `translate` — which never changes layout position, so the browser never fetches
 * anything that starts off-screen. The fix renders the first six eagerly and promotes the
 * rest after load. Proving that needs MORE THAN SIX DISTINCT logos: reusing one media row
 * eight times would give eight <img> resolving to one URL, and the "22 logos must not be 44
 * requests" half of the fix — the clone coming out of cache — would pass without being
 * exercised at all.
 *
 * IDEMPOTENT BY STEM, NOT BY EQUALITY, and that is deliberate. The backend stores an upload
 * as `<name>-<uuid>.<ext>`, so `filename === "e2e-logo-0.png"` never matches an existing row;
 * `editor-cover-picker.spec.ts` flags exactly this trap ("a fresh copy is uploaded on every
 * run, and the library grows... a few warm re-runs are enough to start 429ing") and names
 * this file as the other place it lives. Matching the stem is the fix, applied here rather
 * than repeated.
 */
const LOGO_STRIP_FIXTURE = "e2e-logo-strip";
// Eight: two more than LOGO_EAGER_COUNT (6, gallery-render.ts), so the strip has both kinds
// of image in its visible copy and the split is observable rather than assumed.
const LOGO_COUNT = 8;

setup("provision the GALLERY-04 logo strip", async ({ request }) => {
  const list = await request.get("/api/media?limit=200");
  await expectOk(list, "could not read the media library for the logo strip");
  const body = await list.json();
  const existing: Array<{ id: string; filename: string }> = Array.isArray(body)
    ? body
    : (body.items ?? []);

  const ids: string[] = [];
  for (let i = 0; i < LOGO_COUNT; i++) {
    const stem = `e2e-logo-${i}`;
    const hit = existing.find((m) => m.filename.startsWith(stem));
    if (hit) {
      ids.push(hit.id);
      continue;
    }
    // Wide and short, like a real logo mark, and tall enough to clear the 50px row so the
    // rendition ladder serves a resized rung rather than the original.
    const res = await request.post("/api/media", {
      multipart: {
        file: {
          name: `${stem}.png`,
          mimeType: "image/png",
          buffer: solidPng(320, 80, [40 + i * 24, 90, 150 - i * 12]),
        },
        name: `${stem}.png`,
      },
    });
    expect(
      res.status(),
      `could not upload '${stem}.png' for the logo strip: ${await res.text()}`,
    ).toBe(201);
    ids.push((await res.json()).id);
  }
  expect(ids, "the logo strip needs one media id per logo").toHaveLength(LOGO_COUNT);

  const got = await request.get(`/api/pages/${LOGO_STRIP_FIXTURE}?preview=1`);
  if (got.status() === 404) {
    const created = await request.post("/api/pages", {
      data: {
        slug: LOGO_STRIP_FIXTURE,
        title: "Logo Strip Fixture",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    await expectOk(created, "could not create the logo-strip fixture page");
  }

  const put = await request.put(`/api/pages/${LOGO_STRIP_FIXTURE}`, {
    data: {
      title: "Logo Strip Fixture",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      // A BINDING IS NOT A PLACEMENT. The gallery below is registered on the page, and a
      // registered gallery renders nowhere until something places it — measured the hard
      // way: the fixture page returned 200 with no `.tlr-logo-marquee` in it at all. An
      // `image` block naming the binding is what puts it on the page (render-page.server.ts
      // `case "image"` → `renderGallery`).
      blocks: [{ type: "image", gallery_name: "logo-strip" }],
      galleries: [
        {
          name: "logo-strip",
          title: "Logo strip",
          layout: "logos",
          lightbox: false,
          items: ids.map((id, i) => ({ media_id: id, alt: `Fixture logo ${i}` })),
        },
      ],
    },
  });
  await expectOk(put, "could not put the logo-strip fixture page");

  // Read it back. A fixture that is the reason a test passes has to prove it did its job.
  const readback = await request.get(`/api/pages/${LOGO_STRIP_FIXTURE}?preview=1`);
  await expectOk(readback, "the logo-strip fixture page is unreadable");
  const page = await readback.json();
  expect(
    page.galleries?.[0]?.items?.length ?? 0,
    "the logo-strip fixture saved without its gallery items",
  ).toBe(LOGO_COUNT);
  expect(page.galleries?.[0]?.layout, "the fixture gallery must be a LOGOS strip").toBe(
    "logos",
  );

  // AND BIND IT SITE-WIDE, because the `image` block above resolves `gallery_name` against
  // the SITE registry and never looks at the page's own list (render-page.server.ts
  // `case "image"` → `galleries.find(...)`, where `galleries` is `siteBindings`). Measured,
  // again the hard way: with only the page binding, /e2e-logo-strip returned 200 with an
  // EMPTY body — no `.tlr-logo-marquee` anywhere — and the block was silently skipped. The
  // media-library fixture above carries the same note for the same reason.
  const settings = await request.get("/api/site-settings");
  await expectOk(settings, "site settings unreadable");
  const current = await settings.json();
  const others = (current.galleries ?? []).filter(
    (g: { name?: string }) => g?.name !== "logo-strip",
  );
  const bound = await request.put("/api/site-settings", {
    data: { galleries: [...others, page.galleries[0]] },
  });
  await expectOk(bound, "could not bind the logo strip site-wide");

  // Prove the PLACEMENT, not just the binding — the whole point of the two notes above.
  const rendered = await request.get(`/${LOGO_STRIP_FIXTURE}`);
  await expectOk(rendered, "the logo-strip fixture page does not render");
  const renderedHtml = await rendered.text();
  expect(
    renderedHtml,
    "the logo strip is bound but not PLACED — the image block did not resolve it",
  ).toContain("tlr-logo-marquee");
});
