import { useState } from "react";

import { ListThumb } from "./ListThumb";
import {
  Badge,
  Table,
  type TableColumn,
  TextInput,
  Textarea,
  Button,
  Segmented,
  Label,
  GallerySummary,
  ItemPanel,
  MediaTileGrid,
  useImagePicker,
  type SegmentedOption,
  DeleteButton,
} from "./primitives";
import {
  MAX_GALLERY_ROWS,
  type GalleryRow,
  type GalleryItemRow,
  type GalleryLayout,
} from "../routes/workbench.$slug";
import type { FieldArrayBinding, UseForm } from "./forms/useForm";
import { galleriesPlacedInContent } from "../lib/content-placed-galleries";
import { galleryNameError } from "../lib/gallery-completeness";
import { galleryShown } from "../lib/gallery-filter";
import { galleryDisplayLabel } from "../lib/gallery-save-ack";
import { useScrollNewestIntoView } from "../lib/useScrollNewestIntoView";
import { registryNewestFirst, stampNew } from "../lib/registry-order";
import { AspectToggle } from "./AspectToggle";

const LAYOUT_SEGMENTS: SegmentedOption<GalleryLayout>[] = [
  { value: "slide", label: "Slides" },
  { value: "grid", label: "Grid" },
  { value: "logos", label: "Logos" },
];
const LIGHTBOX_SEGMENTS: SegmentedOption<"enable" | "disable">[] = [
  { value: "enable", label: "Enable" },
  { value: "disable", label: "Disable" },
];

// GalleriesEditor — the photo-gallery binding editor, folded into the Images tab.
// Galleries are a first-class field ARRAY on the master form (GALLERY-01 / ADR-0021);
// each row binds via `form.fieldArray("galleries")` and its `items` is a nested array
// rebuilt on edit. The backend re-validates each binding (slug name, alt≠caption, safe
// href, caps) and 422s a bad one verbatim (C-3).
//
// Each gallery is COLLAPSIBLE (Pointer disclosure, meaning on aria-expanded per ADR-0019).
// Its images render as the shared MediaTileGrid (BACKLOG-0434: the video gallery's films use the
// same grid); clicking a tile opens the shared ItemPanel to edit THAT image — image, alt, caption,
// keywords, link, credit, order, remove (John, 2026-07-08) — and a tile drags to a new place.
// "Add images" opens the shared picker in MULTI-select to append several at once.

const EMPTY_ITEM: GalleryItemRow = {
  media_id: "",
  alt: "",
  caption: "",
  keywords: [],
  href: "",
  credit: "",
};

// The one thing this editor requires of its host form — a `galleries` field array. Both the
// page editor's `EditorForm` and BIND-01's site-level galleries form satisfy this structurally,
// so `GalleriesEditor` is generic over either without either one importing the other.
interface GalleryHostForm {
  galleries: GalleryRow[];
}

export interface GalleriesEditorPagePlacement {
  contentMode: string | null | undefined;
  html: string | null | undefined;
  blocks: unknown;
  modulePlacedGalleries?: string[];
  /** Where the All / On this page toggle opens (v0.9.83, John 2026-09-20): a module item
   *  (product, post) opens on "page" — that item's own galleries; anything else on "all". */
  defaultFilter?: "all" | "page";
}

interface GalleriesEditorProps<T extends GalleryHostForm> {
  form: UseForm<T>;
  /** Page-scoped "placed on THIS page" context for the All/"On this page" filter (ECOM-GAL-01)
   *  — the page's own content_mode/html/blocks plus any names a MODULE reports placing. A
   *  generic component can't read these off `form` itself (their keys aren't part of
   *  `GalleryHostForm`, and a site-level form doesn't have them at all), so the page editor
   *  passes them explicitly. Omitted entirely on a site-level surface: there is no single
   *  page to filter against, so the toggle doesn't render and every gallery shows under "All". */
  pagePlacement?: GalleriesEditorPagePlacement;
  /** The per-host gallery cap. Defaults to the page cap (MAX_GALLERY_ROWS = 4, "mostly one
   *  per page" — ADR-0021); the site-level registry passes its own, much looser cap
   *  (MAX_SITE_GALLERIES, schemas/site_settings.py) since it's shared across every page. */
  maxRows?: number;
  /** "cards" (default): the collapsible overview the page editor's Images tab shows.
   *  "table": the Table primitive, for the site registry's own list (Content → Galleries,
   *  ADR-0105). Same detail editor either way. */
  presentation?: "cards" | "table";
}

