import { useEffect, useRef, useState } from "react";
import { data, redirect, useFetcher, type FetcherWithComponents } from "react-router";

import type { Route } from "./+types/workbench.content.tags";
import {
  backendErrorMessage,
  backendHeaders,
  type TagCreate,
  type TagRead,
  type TagUpdate,
} from "../lib/api.server";
import { slugError, titleToSlug } from "../lib/reserved-slugs";
import { useForm } from "../components/forms/useForm";
import { required } from "../components/forms";
import { Badge, Button, Checkbox, ConfirmModal, Segmented, SidePanel, Stack, Table, Textarea, TextInput,
  type SegmentedOption, type TableColumn, DeleteButton,
} from "../components/primitives";
import { backendFailureMessage, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { newestFirst } from "../lib/newest-first";

// /workbench/content/tags — Content → Tags (ADR-0105), tag management (UPM-04 AC-UPM04.07;
// reworked for EDT-01 / ADR-0031 to the shared admin-list shape). Lists every tag with its usage_count. Create (slug + name
// + optional color) and edit (name + color; slug immutable) BOTH happen in a right-docked
// SidePanel opened from the table toolbar / a row's Edit action — the same gesture as
// Pages and Authors, replacing the old below-table `<h2> New tag` form and the cramped
// in-row inline edit. Delete (with confirm; cascade-detaches, does NOT delete pages) stays
// in its own column. Gated by the root loader (C-7); all writes are server actions
// forwarding the cookie.
//
// Color discipline (feedback_color_discipline, PQ-6): the optional color is an accent
// only — a small swatch beside the (always-present) name at rest, never the sole signal.
// The input is plain text (hex or token); the backend re-validates. The swatch carries no
// text, so WCAG-AA text contrast doesn't apply to it; it sits beside a normal-contrast name.

// Its own tab again (ADR-0105; John, 2026-09-29: "remove tags sidebar implementation"): Tags
// was a SeamBand pullout on Pages from 2026-09-02, one gesture away behind the seam; it is now
// the last of Content's five and a list like its four siblings — create, rename (Edit), colour,
// description, delete, and each tag's page count.
//
// FEATURE LAYOUT (BACKLOG-0403, John 2026-10-08). One checkbox per tag: posts carrying a flagged
// tag use the blog's feature template — the cover-and-summary fold and the lead listen row —
// and every other post renders the core template. A tag, not a post setting, because the rule
// is about categories ("basically those two categories get the one template, the rest get core
// template with no overrides"), and the site-level tag "cascades to blog module tag". A checkbox
// (two states), not a menu; a flagged tag says so in the list with a "Feature layout" badge.
const FEATURE_LAYOUT_LABEL =
  "Feature layout: posts with this tag use the cover-and-summary fold"; // no dash (PQ-34)

/** A native checkbox posts "on" when ticked and NOTHING when not — so absence is false. */
function featureLayoutFrom(form: FormData): boolean {
  return form.get("feature_layout") === "on";
}

// COVER LIGHTBOX (BACKLOG-0503). A setting OF the feature layout, so it shows only while the
// feature layout is ticked, set in under it: a tag without the layout has no cover to open, and
// a control that does nothing would say otherwise (PQ-26). On by default. Because it is not in
// the form while hidden, the action sends it only with the layout on; otherwise the stored value
// is left as it is, ready for the day the layout comes back.
const FEATURE_LIGHTBOX_LABEL = "The cover opens full size in the lightbox";

function featureLightboxFrom(form: FormData): boolean {
  return form.get("feature_lightbox") === "on";
}

// THE COMPOSITION (BACKLOG-0505), the layout's other setting and shown beside the lightbox for
// the same reason: which column the picture takes. Two choices, so a segmented pair (PQ-18),
// posted through one hidden field. Text leads is today's fold and the default.
type Variant = "text-led" | "image-led";
const VARIANT_OPTIONS: SegmentedOption<Variant>[] = [
  { value: "text-led", label: "Text leads" },
  { value: "image-led", label: "Image leads" },
];

function featureVariantFrom(form: FormData): Variant {
  return form.get("feature_variant") === "image-led" ? "image-led" : "text-led";
}

/** The composition control under a ticked feature layout: the pair and the field it posts. */
function VariantField({ value, onChange }: { value: Variant; onChange: (v: Variant) => void }) {
  return (
    <>
      <Segmented label="Layout" options={VARIANT_OPTIONS} value={value} onChange={onChange} />
      <input type="hidden" name="feature_variant" value={value} />
    </>
  );
}

export async function loader({ request, context }: Route.LoaderArgs) {
  let res: Response;
  try {
    res = await fetch(`${context.apiUrl}/api/tags`, {
      headers: backendHeaders(request),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      tags: [] as TagRead[],
      error: backendFailureMessage(err, PAGE_FETCH_TIMEOUT_MS, "Could not reach the backend for tags."),
    };
  }
  if (res.status === 401) throw redirect("/login?next=/workbench/content/tags");
  if (!res.ok) return { tags: [] as TagRead[], error: `Failed to load tags (HTTP ${res.status}).` };
  // Newest first (ADR-0105 canon rule 5), ordered here because /api/tags keeps its by-name order
  // for its other readers: the public Tags block and the page editor's tag picker.
  const tags = newestFirst((await res.json()) as TagRead[], (t) => t.created_at);
  return { tags, error: null as string | null };
}

export function meta() {
  return [{ title: "Workbench · Tags" }];
}

// Every success redirects back to this tab, whose loader re-reads the list. The manager submits
// through a FETCHER (see TagsManager's own note), so a validation error keeps the open panel.
export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  if (intent === "create") {
    const slug = String(form.get("slug") ?? "").trim();
    const name = String(form.get("name") ?? "").trim();
    const color = String(form.get("color") ?? "").trim();
    // Client-mirror slug validation (the backend re-validates; global
    // uniqueness is the backend's to enforce and surfaces as 422).
    const clientError = slugError(slug) ?? (name ? null : "Name is required.");
    if (clientError) return data({ error: clientError }, { status: 400 });

    const body: TagCreate = { slug, name };
    if (color) body.color = color;
    // BACKLOG-0403 — only sent when ticked: an unticked create is the NULL the column defaults to.
    if (featureLayoutFrom(form)) body.feature_layout = true;
    // BACKLOG-0503 — on is the default (NULL), so only an untick is sent.
    if (featureLayoutFrom(form) && !featureLightboxFrom(form)) body.feature_lightbox = false;
    // BACKLOG-0505 — text-led is the default (NULL), so only image-led is sent.
    if (featureLayoutFrom(form) && featureVariantFrom(form) === "image-led") {
      body.feature_variant = "image-led";
    }
    const res = await fetch(`${context.apiUrl}/api/tags`, {
      method: "POST",
      headers: backendHeaders(request, true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/content/tags");
    if (!res.ok) {
      return data({ error: await backendErrorMessage(res, `Create failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    return redirect("/workbench/content/tags");
  }

  if (intent === "update") {
    // Slug is immutable — it identifies the tag in the URL and is not editable.
    const slug = String(form.get("slug") ?? "").trim();
    const name = String(form.get("name") ?? "").trim();
    const color = String(form.get("color") ?? "").trim();
    // BACKLOG-0207 — the sentence the tag's collection view (`/blog?tag=…`) describes itself
    // with. Sent on every save from this form (it always shows the current value), so an
    // emptied field clears it; the API leaves it alone only when a client omits it.
    const description = String(form.get("description") ?? "").trim();
    if (!name) return data({ error: "Name is required." }, { status: 400 });

    // BACKLOG-0403 — the form always shows the flag's current value (like description), so it
    // is sent on every save: unticked → false. The API keeps it only when a client omits it.
    const body: TagUpdate = {
      name,
      color: color || null,
      description: description || null,
      feature_layout: featureLayoutFrom(form),
      // BACKLOG-0503 — shown (so posted) only with the layout ticked; hidden, it is left alone.
      ...(featureLayoutFrom(form)
        ? { feature_lightbox: featureLightboxFrom(form), feature_variant: featureVariantFrom(form) }
        : {}),
    };
    const res = await fetch(`${context.apiUrl}/api/tags/${slug}`, {
      method: "PUT",
      headers: backendHeaders(request, true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/content/tags");
    if (!res.ok) {
      return data({ error: await backendErrorMessage(res, `Update failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    return redirect("/workbench/content/tags");
  }

  if (intent === "delete") {
    const slug = String(form.get("slug") ?? "").trim();
    const res = await fetch(`${context.apiUrl}/api/tags/${slug}`, {
      method: "DELETE",
      headers: backendHeaders(request),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/content/tags");
    if (!res.ok) {
      return data({ error: await backendErrorMessage(res, `Delete failed (HTTP ${res.status}).`) }, { status: res.status });
    }
    return redirect("/workbench/content/tags");
  }

  return data({ error: "Unknown action." }, { status: 400 });
}


// The Edit panel's form — its own useForm seeded from the tag being edited. Keyed on the
// tag slug by the caller so selecting a different row re-seeds cleanly (a fresh mount).
// Name + color + description; slug is immutable and shown read-only with its why. Submit gates on
// dirty && valid (FORMS-02) so "Save changes" is inert until something actually changed.
function TagEditForm({
  tag,
  error,
  fetcher,
  formAction,
}: {
  tag: TagRead;
  error: string | null;
  fetcher: FetcherWithComponents<{ error: string | null }>;
  formAction: string;
}) {
  const editForm = useForm<{
    name: string;
    color: string;
    description: string;
    feature_layout: boolean;
    feature_lightbox: boolean;
    feature_variant: Variant;
  }>({
    initial: {
      name: tag.name,
      color: tag.color ?? "",
      description: tag.description ?? "",
      feature_layout: tag.feature_layout === true,
      feature_lightbox: tag.feature_lightbox !== false,
      feature_variant: tag.feature_variant === "image-led" ? "image-led" : "text-led",
    },
    validators: { name: required("Name is required") },
  });
  return (
    <>
      {error ? <p role="alert" className="tlr-admin-error">{error}</p> : null}
      <fetcher.Form method="post" action={formAction}>
        <input type="hidden" name="intent" value="update" />
        <input type="hidden" name="slug" value={tag.slug} />
        {/* wide, not medium — FieldError messages are absolutely positioned (PQ-12);
            medium's gap is too tight to clear an error line before the next field. */}
        <Stack gap="wide">
          {/* Explicit id namespace: the create and edit SidePanels are both mounted on
              this route, so the field engine's default ids (name/color) would collide in
              the DOM and mis-associate labels. Prefix keeps every id unique. */}
          {/* No help text in the edit panel (John, 2026-07-06): the fields speak for
              themselves; slug isn't editable here, so its story doesn't belong here. */}
          <TextInput label="Name" {...editForm.field("name")} id="edit-tag-name" required placeholder="Web Design" />
          <TextInput label="Accent color" {...editForm.field("color")} id="edit-tag-color" placeholder="#1E2A38" />
          <Textarea
            label="Description"
            {...editForm.field("description")}
            id="edit-tag-description"
            rows={3}
            placeholder="One sentence: what a reader finds under this tag."
          />
          {/* BACKLOG-0403 — `name="feature_layout"` from the field binding; the id is
              namespaced like the others. */}
          <Checkbox
            label={FEATURE_LAYOUT_LABEL}
            {...editForm.field("feature_layout")}
            id="edit-tag-feature-layout"
          />
          {editForm.values.feature_layout ? (
            <div className="tlr-admin-subsetting">
              <Stack gap="wide">
                <VariantField
                  value={editForm.values.feature_variant}
                  onChange={(v) => editForm.setValues({ feature_variant: v })}
                />
                <Checkbox
                  label={FEATURE_LIGHTBOX_LABEL}
                  {...editForm.field("feature_lightbox")}
                  id="edit-tag-feature-lightbox"
                />
              </Stack>
            </div>
          ) : null}
          <div className="tlr-admin-actions">
            <Button type="submit" disabled={!editForm.dirty || !editForm.isValid}>
              Save changes
            </Button>
          </div>
        </Stack>
      </fetcher.Form>
    </>
  );
}

// The list, its panels and its dialogs. A FETCHER rather than a plain <Form>: a fetcher
// submission never changes the location unless the action redirects, so a validation error
// ("Name is required.") stays in the open panel while a success re-reads the list.
export function TagsManager({
  tags,
  error,
  formAction,
}: {
  tags: TagRead[];
  error: string | null;
  formAction: string;
}) {
  // "Add" is the toolbar SidePanel; "Edit" is a row-action SidePanel — one gesture, two
  // entry points, mirroring Pages/Authors (ADR-0031). Only one panel is open at a time,
  // so a returned action error renders in whichever is open (else at the top of the page).
  const [addOpen, setAddOpen] = useState(false);
  const [editTag, setEditTag] = useState<TagRead | null>(null);
  // ONE fetcher for create/edit/delete — safe because only one of the three panels/dialogs
  // is ever open at a time (the same assumption the rest of this file already makes).
  const fetcher = useFetcher<{ error: string | null }>();
  const actionData = fetcher.data;
  // The tag pending a delete confirmation (D-04) — drives the ConfirmModal below.
  const [pendingDelete, setPendingDelete] = useState<{
    name: string;
    slug: string;
    usageCount: number;
  } | null>(null);

  // Close the open panel once a create/edit settles successfully. On success the action
  // redirects (back to this tab), which resets `fetcher.data`
  // rather than populating it with an error; on a validation failure it returns
  // `{error}` and no redirect. So: watch the fetcher's own submission edge — on
  // submitting→idle with no error, the write succeeded → close. On error, `actionData`
  // carries the message and the panel stays open to show it.
  const wasSubmitting = useRef(false);
  useEffect(() => {
    if (fetcher.state === "submitting") {
      wasSubmitting.current = true;
    } else if (fetcher.state === "idle" && wasSubmitting.current) {
      wasSubmitting.current = false;
      // BACKLOG-0092: SidePanel never unmounts its children, so closing it alone does
      // not clear createForm's state — the next "New tag" open showed the previous
      // submission's values. Explicit reset (the Edit form self-resets on close: it's
      // keyed by tag.slug, so setEditTag(null) unmounts it).
      if (!actionData?.error) {
        setAddOpen(false);
        setEditTag(null);
        createForm.reset();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- createForm is declared below this effect; the only member it uses, reset, is a stable useCallback([]) in useForm, so omitting it cannot go stale
  }, [fetcher.state, actionData]);

  // New-tag form (FORMS-02): name + slug (auto-derived from the name until hand-edited)
  // + optional color. Submit gates on dirty && valid; the backend re-judges (slugError
  // mirrors its rule; global uniqueness is the backend's 422).
  const createForm = useForm<{
    name: string;
    slug: string;
    color: string;
    feature_layout: boolean;
    feature_lightbox: boolean;
    feature_variant: Variant;
  }>({
    initial: {
      name: "",
      slug: "",
      color: "",
      feature_layout: false,
      feature_lightbox: true,
      feature_variant: "text-led",
    },
    validators: {
      name: required("Name is required"),
      slug: (v) => (v ? (slugError(v) ?? undefined) : "Slug is required."),
    },
  });
  const [slugEdited, setSlugEdited] = useState(false);
  const nameField = createForm.field("name");
  const slugField = createForm.field("slug");
  const onNameChange = (v: string) => {
    nameField.onChange(v);
    if (!slugEdited) createForm.setValues({ slug: titleToSlug(v) });
  };
  const onSlugChange = (v: string) => {
    setSlugEdited(true);
    slugField.onChange(v);
  };

  const columns: TableColumn<TagRead>[] = [
    {
      key: "name",
      header: "Name",
      sortable: true,
      accessor: (t) => t.name,
      // First column = the tag name in the display face, at rest.
      // The accent swatch follows the text (ADR-0031 policy: decorative accents trail the
      // primary value, they don't precede it).
      cell: (t) => (
        <span className="tlr-admin-tag-name">
          <span className="tlr-page-title">{t.name}</span>
          {t.color ? (
            <span
              className="tlr-admin-tag-swatch"
              style={{ backgroundColor: t.color }}
              aria-hidden="true"
            />
          ) : null}
          {/* BACKLOG-0403 — a flagged tag says so at rest, in words (never colour alone). */}
          {t.feature_layout ? (
            <span className="tlr-page-tag"><Badge status="neutral">Feature layout</Badge></span>
          ) : null}
        </span>
      ),
    },
    {
      key: "actions",
      header: "",
      cell: (t) => (
        <div className="tlr-admin-row-actions">
          <Button variant="text" onClick={() => setEditTag(t)}>
            Edit
          </Button>
        </div>
      ),
    },
    {
      key: "slug",
      header: "Slug",
      sortable: true,
      accessor: (t) => t.slug,
      // The monospace path tells the story — no redundant "immutable, it's the URL" hint.
      cell: (t) => <code>/tag/{t.slug}</code>,
    },
    {
      key: "usage_count",
      header: "Pages",
      sortable: true,
      align: "center", // count centres under its (never-wrapping) header, which sets the width
      accessor: (t) => t.usage_count,
      // Count-only, in the display-face numeral voice (ADR-0031); the "Pages" header is
      // the label — the cell never repeats "page(s)".
      cell: (t) => <span className="tlr-table-count">{t.usage_count}</span>,
    },
    {
      key: "delete",
      header: "",
      // Delete sits in its own far-right column, set apart from Edit (the destructive
      // action), same posture as Pages/Authors.
      cell: (t) => (
        <DeleteButton
          label={`Delete tag ${t.name}`}
          onClick={() =>
            setPendingDelete({ name: t.name, slug: t.slug, usageCount: t.usage_count })
          }
        />
      ),
    },
  ];

  return (
    <>
      {error ? <p role="alert" className="tlr-admin-error">{error}</p> : null}
      {/* A create/edit error renders inside the open panel; a delete error (no panel
          open) renders here. */}
      {actionData?.error && !addOpen && !editTag ? (
        <p role="alert" className="tlr-admin-error">{actionData.error}</p>
      ) : null}

      <Table
        columns={columns}
        rows={tags}
        rowKey={(t) => t.slug}
        searchable
        countUnit="tag"
        emptyMessage="No tags yet."
        onRowActivate={(t) => setEditTag(t)}
        addLabel="Tag"
        onAdd={() => setAddOpen(true)}
      />

      <SidePanel open={addOpen} onClose={() => setAddOpen(false)} title="New tag">
        {actionData?.error ? (
          <p role="alert" className="tlr-admin-error">{actionData.error}</p>
        ) : null}
        <fetcher.Form method="post" action={formAction}>
          <input type="hidden" name="intent" value="create" />
          <Stack gap="wide">
            <TextInput
              label="Name"
              {...nameField}
              id="new-tag-name"
              onChange={onNameChange}
              required
              placeholder="Web Design"
            />
            <div>
              {/* Auto-derived from the name (hyphenated slug-case) until edited. */}
              <TextInput
                label="Slug"
                {...slugField}
                id="new-tag-slug"
                onChange={onSlugChange}
                required
                placeholder="web-design"
                title="lowercase letters, numbers, hyphens; cannot start with a hyphen. Immutable once created."
              />
              <span className="tlr-admin-hint">
                The <code>/tag/{"{slug}"}</code> address. Fixed once created.
              </span>
            </div>
            <div>
              <TextInput label="Accent color" {...createForm.field("color")} id="new-tag-color" placeholder="#1E2A38" />
              <span className="tlr-admin-hint">
                Tints the tag chip. Keep it WCAG-AA.
              </span>
            </div>
            <Checkbox
              label={FEATURE_LAYOUT_LABEL}
              {...createForm.field("feature_layout")}
              id="new-tag-feature-layout"
            />
            {createForm.values.feature_layout ? (
              <div className="tlr-admin-subsetting">
                <Stack gap="wide">
                  <VariantField
                    value={createForm.values.feature_variant}
                    onChange={(v) => createForm.setValues({ feature_variant: v })}
                  />
                  <Checkbox
                    label={FEATURE_LIGHTBOX_LABEL}
                    {...createForm.field("feature_lightbox")}
                    id="new-tag-feature-lightbox"
                  />
                </Stack>
              </div>
            ) : null}
            <div className="tlr-admin-actions">
              <Button type="submit" disabled={!createForm.dirty || !createForm.isValid}>
                Create tag
              </Button>
            </div>
          </Stack>
        </fetcher.Form>
      </SidePanel>

      {/* Edit panel — keyed on the tag slug so switching rows re-seeds the form. */}
      {/* Generic header — never the row's data (ADR-0031 policy). "Edit tag", not
          "Edit Branding". */}
      <SidePanel open={editTag !== null} onClose={() => setEditTag(null)} title="Edit tag">
        {editTag ? (
          <TagEditForm key={editTag.slug} tag={editTag} error={actionData?.error ?? null} fetcher={fetcher} formAction={formAction} />
        ) : null}
      </SidePanel>

      {/* Delete-tag confirmation (D-04) — replaces native confirm(); posts the delete
          intent via the route action. The pages themselves are untouched. */}
      <ConfirmModal
        open={pendingDelete !== null}
        title={pendingDelete ? `Delete tag "${pendingDelete.name}"?` : "Delete tag?"}
        message={
          pendingDelete
            ? `It will be removed from ${pendingDelete.usageCount} page(s). The pages themselves aren't deleted.`
            : undefined
        }
        destructive
        confirmLabel="Delete"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) {
            fetcher.submit({ intent: "delete", slug: pendingDelete.slug }, { method: "post", action: formAction });
          }
          setPendingDelete(null);
        }}
      />
    </>
  );
}

export default function EditorTagsTab({ loaderData }: Route.ComponentProps) {
  return <TagsManager tags={loaderData.tags} error={loaderData.error} formAction="/workbench/content/tags" />;
}
