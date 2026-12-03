import { useState } from "react";
import { useLoaderData, useOutletContext, type ShouldRevalidateFunctionArgs } from "react-router";

import { Stack, Button, Pointer } from "../components/primitives";
import { seedGalleryRow, type EditorOutletContext, type GalleryRow } from "./workbench.$slug";
import { BlockStack, type EditableBlock } from "../components/section/BlockStack";
import { DEFAULT_COLUMN } from "../components/section/SectionEditor";
import { CodeColumns } from "../components/code/CodeColumns";
import { pageViewUrl } from "../lib/page-view-url";
import { ListenRowContext } from "../components/section/CtaBlockEditor";
import { hasLeadListenRow } from "../lib/module-editor-tab";
import { moduleRegistry } from "../modules/index";
import { FeaturedPagesContext } from "../components/section/featured-pages-context";
import { fetchFeaturedPages } from "../lib/render-page-data.server";
import { skipEditorRevalidation } from "../lib/editor-revalidate";
import type { Route } from "./+types/workbench.$slug.code";

// Content tab (route: /workbench/:slug/content — the file keeps its legacy .code.tsx name
// because .content.tsx is the Page-tab index) — the page body. Its editing surface is chosen
// by the Style toggle (Panels|Custom), which now lives in the Page tab's Pattern column (it
// sets `content_mode` on the master form). This tab READS that mode to render either the
// three hand-authored buffers ("Code") or the constrained inline block editor ("Blocks",
// the typed stack — ADR-0022/0023). Falls back to Blocks (the primary surface) when no
// mode is committed. The backend enforces Code↔Blocks exclusivity at the edge (AC-7).
type EditMode = "code" | "blocks";

// BACKLOG-0447 AC-5 — the pages a film may name as "Featured in": the PUBLIC page list, read with
// no cookie, so it is exactly what a visitor can open (published, under a published parent),
// whatever the editor's own role sees. The same read the public render resolves against, so the
// picker offers nothing the page would not link. A failed read offers none (and flags any stored).
export async function loader({ context }: Route.LoaderArgs) {
  return { featuredPages: await fetchFeaturedPages(context.apiUrl) };
}