// Which gallery image is open in the edit panel (gallery index + item index), or null.
type Editing = { gi: number; ii: number } | null;

export function GalleriesEditor<T extends GalleryHostForm>({
  form,
  pagePlacement,
  maxRows = MAX_GALLERY_ROWS,
  presentation = "cards",
}: GalleriesEditorProps<T>) {
  // `fieldArray`'s conditional return type (`T[K] extends Array<infer I> ? ... : never`)
  // doesn't resolve through a generic, unconcretized `T` — the same reason `useForm.ts`'s
  // own implementation casts its return at the identical boundary. `GalleryHostForm`
  // already guarantees `T["galleries"]` is `GalleryRow[]` for every valid instantiation,
  // so this is that same honest cast, not a new unsoundness.
  const galleries = form.fieldArray(
    "galleries",
  ) as unknown as FieldArrayBinding<GalleryRow>;
  // The shared image picker — a tile chooses/changes its image through it, and "Add images"
  // opens it in MULTI-select to append several at once. Library comes from its provider.
  const pickImage = useImagePicker();

  // Library filter — All vs just the galleries placed on THIS page (header Segmented). Only a
  // real choice when there IS a page to filter against — a site-level surface has none, so it
  // stays "all" permanently and the toggle itself doesn't render (see below).
  const [galleryFilter, setGalleryFilter] = useState<"all" | "page">(
    pagePlacement?.defaultFilter ?? "all",
  );
  const galleryFilterOptions = [
    { value: "all" as const, label: "All" },
    { value: "page" as const, label: "On this page" },
  ];
  // "On this page" = a gallery this page actually renders, from either of the two ways it
  // can come to render one:
  //
  //   1. CORE placed it — a {{gallery.NAME}} placeholder in the HTML (code mode) or an
  //      Image block naming it (blocks mode). Core can read both off the master form.
  //   2. A MODULE placed it — a product's Commerce tab chose it for the fold. Core cannot
  //      read a module's config (ADR-0046 isolation), so the module declares it and it
  //      arrives here through the editor context (ECOM-GAL-01).
  //
  // The union matters: choosing a gallery for a product's fold and then failing to find it
  // under "On this page" is the same class of lie ECOM-GAL-01 removed from the render path.
  const placedByContent = pagePlacement
    ? galleriesPlacedInContent(
        pagePlacement.contentMode,
        pagePlacement.html,
        pagePlacement.blocks,
        galleries.items,
      )
    : new Set<string>();
  const placedByModule = new Set(pagePlacement?.modulePlacedGalleries ?? []);
  const isPlaced = (name?: string) =>
    !!name && (placedByContent.has(name) || placedByModule.has(name));
  // The names this view opened with. A row that isn't one of them was added here, and stays in
  // sight under "On this page" until the view is opened again (BACKLOG-0263, lib/gallery-filter).
  const [openedWith] = useState<ReadonlySet<string>>(
    () => new Set(galleries.items.map((g) => g.name)),
  );
  // Newest first (BACKLOG-0301); `gi` stays the array index every edit binds to.
  const shownGalleries = registryNewestFirst(
    galleries.items.map((g, gi) => ({ g, gi })),
    ({ g }) => g.created_at,
  ).filter(
    ({ g }) =>
      !pagePlacement ||
      galleryShown(g.name, galleryFilter, isPlaced, openedWith),
  );
  const addGallery = () =>
    galleries.add(
      stampNew({
        name: "",
        title: "",
        layout: "slide",
        lightbox: true,
        aspect: "4:3",
        items: [],
      } satisfies GalleryRow),
    );

  // Galleries start CLOSED on load so the section opens scannable — expand to edit.
  const [collapsed, setCollapsed] = useState<Set<number>>(
    () => new Set(galleries.items.map((_, i) => i)),
  );
  function toggle(g: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(g)) next.delete(g);
      else next.add(g);
      return next;
    });
  }

  // The gallery row open in the TABLE presentation (one at a time), by index; null = none.
  const [openRow, setOpenRow] = useState<number | null>(null);

  // The image whose metadata panel is open. One panel serves every gallery/item.
  const [editing, setEditing] = useState<Editing>(null);

  // Scroll a freshly-added tile into view (John, 2026-09-01) — the "add 3 images to a
  // gallery that already has 40" problem: they land at the end of the array (order is
  // content, see addItems above) and were otherwise invisible below the fold. Keyed by
  // {gi, index} since many galleries can be open/expanded at once.
  const {
    justAdded,
    markAdded: setJustAdded,
    ref: justAddedRef,
  } = useScrollNewestIntoView<HTMLLIElement, { gi: number; index: number }>();

  // Items live as an array member of the gallery row; edit by rebuilding it.
  function patchItem(g: number, i: number, patch: Partial<GalleryItemRow>) {
    const binding = galleries.field(g, "items");
    binding.onChange(
      binding.value.map((it, idx) => (idx === i ? { ...it, ...patch } : it)),
    );
  }
  // Append N items at once from a multi-select pick (each seeded with its media_id; the
  // author fills alt/caption/etc. in the per-item panel). One onChange = one render.
  //
  // STILL appended, not prepended (John, 2026-09-01) — unlike the plain image library,
  // gallery item order IS the published gallery's display order (core/portability's own
  // canon: "List ORDER is content ... Never sorted"). Silently prepending would reorder a
  // live gallery every time someone adds a photo. Findability is solved below instead —
  // `justAdded` tracks where the new run starts so it can be scrolled into view without
  // moving in the array; `moveToTop` (near the edit panel) gives a deliberate one-click way
  // to actually promote an item, which the author drives, not this function.
  function addItems(g: number, media: { media_id: string }[]) {
    const binding = galleries.field(g, "items");
    const startIndex = binding.value.length;
    binding.onChange([
      ...binding.value,
      ...media.map((m) => ({ ...EMPTY_ITEM, media_id: m.media_id })),
    ]);
    setJustAdded({ gi: g, index: startIndex });
  }
  async function addImages(g: number) {
    const rs = await pickImage({
      multiple: true,
      metadata: "none",
      title: "Add gallery images",
    });
    if (rs && rs.length) addItems(g, rs);
  }
  async function changeItemImage(g: number, i: number) {
    const r = await pickImage({ metadata: "none", title: "Gallery image" });
    if (r) patchItem(g, i, { media_id: r.media_id });
  }
  function removeItem(g: number, i: number) {
    const binding = galleries.field(g, "items");
    binding.onChange(binding.value.filter((_, idx) => idx !== i));
  }
  function moveItem(g: number, from: number, to: number) {
    const binding = galleries.field(g, "items");
    const items = [...binding.value];
    if (to < 0 || to >= items.length) return;
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    binding.onChange(items);
  }

  // The item currently open in the edit panel (or undefined once removed / closed).
  const editItems = editing ? (galleries.items[editing.gi]?.items ?? []) : [];
  const editItem = editing ? editItems[editing.ii] : undefined;
  // A logos-layout item is image + alt only (John, 2026-08-17) — caption/keywords/href/
  // credit stay whatever they already were (never cleared on a layout switch — a switch
  // back to Slides shouldn't have silently lost anything), just not editable here.
  const editGalleryLayout = editing
    ? (galleries.items[editing.gi]?.layout ?? "slide")
    : "slide";
  const editIsLogos = editGalleryLayout === "logos";
  const editAlt = (editItem?.alt ?? "").trim();
  const editCaption = (editItem?.caption ?? "").trim();
  // Alt is required (the gallery rule); mirror a missing alt as an own-UI note. alt≠caption
  // is the backend's authority and surfaces on save; this is the in-editor mirror.
  const editAltError =
    editItem && editAlt.length === 0
      ? "Alt text is required — describe the image for screen readers and search."
      : undefined;

  // Filter-as-you-type over an OPEN gallery's own item tiles (John/Nathan, 2026-09-01) —
  // the direct match for "add one photo to a 200-image gallery, can't find it again."
  // Keyed by gallery index since several galleries can be open at once; plain state rather
  // than useTextFilter, since a hook can't be called inside the shownGalleries.map() below
  // (rules of hooks) — the filter itself is the same case-insensitive substring match.
  const [itemQueries, setItemQueries] = useState<Record<number, string>>({});
  const ITEM_SEARCH_THRESHOLD = 12;

  // Move the open item to a new place and keep the panel pointed at it. "Move to top" is one
  // click to position 0, rather than N clicks of "Move up" from the bottom of a long gallery
  // (John, 2026-09-01) — the deliberate promotion path the addItems comment above points to.
  function moveEditingTo(to: number) {
    if (!editing || to === editing.ii || to < 0 || to >= editItems.length) return;
    moveItem(editing.gi, editing.ii, to);
    setEditing({ gi: editing.gi, ii: to });
  }

  // A gallery's display name: its optional title, else its required name Title-Cased
  // (event-recap → Event-Recap) — presentation only; the stored name stays the {{gallery.NAME}}
  // slug (John, 2026-07-09). One helper for both presentations.
  // A gallery's cover: its first placed image (order is content, so "first" is the author's).
  function coverOf(g: GalleryRow): GalleryItemRow | undefined {
    return (g.items ?? []).find((it) => (it.media_id ?? "").trim());
  }
  const displayLabelOf = galleryDisplayLabel;

  // The expanded detail of one gallery — its fields, its image grid and "+Images". Shared by
  // the card overview (the page editor's Images tab) and the Table row expansion (Content →
  // Galleries, ADR-0105), so the two presentations can never edit a gallery differently.
  function renderBody(g: GalleryRow, gi: number) {
    const items = g.items ?? [];
    const bodyId = `gallery-body-${gi}`;
    const displayLabel = displayLabelOf(g, gi);
    return (
      <div id={bodyId} className="tlr-admin-gallery-body">
        {/* Row 1: the two text inputs fill the line — 40% name / 60% display title.
            Row 2: the two toggles on their own line (F-shape scan, John 2026-07-10). */}
        <div className="tlr-admin-gallery-fields">
          <TextInput
            label={`Gallery ${gi + 1} name`}
            placeholder="event-recap"
            {...galleries.field(gi, "name")}
            // PQ-5/PQ-21 (John, 2026-08-21): name is the ONE thing every gallery
            // binding needs to save at all (galleryRowsToBindings drops an unnamed OR
            // malformed gallery, complete items and all, with no 422 to surface it —
            // a filter can't fail loudly). Without this, the placeholder
            // ("event-recap") reads as a real default, so an author fills in images,
            // sees "Saved", and the whole gallery is silently never persisted. Mirrors
            // the item-level "Alt needed" flag below — same honesty, same immediacy.
            //
            // Second check (same day, same field): the name is also SLUG-SHAPED (the
            // backend's `pattern=SLUG_REGEX`, schemas/galleries.py), and nothing here
            // said so — an author typing "Partners" or "Test" got the raw backend 422
            // verbatim, regex and all, as the only signal. `galleryNameError` reuses
            // `isValidSlug` (SLUG_REGEX) from `reserved-slugs.ts`, the same shape rule
            // the RENAME-01 page-slug field already established the pattern for. Only
            // fires once the field is non-empty (the required-message above takes
            // priority for an empty field), and — because `isNamedGalleryRow` now
            // prunes a shape-invalid name at the save boundary too — this gallery is
            // silently held back rather than 422ing the whole array, exactly like the
            // required case.
            error={
              (g.name ?? "").trim()
                ? galleryNameError(g.name ?? "")
                : "Name required to save this gallery."
            }
          />
          <TextInput
            label="Display title"
            placeholder="Summit 2025"
            {...galleries.field(gi, "title")}
          />
        </div>
        <div className="tlr-admin-gallery-toggles">
          <div className="tlr-admin-field-stack">
            <Label>Layout</Label>
            <Segmented
              label="Gallery layout"
              hideLabel
              options={LAYOUT_SEGMENTS}
              value={g.layout ?? "slide"}
              onChange={(v) => galleries.field(gi, "layout").onChange(v)}
            />
          </div>
          {/* Logos is read-only by definition (John, 2026-08-17: "no links, read
              only") — nothing to zoom into, so the toggle has no meaning for it and
              is omitted rather than shown-and-ignored. The stored `lightbox` value
              is never read for a logos gallery; the renderer forces it off. */}
          {/* A logo strip has no box to crop to (fixed height, width auto), so no Aspect. */}
          {g.layout !== "logos" ? (
            <AspectToggle
              label="Aspect"
              name="Image aspect"
              value={g.aspect ?? "4:3"}
              onChange={(v) => galleries.field(gi, "aspect").onChange(v)}
            />
          ) : null}
          {g.layout !== "logos" ? (
            <div className="tlr-admin-field-stack">
              <Label>Lightbox</Label>
              <Segmented
                label="Lightbox zoom"
                hideLabel
                options={LIGHTBOX_SEGMENTS}
                value={(g.lightbox ?? true) ? "enable" : "disable"}
                onChange={(v) =>
                  galleries.field(gi, "lightbox").onChange(v === "enable")
                }
              />
            </div>
          ) : null}
        </div>

        {/* The image grid — a tile per image (matches the picker grid). Click a tile
            to edit that image in the side panel. A tile flags a missing alt so the
            author sees what isn't publish-ready yet (PQ-5). */}
        {items.length === 0 ? (
          <span className="tlr-admin-hint">
            No images yet — add some from the library.
          </span>
        ) : (
          <>
            {items.length > ITEM_SEARCH_THRESHOLD ? (
              <TextInput
                id={`gallery-${gi}-search`}
                type="search"
                label={`Search ${displayLabel} images`}
                hideLabel
                placeholder="Search by alt or caption…"
                value={itemQueries[gi] ?? ""}
                onChange={(v) =>
                  setItemQueries((prev) => ({ ...prev, [gi]: v }))
                }
              />
            ) : null}
            <MediaTileGrid
              label={`Images in ${displayLabel}`}
              onOpen={(ii) => setEditing({ gi, ii })}
              onReorder={(from, to) => moveItem(gi, from, to)}
              tileRef={(ii) => (justAdded?.gi === gi && justAdded.index === ii ? justAddedRef : undefined)}
              tiles={items
                .map((it, ii) => ({ it, ii }))
                .filter(({ it }) => {
                  const q = (itemQueries[gi] ?? "").trim().toLowerCase();
                  if (!q) return true;
                  return `${it.alt ?? ""} ${it.caption ?? ""}`.toLowerCase().includes(q);
                })
                .map(({ it, ii }) => {
                  const alt = (it.alt ?? "").trim();
                  return {
                    key: ii,
                    index: ii,
                    tooltip: alt || "Edit image",
                    // BACKLOG-0158 — the ACTION is always in the name; the picture's description
                    // follows it. With alt set, the button had no text at all and `title` (the
                    // last step of name computation) named the picture, not what it does.
                    label: alt ? `Edit image: ${alt}` : "Edit image, alt needed",
                    name: alt || `image ${ii + 1}`,
                    // A tile flags a missing alt, so the author sees what isn't publish-ready (PQ-5).
                    flag: alt ? null : "Alt needed",
                    media: it.media_id ? (
                      <img src={`/api/media/${it.media_id}?w=300`} alt="" />
                    ) : (
                      <span className="tlr-admin-gallery-tile-empty">No image</span>
                    ),
                  };
                })}
            />
          </>
        )}

        <div className="tlr-admin-gallery-actions">
          <button
            type="button"
            className="tlr-media-panel-add"
            onClick={() => void addImages(gi)}
            // BACKLOG-0158 — named by its target gallery, so it is never the same
            // control as the library's own "+Images" to an AT user or a locator.
            aria-label={`Add images to ${displayLabel}`}
          >
            +Images
          </button>
        </div>
      </div>
    );
  }

  // Per-image edit panel — the shared ItemPanel (BACKLOG-0434) for every gallery/item, keyed by
  // `editing`: the image as it publishes and its actions pinned (Change image, Move to top / up /
  // down, Remove), the metadata fields under them. "Change image" reuses the shared picker.
  const editPanel = (
    <ItemPanel
      open={editing !== null}
      onClose={() => setEditing(null)}
      title="Gallery image"
      preview={
        editItem?.media_id ? (
          <img className="tlr-admin-gallery-item-preview" src={`/api/media/${editItem.media_id}?w=600`} alt="" />
        ) : (
          <span className="tlr-admin-gallery-item-preview tlr-admin-gallery-tile-empty">No image</span>
        )
      }
      change={{
        label: editItem?.media_id ? "Change image" : "Choose image",
        onClick: () => editing && void changeItemImage(editing.gi, editing.ii),
      }}
      order={editing ? { position: editing.ii, count: editItems.length, onMove: moveEditingTo } : undefined}
      remove={{
        label: "Remove image",
        onClick: () => {
          if (!editing) return;
          removeItem(editing.gi, editing.ii);
          setEditing(null);
        },
      }}
    >
      {editing && editItem ? (
        <>
          <TextInput
            label="Alt — describe the image (≠ caption)"
            value={editItem.alt}
            onChange={(v) => patchItem(editing.gi, editing.ii, { alt: v })}
            error={editAltError}
          />
          {/* Caption/Keywords/Link/Credit are editorial fields a logo mark doesn't carry
              (John, 2026-08-17: "no links, read only") — the renderer never shows them
              for a logos gallery regardless of what's stored, so hiding the inputs here
              keeps the editor honest about what this image actually does on the page. */}
          {editIsLogos ? null : (
            <>
              <Textarea
                id="gallery-item-caption"
                label="Caption — overlay text shown on the image"
                value={editItem.caption}
                onChange={(v) => patchItem(editing.gi, editing.ii, { caption: v })}
                rows={3}
              />
              <TextInput
                label="Keywords (comma-separated)"
                placeholder="Summit 2025, sourcing panel, Sarasota"
                value={editItem.keywords.join(", ")}
                onChange={(v) =>
                  patchItem(editing.gi, editing.ii, {
                    keywords: v
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
              <TextInput
                label="Link"
                placeholder="/products/… or https://…"
                value={editItem.href}
                onChange={(v) => patchItem(editing.gi, editing.ii, { href: v })}
              />
              <TextInput
                label="Credit"
                value={editItem.credit}
                onChange={(v) => patchItem(editing.gi, editing.ii, { credit: v })}
              />
            </>
          )}
        </>
      ) : null}
    </ItemPanel>
  );

  // TABLE presentation (ADR-0105, Content → Galleries): the site registry as a list like its
  // Content siblings — the Table primitive's count, search and "+Gallery", each row led by its
  // cover (the first image), its layout and image count, delete in its own column. A row opens
  // IN PLACE (the Table's one-at-a-time expansion, ADR-0031's compose-surface exception): the
  // detail is a field set plus an image grid, too wide for a SidePanel.
  if (presentation === "table") {
    const atCap = galleries.items.length >= maxRows;
    const toggleRow = (gi: number) =>
      setOpenRow((cur) => (cur === gi ? null : gi));
    const layoutLabel = (g: GalleryRow) =>
      LAYOUT_SEGMENTS.find((o) => o.value === (g.layout ?? "slide"))?.label ??
      g.layout ??
      "";
    const columns: TableColumn<{ g: GalleryRow; gi: number }>[] = [
      {
        key: "title",
        header: "Title",
        sortable: true,
        width: "270px",
        accessor: ({ g, gi }) => displayLabelOf(g, gi),
        cell: ({ g, gi }) => (
          <span>
            <ListThumb mediaId={coverOf(g)?.media_id} />
            <span className="tlr-page-title">{displayLabelOf(g, gi)}</span>
          </span>
        ),
      },
      {
        key: "actions",
        header: "",
        cell: ({ g, gi }) => (
          <div className="tlr-admin-row-actions">
            <Button
              variant="text"
              onClick={() => toggleRow(gi)}
              aria-expanded={openRow === gi}
              aria-controls={openRow === gi ? `gallery-body-${gi}` : undefined}
              aria-label={`${openRow === gi ? "Close" : "Edit"} ${displayLabelOf(g, gi)}`}
            >
              {openRow === gi ? "Close" : "Edit"}
            </Button>
          </div>
        ),
      },
      {
        key: "name",
        header: "Name",
        sortable: true,
        accessor: ({ g }) => g.name ?? "",
        cell: ({ g }) => ((g.name ?? "").trim() ? <code>{g.name}</code> : null),
      },
      {
        key: "layout",
        header: "Layout",
        sortable: true,
        accessor: ({ g }) => layoutLabel(g),
        cell: ({ g }) => <Badge status="neutral">{layoutLabel(g)}</Badge>,
      },
      {
        key: "count",
        header: "Images",
        sortable: true,
        align: "center",
        accessor: ({ g }) => (g.items ?? []).length,
        cell: ({ g }) => (
          <span className="tlr-table-count">{(g.items ?? []).length}</span>
        ),
      },
      {
        key: "delete",
        header: "",
        cell: ({ g, gi }) => (
          <DeleteButton
            label={`Remove gallery ${displayLabelOf(g, gi)}`}
            onClick={() => {
              setOpenRow(null);
              galleries.remove(gi);
            }}
          />
        ),
      },
    ];
    return (
      <>
        <Table
          columns={columns}
          rows={shownGalleries}
          rowKey={({ gi }) => String(gi)}
          searchable
          countUnit={{ one: "gallery", other: "galleries" }}
          emptyMessage="No galleries yet."
          onRowActivate={({ gi }) => toggleRow(gi)}
          expandedContent={({ g, gi }) => renderBody(g, gi)}
          expandedKey={openRow === null ? null : String(openRow)}
          addLabel="Gallery"
          onAdd={() => {
            setOpenRow(galleries.items.length);
            addGallery();
          }}
          addDisabled={atCap}
          addDisabledTitle={`Maximum of ${maxRows} galleries.`}
        />
        {editPanel}
      </>
    );
  }

  return (
    <>
      {/* Sticky "+Gallery" header (utility, link-blue) — pins to the top of the scrolling
          Galleries pane; it adds a gallery (John, 2026-07-09). Helper text removed. */}
      <header className="tlr-media-panel-header">
        <h3 className="tlr-media-panel-title">Galleries</h3>
        {pagePlacement ? (
          <Segmented
            label="Show"
            hideLabel
            options={galleryFilterOptions}
            value={galleryFilter}
            onChange={setGalleryFilter}
          />
        ) : null}
        <button
          type="button"
          className="tlr-media-panel-add"
          onClick={addGallery}
          disabled={galleries.items.length >= maxRows}
        >
          +Gallery
        </button>
      </header>
      <div className="tlr-media-panel-body">
        {galleries.items.length === 0 ? (
          <div className="tlr-media-empty">
            <p>No galleries yet.</p>
            <button
              type="button"
              className="tlr-media-panel-add"
              onClick={addGallery}
            >
              Add your first gallery
            </button>
          </div>
        ) : shownGalleries.length === 0 ? (
          <div className="tlr-media-empty">
            <p>No galleries on this page yet.</p>
            <button
              type="button"
              className="tlr-media-panel-add"
              onClick={() => setGalleryFilter("all")}
            >
              Show all galleries
            </button>
          </div>
        ) : (
          <div className="tlr-admin-gallery-overview">
            {shownGalleries.map(({ g, gi }) => {
              const items = g.items ?? [];
              const open = !collapsed.has(gi);
              const bodyId = `gallery-body-${gi}`;
              const displayLabel = displayLabelOf(g, gi);

              // Each gallery is a ROW that LEADS with its cover — the first placed image, cropped
              // 4:3 exactly as the published gallery shows it, sized to read clearly (John,
              // 2026-07-10) — then the name, the count stat, and the disclosure arrow. Click the
              // row: the arrow branded-rotates (down→up) and the box EXPANDS in place to the full
              // detail below. Each row/box caps at 650px so the panel reads at a comfortable measure.
              const cover = coverOf(g);

              return (
                <div className="tlr-admin-gallery" key={gi}>
                  {/* The collapsed head IS the reusable GallerySummary primitive (John, 2026-07-10):
                cover · name+caret · count+layout-badge · remove. Click → branded rotate + the
                box expands in place to the full detail below. */}
                  <GallerySummary
                    coverMediaId={cover?.media_id ?? null}
                    title={displayLabel}
                    count={items.length}
                    layout={g.layout ?? "slide"}
                    open={open}
                    onToggle={() => toggle(gi)}
                    bodyId={bodyId}
                    onRemove={() => galleries.remove(gi)}
                  />

                  {open ? renderBody(g, gi) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {editPanel}
    </>
  );
}
