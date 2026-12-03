import { useEffect, useRef, useState } from "react";
import { data, Form, redirect, useNavigate, useSubmit } from "react-router";

import type { Route } from "./+types/workbench.content.pages";
import {
  backendErrorMessage,
  backendHeaders,
  type PageCreate,
  type PageListItem,
  type PageOrderUpdate,
} from "../lib/api.server";
import { ListThumb } from "../components/ListThumb";
import {
  buildPageTree,
  createParentOptions,
  decodePlacement,
  flattenForTable,
  isCollapsedChild,
  moveInOrder,
  pagePath,
  pagesSectionOf,
  parentOptions,
  placementOptions,
  visibleAdminPages,
  type PageTableRow,
} from "../lib/page-tree";
import { slugError, titleToSlug } from "../lib/reserved-slugs";
import { useForm } from "../components/forms/useForm";
import {
  Badge,
  Button,
  ConfirmModal,
  Pointer,
  Select,
  SidePanel,
  Stack,
  Table,
  type TableColumn,
  TextInput,
  DeleteButton,
} from "../components/primitives";
import { backendFailureMessage, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// /workbench/content (index) — Content → Pages (ADR-0105). The agency page list + create
// surface; each row leads with the page's cover (the card chain: thumbnail → hero → first image
// in the page — `?covers=true`), so home and the pillars show their hero. Gated upstream by the root loader (C-7); a 401 here means the
// cookie expired between the gate and now, so we bounce to /login. All writes are
// server-side actions that forward the session cookie to the backend (api.server.ts).
//
// UPM-04 extends this surface: the list renders the hierarchy as a tree
// (home first, then top-level pages with their children indented; a page with
// children is marked a pillar), create gains a parent picker, and each sibling
// group is reorderable via keyboard-accessible move-up/down controls. Reorder
// is honest: the move submits to PUT /api/pages/order and the new order shows
// only after the backend confirms (the loader re-runs on redirect) — no
// optimistic lie (AC-UPM04.03, PQ-5). Deleting a pillar surfaces the backend
// 409 HAS_CHILDREN as an actionable message (AC-UPM04.08).

export async function loader({ request, context }: Route.LoaderArgs) {
  let res: Response;
  try {
    res = await fetch(`${context.apiUrl}/api/pages?covers=true`, {
      headers: backendHeaders(request),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      pages: [] as PageListItem[],
      error: backendFailureMessage(err, PAGE_FETCH_TIMEOUT_MS),
    };
  }
  if (res.status === 401) throw redirect("/login?next=/workbench/content");
  if (!res.ok) {
    return {
      pages: [] as PageListItem[],
      error: `Failed to load pages (HTTP ${res.status}).`,
    };
  }
  const pages = (await res.json()) as PageListItem[];
  return { pages, error: null as string | null };
}

// Where opening a page lands. ONE rule, ONE place.
//
// REVERSED, John 2026-08-17: D-12 (2026-07-16) sent a normal page to Content first, on the
// reasoning that editing content is the author's first intent. That is rescinded for normal
// pages — Page (settings: title/parent/tags) now leads, both as the bar's first tab
// (workbench.$slug.tsx) and as where a click lands, so the two never disagree the way D-12
// itself was filed to fix (John, 2026-07-27: Edit/create landed on the bare index route while
// row-activate landed on Content, "two different places depending on where you clicked"). The
// bare index route already WAS the Page tab, so this is a one-line reversal, not a new route.
//
// MODULE pages are untouched by this reversal. For a MODULE page the landing is still the
// module's own console — e.g. Posts for blog (John, 2026-07-28). A module pillar's "content"
// is its ITEMS; opening Blog and landing on the pillar's settings form made you take a second
// step to reach the thing you clicked "Blog" to see. Core stays generic here: it routes to
// `/module` and the module decides what that console is and what it is called (`adminLabel`).
//
// Every entrance to the editor from this table routes through here: the row activate, the
// Edit button, and the create-and-navigate redirect. One rule, one function, three call sites.
function editorHref(slug: string, pageMode?: string | null): string {
  return pageMode === "module" ? `/workbench/${slug}/module` : `/workbench/${slug}`;
}

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  if (intent === "delete") {
    // The row carries the page's path: a child posts parent + child slugs so we
    // hit the hierarchical DELETE; a top-level page posts only its own slug.
    const slug = String(form.get("slug") ?? "");
    const parent = String(form.get("parent_slug") ?? "");
    const url = parent
      ? `${context.apiUrl}/api/pages/${parent}/${slug}`
      : `${context.apiUrl}/api/pages/${slug}`;
    const res = await fetch(url, {
      method: "DELETE",
      headers: backendHeaders(request),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/content");
    if (!res.ok) {
      // 409 HAS_CHILDREN (deleting a pillar) and any other failure surface the
      // backend's own message — no generic swallow (C-3, AC-UPM04.08).
      const fallback =
        res.status === 409
          ? "Cannot delete a pillar that still has child pages. Move or delete its child pages first."
          : `Delete failed (HTTP ${res.status}).`;
      return data({ error: await backendErrorMessage(res, fallback) }, { status: res.status });
    }
    return redirect("/workbench/content");
  }

  if (intent === "reorder") {
    // A move-up/down button posts the current group order, the index to move,
    // and the direction. We compute the new order here and PUT it; the loader
    // re-runs on redirect so the UI reflects the backend's confirmed order only
    // (honest save state — if the PUT fails, the order does not change).
    const parentRaw = String(form.get("parent_slug") ?? "");
    const parent_slug = parentRaw === "" ? null : parentRaw;
    const current = String(form.get("order") ?? "").split(",").filter(Boolean);
    const index = Number(form.get("index"));
    const direction = String(form.get("direction") ?? "");
    if (direction !== "up" && direction !== "down" || Number.isNaN(index)) {
      return data({ error: "Bad reorder request." }, { status: 400 });
    }
    const next = moveInOrder(current, index, direction);
    const body: PageOrderUpdate = { parent_slug, order: next };
    const res = await fetch(`${context.apiUrl}/api/pages/order`, {
      method: "PUT",
      headers: backendHeaders(request, true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/content");
    if (!res.ok) {
      return data({ error: await backendErrorMessage(res, `Reorder failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    return redirect("/workbench/content");
  }

  if (intent === "create") {
    const slug = String(form.get("slug") ?? "").trim();
    const title = String(form.get("title") ?? "").trim();
    // FOOTERNAV: the placement select is the SINGLE control for where the page
    // lives. Its value is a placement token (see decodePlacement) that we split
    // into the two contract fields — parent_slug (null = top-level) + nav_area.
    const placementRaw = String(form.get("placement") ?? "").trim();
    // Client-mirror validation (the backend validates again — neither trusts
    // the other alone). slugError covers shape + the reserved-slug list; the
    // one-level rule (parent must be top-level) is the backend's to enforce; and
    // placement is mandatory on create (no blank default — John's model).
    const clientError =
      slugError(slug) ??
      (title ? null : "Title is required.") ??
      (placementRaw ? null : "Choose where this page lives.");
    if (clientError) return data({ error: clientError }, { status: 400 });

    // header → send nav_area:'header'; footer/private carry the menu placement.
    // parent_slug is only set for a child (a chosen pillar) — a top-level page
    // omits it, exactly as before.
    const { parent_slug, nav_area } = decodePlacement(placementRaw);
    // `under_module_pillar: false` is the generic +Page flow saying "I am NOT a
    // module console" (ADR-0047 §1) — a plain content page must never be created
    // under a module pillar, and the backend refuses it 422 MODULE_PILLAR_PARENT.
    // Only a module's +Product/+Post create-and-navigate sets it true.
    // It is explicit rather than omitted because openapi-typescript marks a
    // DEFAULTED property as required in the generated request type (the default
    // guarantees the value is present on read, but a request literal must still
    // supply it) — omitting it fails `npm run typecheck`.
    const body: PageCreate = { slug, title, html: "", js: "", scss: "", nav_area, under_module_pillar: false };
    if (parent_slug) body.parent_slug = parent_slug;
    const res = await fetch(`${context.apiUrl}/api/pages`, {
      method: "POST",
      headers: backendHeaders(request, true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/content");
    if (!res.ok) {
      // Surfaces the backend 422 verbatim — duplicate-within-parent, unknown or
      // non-top-level parent, reserved slug (C-3).
      return data({ error: await backendErrorMessage(res, `Create failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    // Straight into the new page's editor. A child lives under /workbench/{slug}
    // regardless of parent — the editor resolves its placement on load. Never a module
    // page: this is the generic +Page flow (`under_module_pillar: false`, above).
    return redirect(editorHref(slug));
  }

  return data({ error: "Unknown action." }, { status: 400 });
}

// One reorderable row. `groupOrder` is the full slug list of this sibling group
// in current display order; `index` is this row's position. The move buttons
// post the whole group order + this index + a direction; the action swaps and
// PUTs. Buttons are real submit buttons inside a form — keyboard-operable by
// construction (AC-UPM04.04), no drag dependency.
function ReorderControls({
  parentSlug,
  groupOrder,
  index,
  overridden = false,
}: {
  parentSlug: string | null;
  groupOrder: string[];
  index: number;
  /** A column sort/filter is active, so manual sequencing is overridden. The controls
   *  STAY (no reflow) but go non-interactive + dimmed to denote the overridden state
   *  (John, 2026-07-01) — rather than disappearing and forcing a table redraw. */
  overridden?: boolean;
}) {
  const orderCsv = groupOrder.join(",");
  const isFirst = index === 0;
  const isLast = index === groupOrder.length - 1;
  return (
    <div
      className={
        overridden ? "tlr-admin-reorder tlr-admin-reorder--overridden" : "tlr-admin-reorder"
      }
      role="group"
      aria-label="Reorder"
      title={overridden ? "Clear the column sort to reorder" : undefined}
    >
      <Form method="post">
        <input type="hidden" name="intent" value="reorder" />
        <input type="hidden" name="parent_slug" value={parentSlug ?? ""} />
        <input type="hidden" name="order" value={orderCsv} />
        <input type="hidden" name="index" value={index} />
        <input type="hidden" name="direction" value="up" />
        <Button
          variant="icon"
          type="submit"
          disabled={overridden || isFirst}
          label="Move up"
          icon={<Pointer direction="up" />}
        />
      </Form>
      <Form method="post">
        <input type="hidden" name="intent" value="reorder" />
        <input type="hidden" name="parent_slug" value={parentSlug ?? ""} />
        <input type="hidden" name="order" value={orderCsv} />
        <input type="hidden" name="index" value={index} />
        <input type="hidden" name="direction" value="down" />
        <Button
          variant="icon"
          type="submit"
          disabled={overridden || isLast}
          label="Move down"
          icon={<Pointer direction="down" />}
        />
      </Form>
    </div>
  );
}

// Which pillars are open, for this tab only (BACKLOG-0032). sessionStorage rather than
// localStorage: an expansion is a working state within one sitting, not a preference worth
// remembering next week, and it must not leak between two instances open in one browser —
// so the key carries nothing site-specific and the store dies with the tab.
const EXPANDED_KEY = "tlr.pages.expanded";

export default function EditorPages({ loaderData, actionData }: Route.ComponentProps) {
  const { pages, error } = loaderData;
  // Clicking a page's title (the first column) opens its editor — the same target as the
  // row's "Edit" control (ADR-0031 first-column-activation policy).
  const navigate = useNavigate();
  const submit = useSubmit();
  // The row pending a delete confirmation (D-04) — drives the one ConfirmModal below,
  // replacing the browser's native confirm(). null = no prompt open.
  const [pendingDelete, setPendingDelete] = useState<{
    title: string;
    slug: string;
    parentSlug: string | null;
  } | null>(null);
  // Grouped-order rows: home, then each pillar followed by its indented children.
  // The Table renders them in this order by DEFAULT (the grouped tree); a column
  // sort flattens them. One global search filters across columns.
  //
  // ADR-0047 §1: a module child (a page under a `page_mode='module'` pillar) is
  // managed in its module's console, NOT here — so it is dropped from the tree AND
  // the count (`countUnit="page"` counts the rows the Table receives). It stays a
  // real page everywhere else (public, routed, in public search); only this admin
  // list excludes it. The module pillar itself stays. Generic predicate, no module
  // name (visibleAdminPages keys on page_mode alone).
  const rows = flattenForTable(buildPageTree(visibleAdminPages(pages)));

  // BACKLOG-0032 — children open COLLAPSED under their pillar. Before this, `flattenForTable`
  // emitted every pillar followed by every one of its children, always: there was no collapse
  // state anywhere and no other mode. On the first real client-shaped site that meant 26 rows
  // on first paint, 17 of them children, against a site map the client had agreed as five
  // pillars — the editor's front door contradicting their own mental model.
  //
  // The set holds the pillars that are OPEN, so collapsed is the default rather than a state
  // that must be written. Seeded from the page you are on (see `initialExpanded`), then owned
  // entirely by the operator for the rest of the visit — a pillar they closed deliberately
  // does not spring back open on the next navigation.
  //
  // Session-scoped by construction: this is component state, so it survives every in-app
  // navigation and dies with the tab. Nothing reaches the database for a display preference.
  //
  // THE DESIGN CALL THE ENTRY RESERVED — "does a pillar auto-expand when it contains the page
  // you just came from?" — is answered by NOT needing one. This route is the all-pages list;
  // no page is current on it, so there is nothing to expand around. What the question was
  // really protecting is the not-forgetful property, and session persistence delivers that
  // directly: expand /team, open a child, come back, and /team is still open.
  //
  // sessionStorage is READ IN AN EFFECT, never in the initializer. `typeof window` is true on
  // the hydration render too, so seeding from storage there makes the client's first render
  // disagree with the server's and hydration tears the whole tree (React #418). Both sides
  // render collapsed; the stored set is applied immediately after mount.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const restored = useRef(false);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(EXPANDED_KEY);
      if (raw) setExpanded(new Set(JSON.parse(raw) as string[]));
    } catch {
      // A corrupt, full or unavailable store means everything opens collapsed, which is
      // the default anyway. A display preference is never worth failing the page for.
    }
    restored.current = true;
  }, []);
  useEffect(() => {
    // Guarded on `restored` so the mount pass cannot write the empty initial set over a
    // real stored one before the read effect above has applied it.
    if (!restored.current) return;
    try {
      sessionStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded]));
    } catch {
      /* see above */
    }
  }, [expanded]);
  const toggleExpanded = (slug: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(slug)) next.add(slug);
      return next;
    });
  // The cap basis is ALL top-level pages (a module pillar counts toward the 5-pillar
  // limit); the child-of *choices* exclude module pillars (ADR-0047 §1) — a product/
  // post can't be created via the generic flow, so its pillar isn't a parent option.
  const atPillarLimit = parentOptions(pages).length >= 5;
  const parents = createParentOptions(pages);
  // The "Add" surface is a SidePanel opened from the Table toolbar; "Edit" stays
  // its own full route (/workbench/:slug). The panel is modal, so while it's open the
  // only write available is create — which lets `addOpen` cleanly route where a
  // create error renders (in the panel) vs. a delete/reorder error (top of page).
  // On success the create action redirects to /workbench/:slug, so the panel unmounts.
  const [addOpen, setAddOpen] = useState(false);

  // New-page form validation (the validation-model start, per FORMS-02): the engine
  // owns values + per-field errors + validity, so the submit button is gated on
  // dirty && valid (no more "Create" active over empty required fields). Client-
  // mirror only — the backend re-judges (slugError mirrors its rule).
  // `placement` is the placement token (FOOTERNAV) — the create/edit-shared select
  // value that decodes to parent_slug + nav_area (see page-tree). "" = nothing
  // chosen yet: selection is MANDATORY on create (no blank default — John's model),
  // so the initial is empty and the validator rejects it.
  type NewPageForm = { title: string; slug: string; placement: string };
  const createForm = useForm<NewPageForm>({
    initial: { title: "", slug: "", placement: "" },
    validators: {
      title: (v) => {
        const t = v ?? "";
        if (!t.trim()) return "Title is required.";
        if (t !== t.trim()) return "No leading or trailing spaces.";
        if (t.length > 30) return `Max 30 characters (currently ${t.length}).`;
        return undefined;
      },
      // Same hyphenated slug-case the backend enforces (SLUG_REGEX — lowercase,
      // digits, hyphens; underscores are NOT valid here). Auto-derived from the
      // title until the user edits it by hand.
      slug: (v) => (v ? (slugError(v) ?? undefined) : "Slug is required."),
      // Mandatory: a page must be placed (Pillar / a pillar / Footer / Private).
      placement: (v) => (v ? undefined : "Choose where this page lives."),
    },
  });
  // Track manual slug edits: once the user types a slug we stop auto-deriving it
  // from the title (so we never clobber their hand-entered value).
  const [slugEdited, setSlugEdited] = useState(false);
  const titleField = createForm.field("title");
  const slugField = createForm.field("slug");
  const onTitleChange = (v: string) => {
    titleField.onChange(v);
    if (!slugEdited) createForm.setValues({ slug: titleToSlug(v) });
  };
  const onSlugChange = (v: string) => {
    setSlugEdited(true);
    slugField.onChange(v);
  };

  const columns: TableColumn<PageTableRow>[] = [
    {
      key: "title",
      header: "Title",
      sortable: true,
      width: "270px", // default lead-column width — matches the search box (John, 2026-06-30)
      accessor: (r) => r.page.title,
      // BESIDE the row-activate button, not inside it. The first column's content is wrapped
      // in a <button>, so a control returned from `cell` would be a button within a button —
      // invalid HTML, an ambiguous target for assistive tech, and two elements for one role
      // query. It shipped that way for a day; the cold e2e caught it and axe did not.
      //
      // The disclosure rides the GROUPED view only — under a sort the list is flat, every row
      // is already visible, and a toggle that hid nothing would be a control that lies.
      // `ctx.sorted` covers the sort; the Table suppresses the collapse itself for a search.
      leading: (r, ctx) =>
        r.childCount > 0 && !ctx.sorted ? (
          <button
            type="button"
            className="tlr-page-disclosure"
            aria-expanded={expanded.has(r.page.slug)}
            // Named for the pillar, not "expand row" — a screen-reader user hears which
            // pillar and how many pages are behind it without moving to another cell.
            aria-label={`${expanded.has(r.page.slug) ? "Collapse" : "Expand"} ${r.page.title} — ${r.childCount} page${r.childCount === 1 ? "" : "s"}`}
            onClick={() => toggleExpanded(r.page.slug)}
          >
            <Pointer direction={expanded.has(r.page.slug) ? "down" : "right"} />
          </button>
        ) : null,
      // Indent children under their pillar — but ONLY in the grouped (unsorted)
      // view; when a sort is active the list is flat, so drop the indent.
      cell: (r, ctx) => (
        <span className={r.depth > 0 && !ctx.sorted ? "tlr-admin-indent" : undefined}>
          <ListThumb
            mediaId={r.page.card_media_id}
            focalX={r.page.card_focal_x}
            focalY={r.page.card_focal_y}
          />
          <span className="tlr-page-title">{r.page.title}</span>
          {/* Only two exception tags ride the first column (John, 2026-07-09): the
              rest of the placement story is told by the section a row sits in.
              • home   — the pinned, implicit-first page.
              • module — a module-mounted page (always a header pillar) that renders a
                module, not its own nav; we get no visibility into it from this list,
                so the tag calls out that exception. */}
          {r.isHome ? <span className="tlr-page-tag"><Badge status="neutral">home</Badge></span> : null}
          {r.page.page_mode === "module" ? (
            <span className="tlr-page-tag"><Badge status="neutral">module</Badge></span>
          ) : null}
          {/* How many pages are behind a shut pillar. Shown only while it IS shut: once it
              is open the children are on screen and the number is chartjunk (PQ-2). */}
          {r.childCount > 0 && !ctx.sorted && !expanded.has(r.page.slug) ? (
            <span className="tlr-page-childcount">{r.childCount}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "actions",
      header: "",
      cell: (r, ctx) => (
        <div className="tlr-admin-row-actions">
          {/* Edit + the reorder controls — Delete now lives in its own far-right
              column. Reorder is last so Edit starts at the same position in every
              row (including home, which has no reorder). */}
          <Button variant="text" to={editorHref(r.page.slug, r.page.page_mode)}>
            Edit
          </Button>
          {r.reorderable ? (
            <ReorderControls
              parentSlug={r.parentSlug}
              groupOrder={r.groupOrder}
              index={r.index}
              overridden={ctx.sorted}
            />
          ) : null}
        </div>
      ),
    },
    {
      key: "slug",
      header: "Slug",
      sortable: true,
      // Show the page's URL PATH, not the bare slug (John, 2026-07-10): '/services',
      // '/services/web-design', '/' for home — so the list reads as the site's
      // address structure. Sorted by the same path.
      accessor: (r) => pagePath(r),
      cell: (r) => <code>{pagePath(r)}</code>,
    },
    {
      key: "status",
      header: "Status",
      sortable: true,
      accessor: (r) => r.page.status,
      // Same Badge primitive as the single-page editor (published → green, else
      // neutral) so status reads identically across the list and the edit view.
      cell: (r) => (
        <Badge status={r.page.status === "published" ? "green" : "neutral"}>{r.page.status}</Badge>
      ),
    },
    {
      key: "delete",
      header: "",
      // Delete sits in its OWN far-right column (John, 2026-06-23) — the most
      // destructive action, set apart from Edit. Never on home (implicit-first).
      cell: (r) =>
        !r.isHome ? (
          <DeleteButton
            label={`Delete ${r.page.title}`}
            onClick={() =>
              setPendingDelete({ title: r.page.title, slug: r.page.slug, parentSlug: r.parentSlug })
            }
          />
        ) : null,
    },
  ];

  return (
    <>
      {error ? <p role="alert" className="tlr-admin-error">{error}</p> : null}
      {/* A create error renders inside the panel (it's open then); delete/reorder
          errors render here, when the panel is closed. */}
      {actionData?.error && !addOpen ? (
        <p role="alert" className="tlr-admin-error">{actionData.error}</p>
      ) : null}

      <Table
        columns={columns}
        rows={rows}
        rowKey={(r) => r.page.slug}
        searchable
        countUnit="page"
        emptyMessage="No pages yet."
        onRowActivate={(r) => navigate(editorHref(r.page.slug, r.page.page_mode))}
        sectionOf={pagesSectionOf}
        hiddenInGroupedView={(r) => isCollapsedChild(r, expanded)}
        addLabel="Page"
        onAdd={() => setAddOpen(true)}
      />

      <SidePanel open={addOpen} onClose={() => setAddOpen(false)} title="New page">
        {actionData?.error ? (
          <p role="alert" className="tlr-admin-error">{actionData.error}</p>
        ) : null}
        {/* Native <Form> POST (the action stays formData-based); the engine drives
            client validation + the submit gate. Controlled fields carry a `name`,
            so their values still submit. */}
        <Form method="post">
          <input type="hidden" name="intent" value="create" />
          {/* wide, not medium — this form's fields show FieldError messages
              (absolutely positioned, PQ-12); medium's gap is too tight to
              clear an error line before the next field's label (canon: any
              Stack wrapping FieldError-bearing fields uses "wide" — see
              login.tsx / editor.users.tsx). */}
          <Stack gap="wide">
            <TextInput
              label="Title"
              {...titleField}
              onChange={onTitleChange}
              required
              placeholder="About"
            />
            {/* Auto-derived from the title (hyphenated slug-case) until edited. */}
            <TextInput
              label="Slug"
              {...slugField}
              onChange={onSlugChange}
              required
              placeholder="about"
              title="lowercase letters, numbers, hyphens; cannot start with a hyphen"
            />
            {/* Placement (FOOTERNAV) — the ONE control for where the page lives:
                "Pillar" (a top-level header page), a pillar (makes this a child of
                it, one-level rule), "Footer" (a footer-nav page), or "Private" (in
                no menu). Selection is mandatory (empty prompt, no default). At the
                5-pillar cap the "Pillar" option drops out (a new top-level header
                page isn't allowed) but Footer/Private stay — neither is capped. */}
            <div>
              <Select
                label="Placement"
                {...createForm.field("placement")}
                placeholder="Choose placement…"
                required
                options={placementOptions(parents, atPillarLimit)}
              />
              {atPillarLimit ? (
                <span className="tlr-admin-hint">
                  Five pillars reached. Pick a pillar, Footer or Private.
                </span>
              ) : null}
            </div>
            <div className="tlr-admin-actions">
              <Button type="submit" disabled={!createForm.dirty || !createForm.isValid}>
                Create page
              </Button>
            </div>
          </Stack>
        </Form>
      </SidePanel>

      {/* One delete-confirm dialog for the whole list (D-04) — replaces the browser's
          native confirm(). The delete button in each row sets `pendingDelete`; confirm
          posts the delete intent via the route action, exactly as the old Form did. */}
      <ConfirmModal
        open={pendingDelete !== null}
        title={pendingDelete ? `Delete page "${pendingDelete.title}"?` : "Delete page?"}
        message="This can't be undone."
        destructive
        confirmLabel="Delete"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) {
            const body: Record<string, string> = { intent: "delete", slug: pendingDelete.slug };
            if (pendingDelete.parentSlug) body.parent_slug = pendingDelete.parentSlug;
            submit(body, { method: "post" });
          }
          setPendingDelete(null);
        }}
      />
    </>
  );
}