// Our own autosave PUT must not re-read it (the parent route's rule and reason, BACKLOG-0253).
export function shouldRevalidate({ formMethod, currentParams, nextParams, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return skipEditorRevalidation(formMethod, currentParams.slug, nextParams.slug) ? false : defaultShouldRevalidate;
}

export default function EditorContentTab() {
  const { form, page, allImages, allTags, siteFeeds, siteGalleries, savedBlocks } =
    useOutletContext<EditorOutletContext>();
  const { featuredPages } = useLoaderData<typeof loader>();
  const modeField = form.field("content_mode");
  const mode = (modeField.value ?? "blocks") as EditMode;

  // The shared preview width is OWNED here now (John, 2026-06-26) so the px·band readout
  // can sit in the mode row (right-aligned) instead of riding the handle; the BlockStack
  // measures the room + auto-fits and reports back through onColumnWidth.
  const [columnWidth, setColumnWidth] = useState(DEFAULT_COLUMN);

  // The public View link — opens the rendered page in a new tab. The rule (home / child
  // under its pillar / top-level, and why ?preview=1 is not optional) lives in
  // `lib/page-view-url`, because the Page tab carries this link too and one routing rule
  // should exist once (PQ-4).
  const viewUrl = pageViewUrl(page);

  // Save feedback is now the floating save Toast (raised by the parent route on every
  // settled save — John, 2026-07-20); the inline SaveStatus caption is retired here. The
  // publish gate (incomplete → can't publish) still lives on the Page tab's status toggle.

  const blocks = (form.values.blocks ?? []) as EditableBlock[];
  // BACKLOG-0310 — the LISTEN ROW, marked the way the page renders it. The same predicate the
  // public render asks (an installed module's `leadListenRow`: a blog post) decides whether
  // this item has one; the LEAD Section — the first `section` block, the same index the
  // renderer calls the lead — is the row. Its 1-based stack position is handed down by
  // context, so the Section editor at that position wears `tlr-listen-row` and its CTAs draw
  // the platform pills (CtaBlockEditor). The item itself is marked `data-listen-item`.
  const listenItem = hasLeadListenRow(moduleRegistry, page);
  const leadIndex = blocks.findIndex((b) => b.type === "section");
  const listenLead = listenItem && leadIndex >= 0 ? leadIndex + 1 : null;
  // Summarise a GalleryRow for the Image block (the +Panel picker rows + the placed block's
  // preview): cover, title, count, layout badge, and the placed-image ids for the read-only
  // "additional images" preview (John, 2026-07-10). Shared by both sources below.
  function summariseGallery(g: GalleryRow) {
    const itemMediaIds = (g.items ?? [])
      .map((it) => (it.media_id ?? "").trim())
      .filter((id) => id.length > 0);
    return {
      name: (g.name ?? "").trim(),
      title: (g.title ?? "").trim(),
      count: (g.items ?? []).length,
      coverMediaId: itemMediaIds[0] ?? null,
      layout: g.layout,
      itemMediaIds,
    };
  }
  // The galleries a block can bind to — the Image block's gallery-reference picker (+Panel
  // and Replace). Two sources, merged (John, 2026-08-21), mirroring the feeds merge just
  // below (same bug, same fix): this page's own `galleries` (legacy, pre-BIND-01 — the
  // column the Images tab wrote to before BIND-01 moved gallery authoring to the SITE-level
  // registry, `workbench.content.galleries.tsx`) AND the SITE-level registry (`siteGalleries`,
  // loader-sourced from `workbench.$slug.tsx`) — every Image block's `gallery_name` has
  // resolved against the site registry only since BIND-01 (render-page.server.ts's
  // `galleryResolverFor` takes the registry, not `page`), so a page with no galleries of its
  // own — the normal case now, one gallery meant to be shared across pages — showed the
  // picker's honest-empty "No galleries yet" with a real, resolvable site gallery sitting one
  // tab over. Site wins a name collision: it is the one that actually renders, the page-level
  // entry at that point is a dead duplicate.
  // ADR-0095 / BACKLOG-0136 — THE SITE REGISTRY, AND ONLY THE SITE REGISTRY.
  //
  // This used to be `site ∪ page`, and the merge was right when it was written: BIND-01 had
  // just moved gallery authoring to the site registry, and a page with none of its own was
  // being shown an honest-empty "No galleries yet" while a real, resolvable site gallery sat
  // one tab over. The merge fixed that.
  //
  // What it also did was offer page-level entries the renderer has not read since BIND-01
  // (`render-page.server.ts` resolves `siteBindings.galleries`), so an author could pick one
  // from a list this editor presented and watch the block render nothing. John's rule removes
  // the reason the merge existed: a binding is authored once at site level and is available on
  // every page always, and the page's own Images tab now edits that registry directly — so
  // there is nothing left for a page-level copy to be useful for.
  //
  // `pages.galleries` rows are NOT deleted (PP-8). They stop being offered; a block still
  // bound to one reads as unresolved via BACKLOG-0057's notice, which points at the tab that
  // can fix it.
  const galleryPreviews = (siteGalleries ?? [])
    .map((g) => seedGalleryRow(g))
    .filter((g) => (g.name ?? "").trim().length > 0)
    .map(summariseGallery);
  // BACKLOG-0057's unresolved-binding notice asks what the RENDERER can resolve. Since 0136
  // that is the same list the picker offers — which is the point of 0136, not a coincidence —
  // so this is derived from it rather than computed a second way. Two derivations of one
  // question is how they drift apart, and that drift IS the bug 0136 closed.
  const resolvableGalleryNames = galleryPreviews.map((g) => g.name);
  // ADR-0095 / BACKLOG-0136 — the site registry, and only it. Same change, same reasoning, as
  // galleries above: `routers/integrations.py`'s `_binding_or_404(site, name)` has resolved
  // against `SiteSettings.feeds` alone since BIND-01 (`/api/feeds/data`'s `page_slug` is
  // "accepted for URL/caller compatibility but no longer used for resolution"), so a
  // page-level feed was choosable here and 404'd there. The page's Feeds tab now edits this
  // registry, so the merge has nothing left to be useful for.
  const siteFeedOptions = (siteFeeds ?? [])
    .map((f) => ({
      name: (f.name ?? "").trim(),
      title: (f.title ?? "").trim(),
      count: typeof f.count === "number" ? f.count : null,
    }))
    .filter((f) => f.name.length > 0);
  const feeds = siteFeedOptions;
  const feedNames = feeds.map((f) => f.name);
  // Derived from the one list, not computed a second way (see galleries above).
  const resolvableFeedNames = feedNames;

  // The media library (`allImages`) and the upload seam (`imageUpload`) are now the
  // editor layout's single source of truth (lifted there so hero/blocks/galleries/the
  // shared ImagePicker all read one freshened list); this tab just consumes them.

  function setBlocks(next: EditableBlock[]) {
    // The stack operates on the common StackBlock discriminator; the form holds the
    // full typed PageBlock union. The stack only ever moves/adds/removes/replaces
    // whole blocks (never invents a node outside the union), so this widen-back is
    // sound — the Section editor produces a valid SectionBlock, the others pass
    // through untouched.
    form.field("blocks").onChange(next as typeof form.values.blocks);
  }

  // The page header shared by both modes: the centred page title, with the transient save
  // status + the View link centred on ONE row directly beneath it (John's Content-tab snap,
  // 2026-07-04). With the mode toggle moved to the Page tab, the title rises to the top —
  // top-of-screen is content (PQ-9). The status is transient (PQ-14, absent at rest) and
  // sits out of flow so it never shifts the centred title (PQ-12). View is link-blue.
  const pageHeader = (
    <div className="tlr-workbench-page-header" style={{ paddingBottom: "5px" }}>
      <div
        className="tlr-workbench-page-heading-block"
        // The title wraps at the CONTENT column's width, the same measure the blocks below sit
        // in (and it follows the column handle when the author drags it). John, 2026-10-01:
        // "the page title should wrap to content width".
        style={{ ["--tlr-title-measure" as string]: `${columnWidth}px` }}
      >
        <h1 className="tlr-page-title-display">{page.title}</h1>
        {/* BACKLOG-0090: the page subtitle, shown only when set — never an empty node. */}
        {page.subtitle ? <p className="tlr-page-subtitle-display">{page.subtitle}</p> : null}
        {/* View, centred UNDERNEATH the title (and its subtitle), in flow (John, 2026-10-01:
            "the 'view' link should ALWAYS be visible - maybe center underneath page title").
            It used to hang absolutely off the title's right edge, so a long title pushed it off
            the panel. Link-blue, opens the rendered page (home → "/"), on every page. */}
        <Button
          variant="text"
          className="tlr-view-link tlr-page-title-view"
          href={viewUrl}
          target="_blank"
          rel="noreferrer"
        >
          View<Pointer angle={-45} className="tlr-view-pointer" />
        </Button>
      </div>
    </div>
  );

  if (mode === "code") {
    // Code mode — the three buffers in the viewport-height three-column Monaco editor.
    // Absolute-fills the tab panel (.tlr-code-fill) so the columns claim the remaining
    // height and Monaco scrolls internally rather than growing the page.
    return (
      <div className="tlr-code-fill">
        {pageHeader}
        <CodeColumns
          buffers={{
            html: form.field("html"),
            scss: form.field("scss"),
            js: form.field("js"),
          }}
        />
      </div>
    );
  }

  // Blocks mode — the constrained inline editor, in place in the block stack (AC-9,
  // never a modal). The stack is the shared outer arrange gesture; the page scrolls
  // naturally here (not viewport-bounded like Code mode).
  return (
    <Stack gap="medium" style={{ height: "100%", overflow: "hidden" }}>
      {pageHeader}
      <div
        className="tlr-blocks-fill"
        data-listen-item={listenItem ? "" : undefined}
        style={{ height: "calc(100% - 80px)", overflow: "auto", paddingBottom: "10px" }}
      >
        <ListenRowContext.Provider value={listenLead}>
        <FeaturedPagesContext.Provider value={featuredPages}>
        <BlockStack
          blocks={blocks}
          onChange={setBlocks}
          allImages={allImages}
          galleries={galleryPreviews}
          resolvableGalleryNames={resolvableGalleryNames}
          resolvableFeedNames={resolvableFeedNames}
          feedNames={feedNames}
          feeds={feeds}
          allTags={allTags}
          tagSlugs={(form.values.tag_slugs ?? []) as string[]}
          onRemoveTag={(slug) =>
            form
              .field("tag_slugs")
              .onChange(((form.values.tag_slugs ?? []) as string[]).filter((s) => s !== slug))
          }
          columnWidth={columnWidth}
          onColumnWidth={setColumnWidth}
          savedBlocks={savedBlocks}
        />
        </FeaturedPagesContext.Provider>
        </ListenRowContext.Provider>
        {blocks.length === 0 ? (
          <p className="tlr-admin-hint">No blocks yet. Use “+ Add section” to start writing.</p>
        ) : null}
      </div>
    </Stack>
  );
}
