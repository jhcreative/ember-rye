import { useEffect, useRef, useState } from "react";

import {
  Badge,
  Button,
  NumberInput,
  Pointer,
  Segmented,
  Select,
  SidePanel,
  Stack,
  Table,
  TextInput,
  type SegmentedOption,
  type SelectOption,
  type TableColumn,
  DeleteButton,
} from "./primitives";
import { FeedComposer } from "./feeds/FeedComposer";
import { FeedFileImport } from "./feeds/FeedFileImport";
import {
  ReviewsEditor,
  REVIEWS_IMPORT_HINT,
} from "./feeds/ReviewsEditor";
import {
  CustomFeedEditor,
  CUSTOM_IMPORT_HINT,
} from "./feeds/CustomFeedEditor";
import { PendingReviews } from "./feeds/PendingReviews";
import { slugify } from "../lib/slugify";
import type { components } from "../lib/api/types.gen";
import {
  MAX_FEED_ROWS,
  blankFeedRow,
  seedFeedRow,
  type FeedKind,
  type FeedRecord,
  type FeedRow,
  type FeedType,
} from "../routes/workbench.$slug";
import type { FieldArrayBinding, UseForm } from "./forms/useForm";
import s from "./feeds/FeedsTab.module.scss";
import { workbenchFetch } from "../lib/session-expired";
import { registryNewestFirst, stampNew } from "../lib/registry-order";

// FeedsEditor (BIND-01, 2026-08-17) — extracted from the page editor's Feeds tab
// (workbench.$slug.feeds.tsx) so the SAME editor serves both a page's own `feeds` field
// array and the site-level registry's, mirroring GalleriesEditor's generalization. Nothing
// in this component's logic changed in the extraction (PP-8) — only its data source moved
// from `useOutletContext` to an explicit `form` prop, generic over any host form that
// carries a `feeds: FeedRow[]` array.
//
// Feeds tab — feed SOURCES on the shared Table primitive (EDT-01 / ADR-0031). FEEDS-03b,
// revised: a feed has a DATA SOURCE (where items come from) and, for a Static source, a
// DISPLAY FORMAT (how they render). Both are our Segmented toggle, not radios — and both are
// extensible (API source; Events format).
//
//   Data Source:    RSS | Static | Module [ + API later ]
//   Display Format: Reviews | Custom              [ + Events… later ]  (Static only)
//
// Reviews is the one bespoke format (import + card). EVERY other case — RSS, Static/
// Custom, Module — is read into the handlebars composer we already built.

type FeedTableRow = { feed: FeedRow; index: number };
type ModuleFeedSource = components["schemas"]["ModuleFeedSource"];
type ModuleFeedScope = components["schemas"]["ModuleFeedScope"];
type ReviewSubmission = components["schemas"]["ReviewSubmissionRead"];
type ReviewSubmissionList = components["schemas"]["ReviewSubmissionList"];

// The one thing this editor requires of its host form — a `feeds` field array. Both the page
// editor's `EditorForm` and BIND-01's site-level feeds form satisfy this structurally.
interface FeedHostForm {
  feeds: FeedRow[];
}

interface FeedsEditorProps<T extends FeedHostForm> {
  form: UseForm<T>;
  /** The per-host feed cap. Defaults to the page cap (MAX_FEED_ROWS); the site-level
   *  registry passes its own, looser cap (MAX_SITE_FEEDS, schemas/site_settings.py) since
   *  it's shared across every page. */
  maxRows?: number;
}

// Data Source options — extensible. Module (FEEDS-03d) is LIVE, but honest-empty: it is
// enabled only when an installed module actually declares feeds (GET /module-sources);
// otherwise it renders disabled. API is the keyed-integrations seam later.
function sourceKinds(hasModuleFeeds: boolean): SegmentedOption<FeedKind>[] {
  return [
    { value: "rss", label: "RSS" },
    { value: "static", label: "Static" },
    // Disabled when no installed module offers feeds — the disabled state alone
    // carries the honest-empty, no sub-label (John, 2026-07-12).
    { value: "module", label: "Module", disabled: !hasModuleFeeds },
  ];
}

// Display Format options (Static only) — extensible. Reviews is the first first-class
// format; Custom is the handlebars catch-all. Events/Testimonials add here.
const DISPLAY_FORMATS: SegmentedOption<FeedType>[] = [
  { value: "reviews", label: "Reviews" },
  { value: "events", label: "Events" },
  { value: "custom", label: "Custom" },
];

// A feed is COMPLETE (usable + saveable) once it has what its kind needs: an rss feed a
// name + url; a static feed a name + records. An incomplete feed is never saved (dropped at
// the save boundary) — so the panel's Done stays disabled until it's complete, and an
// incomplete NEW feed is discarded on close rather than lingering as a ghost row that would
// silently vanish on the next save (John, 2026-07-11: don't "save" a static feed pre-upload).
function isFeedComplete(f: FeedRow): boolean {
  if (f.kind === "static")
    return f.name.trim().length > 0 && f.records.length > 0;
  if (f.kind === "module")
    return (
      f.name.trim().length > 0 &&
      f.module_key.length > 0 &&
      f.feed_ref.length > 0
    );
  return f.name.trim().length > 0 && f.url.trim().length > 0;
}

export function FeedsEditor<T extends FeedHostForm>({
  form,
  maxRows = MAX_FEED_ROWS,
}: FeedsEditorProps<T>) {
  // `fieldArray`'s conditional return type doesn't resolve through a generic,
  // unconcretized `T` — the same reason `useForm.ts`'s own implementation casts its return
  // at the identical boundary (see GalleriesEditor's matching comment). `FeedHostForm`
  // already guarantees `T["feeds"]` is `FeedRow[]` for every valid instantiation.
  const feeds = form.fieldArray("feeds") as unknown as FieldArrayBinding<FeedRow>;
  // Which feed's editor is open in the right-hand panel. Replaces the in-table row
  // expansion (John, 2026-08-10) — a Monaco HTML editor, a Monaco CSS editor and a live
  // preview never fitted a table row, and pushing the rows below out of view to make space
  // cost the author the very list they were choosing from.
  const [composeFeed, setComposeFeed] = useState<number | null>(null);
  const [editFeed, setEditFeed] = useState<number | null>(null);
  // Whether the open panel is for a just-added feed ("New Feed") vs an Edit click.
  const [isNew, setIsNew] = useState(false);
  // D-05 — the Reference (ID) is the `{{#feed.NAME}}` token. It auto-derives from the
  // Display Title only while it's a NEW feed AND the author hasn't hand-edited it; once
  // they touch it, syncing stops so a later title edit never silently rewrites an
  // established token. Reset each time a different panel opens.
  const refTouched = useRef(false);
  useEffect(() => {
    refTouched.current = false;
  }, [editFeed]);
  // The feeds installed modules declare (FEEDS-03d). Empty ⇒ the Module source is
  // honest-empty (disabled with a reason). Fetched once — build-time manifest, admin-only.
  const [moduleSources, setModuleSources] = useState<ModuleFeedSource[]>([]);

  useEffect(() => {
    let alive = true;
    void workbenchFetch("/api/feeds/module-sources", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        if (alive) setModuleSources(data as ModuleFeedSource[]);
      })
      .catch(() => {
        /* honest-empty on any failure — the Module option simply stays disabled. */
      });
    return () => {
      alive = false;
    };
  }, []);

  const hasModuleFeeds = moduleSources.length > 0;
  const atCap = feeds.items.length >= maxRows;

  // ECOM-REV-01 §5 — the review queue: what visitors left through "Add your review" that
  // nobody has read. One call gives the per-feed counts (the **Pending (n)** badge on a
  // reviews feed's row) and the items (the list in the row's panel). Fetched on mount and
  // again after every decision; honest-empty on any failure (no badge, no list — the
  // editor still works, the queue is just not shown).
  const [pending, setPending] = useState<ReviewSubmissionList>({
    items: [],
    pending_by_feed: {},
  });
  const [pendingTick, setPendingTick] = useState(0);
  useEffect(() => {
    let alive = true;
    void workbenchFetch("/api/feeds/reviews/submissions", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (alive && data) setPending(data as ReviewSubmissionList);
      })
      .catch(() => {
        /* honest-empty — see above. */
      });
    return () => {
      alive = false;
    };
  }, [pendingTick]);
  const pendingFor = (name: string): ReviewSubmission[] =>
    pending.items.filter((r) => r.feed_name === name && r.status === "pending");

  const closePanel = () => {
    // Discard an incomplete NEW feed on close — you never finished adding it, so it should
    // not linger in the table as an unsaveable ghost (the case where +Feed → Static → close
    // left a "Reviews · 0" row behind).
    if (isNew && editFeed !== null) {
      const f = feeds.items[editFeed] as FeedRow | undefined;
      if (f && !isFeedComplete(f)) {
        feeds.remove(editFeed);
        setComposeFeed(null);
        setEditFeed(null);
        setIsNew(false);
        return;
      }
    }
    setEditFeed(null);
    setIsNew(false);
  };

  const removeFeed = (index: number) => {
    feeds.remove(index);
    setComposeFeed(null);
    setEditFeed(null);
    setIsNew(false);
  };

  // Add a blank RSS feed and open its panel as "New Feed" — the author names it and
  // picks its Data Source there.
  const addFeed = () => {
    const newIndex = feeds.items.length;
    feeds.add(stampNew(blankFeedRow("rss")));
    setEditFeed(newIndex);
    setIsNew(true);
  };

  const openEdit = (index: number) => {
    setComposeFeed(null);
    setEditFeed(index);
    setIsNew(false);
  };

  // Newest first (BACKLOG-0301): the Table's unsorted state, so a column sort still overrides.
  // `index` stays the array index every edit binds to.
  const rows: FeedTableRow[] = registryNewestFirst(
    feeds.items.map((feed, index) => ({ feed: feed as FeedRow, index })),
    (r) => r.feed.created_at,
  );
  const label = (r: FeedTableRow) => r.feed.name || `Feed ${r.index + 1}`;
  // The Source column reads the DATA SOURCE toggle value (RSS / Static / Module / API),
  // not the display format (John, 2026-07-11).
  const sourceLabel = (f: FeedRow) =>
    f.kind === "static" ? "Static" : f.kind === "module" ? "Module" : "RSS";

  // Whether this feed has an item format the AUTHOR owns.
  //
  // A MODULE feed does not. Its items come from a module we wrote, in a shape we defined,
  // and Tailor renders them with the card it ships (the open-record card). There is nothing
  // for an author to template, so there is no arrow, no click, and no panel — offering one
  // would be offering control over a format they do not own and cannot change (John,
  // 2026-08-10). An author deals with foreign formats — RSS from someone else's site — and
  // with their own uploaded records; not with ours.
  //
  // This is the single gate: the arrow renders only when it is true, so a module feed has no
  // way to reach the panel at all rather than reaching a panel that then refuses.
  const composable = (f: FeedRow) => f.kind !== "module";

  // The feed's editor content, by kind. Extracted from the table's `expandedContent`
  // render-prop when the editor moved into the SidePanel — same content, new host.
  function renderFeedEditor(r: FeedTableRow) {
    const feed = feeds.items[r.index] as FeedRow;
    const nameField = feeds.field(r.index, "name");
    if (feed.kind === "static" && feed.feed_type === "reviews") {
      const recordsField = feeds.field(r.index, "records");
      return (
        <ReviewsEditor
          records={(recordsField.value as FeedRecord[]) ?? []}
          onRecords={(rows) => recordsField.onChange(rows)}
        />
      );
    }
    if (feed.kind === "static") {
      // Static / Custom — a generic row editor feeds the handlebars composer.
      const recordsField = feeds.field(r.index, "records");
      const itemHtml = feeds.field(r.index, "item_html");
      const itemCss = feeds.field(r.index, "item_css");
      return (
        <CustomFeedEditor
          feedName={String(nameField.value ?? "")}
          records={(recordsField.value as FeedRecord[]) ?? []}
          onRecords={(rows) => recordsField.onChange(rows)}
          itemHtml={String(itemHtml.value ?? "")}
          onItemHtml={(v) => itemHtml.onChange(v)}
          itemCss={String(itemCss.value ?? "")}
          onItemCss={(v) => itemCss.onChange(v)}
        />
      );
    }
    // RSS → the handlebars composer. A MODULE feed never reaches here (John, 2026-08-10:
    // "Module feeds DONT GET SIDE PANEL! or arrow UI or click — we determine their format.
    // users only have to deal with RSS feeds from other sources"), and `composable()` below
    // is what stops it: there is no control that opens this panel for one.
    const itemHtml = feeds.field(r.index, "item_html");
    const itemCss = feeds.field(r.index, "item_css");
    const urlField = feeds.field(r.index, "url");
    return (
      <FeedComposer
        feedName={String(nameField.value ?? "")}
        url={String(urlField.value ?? "")}
        itemHtml={String(itemHtml.value ?? "")}
        onItemHtml={(v) => itemHtml.onChange(v)}
        itemCss={String(itemCss.value ?? "")}
        onItemCss={(v) => itemCss.onChange(v)}
      />
    );
  }

  const columns: TableColumn<FeedTableRow>[] = [
    {
      key: "name",
      header: "Name",
      accessor: (r) => label(r),
      // The slug name + the control that opens this feed's editor.
      //
      // It used to expand a row INSIDE the table (John, 2026-07-11: down when collapsed, up
      // when expanded). It now opens a right-hand SidePanel (John, 2026-08-10), so the
      // Pointer turns RIGHT — the direction the thing it opens arrives from. That is the
      // ADR-0019 contract working as intended: one primitive, rotated, host owns the
      // semantics. Nothing morphs.
      //
      // `aria-expanded` is gone with the disclosure it described. A control that opens a
      // dialog is not an expander, and saying so would be a lie to a screen reader that
      // would then wait for in-place content that never appears.
      //
      // ABSENT for a module feed — not disabled. A disabled control says "you could do this,
      // but not now"; the truth is that there is nothing here to compose, ever, because the
      // format is ours. Nothing is rendered in its place: no arrow, and the row reads as a
      // name, which is all a module feed asks the author to think about.
      cell: (r) => (
        <span className={s.nameCell}>
          <span className={s.nameText}>{label(r)}</span>
          {composable(r.feed) ? (
            <button
              type="button"
              className={s.expandArrow}
              aria-haspopup="dialog"
              aria-label={`Compose ${label(r)}`}
              onClick={() => {
                setEditFeed(null);
                setComposeFeed(r.index);
              }}
            >
              <Pointer direction="right" />
            </button>
          ) : null}
        </span>
      ),
    },
    {
      key: "title",
      header: "Display Title",
      accessor: (r) => r.feed.title,
      cell: (r) =>
        r.feed.title ? (
          <span className="tlr-page-title">{r.feed.title}</span>
        ) : (
          <span className="tlr-admin-hint">—</span>
        ),
    },
    {
      key: "actions",
      header: "",
      cell: (r) => (
        <div className="tlr-admin-row-actions">
          <Button variant="text" onClick={() => openEdit(r.index)}>
            Edit
          </Button>
        </div>
      ),
    },
    {
      key: "pending",
      header: "Pending",
      align: "center",
      // ECOM-REV-01 — submissions waiting for a human, on a reviews feed. "—" when none:
      // a zero would read as a status; the absence of a queue is not one.
      accessor: (r) => pending.pending_by_feed?.[r.feed.name] ?? 0,
      cell: (r) => {
        const n = pending.pending_by_feed?.[r.feed.name] ?? 0;
        return n > 0 ? (
          <Badge status="amber">{n}</Badge>
        ) : (
          <span className="tlr-admin-hint">—</span>
        );
      },
    },
    {
      key: "source",
      header: "Source",
      // The Data Source toggle value, rendered as our status badge (John, 2026-07-11).
      accessor: (r) => sourceLabel(r.feed),
      cell: (r) => <Badge status="neutral">{sourceLabel(r.feed)}</Badge>,
    },
    {
      key: "items",
      header: "Items",
      align: "center",
      // ITEMS = how many records the feed actually holds (static). RSS fetches at runtime.
      accessor: (r) => (r.feed.kind === "static" ? r.feed.records.length : 0),
      cell: (r) =>
        r.feed.kind === "static" ? (
          <span className="tlr-table-count">{r.feed.records.length}</span>
        ) : (
          <span className="tlr-admin-hint">—</span>
        ),
    },
    {
      key: "show",
      header: "Show",
      align: "center",
      // SHOW = the display window (how many to render at once).
      accessor: (r) => r.feed.count,
      cell: (r) => <span className="tlr-table-count">{r.feed.count}</span>,
    },
    {
      key: "remove",
      header: "",
      cell: (r) => (
        <DeleteButton
          label={`Remove ${label(r)}`}
          onClick={() => removeFeed(r.index)}
        />
      ),
    },
  ];

  const editing =
    editFeed !== null
      ? (feeds.items[editFeed] as FeedRow | undefined)
      : undefined;
  const countField = editFeed !== null ? feeds.field(editFeed, "count") : null;
  const kindField = editFeed !== null ? feeds.field(editFeed, "kind") : null;
  const feedTypeField =
    editFeed !== null ? feeds.field(editFeed, "feed_type") : null;
  const moduleKeyField =
    editFeed !== null ? feeds.field(editFeed, "module_key") : null;
  const feedRefField =
    editFeed !== null ? feeds.field(editFeed, "feed_ref") : null;
  const scopeField = editFeed !== null ? feeds.field(editFeed, "scope") : null;

  // The narrowings the chosen module feed offers RIGHT NOW. Runtime data, not a manifest:
  // which regions and services exist depends on who has been added, so this is fetched per
  // (module, feed) rather than read from the build-time sources list.
  // Keyed on the MODULE alone, not (module, feed) — the narrowings ARE the feed options
  // now (ADR-0081 §8), so they have to be in hand before a feed is chosen. Keying on the
  // feed is what made the list stay empty until a feed_ref had already been saved.
  const [scopesByFeed, setScopesByFeed] = useState<
    Record<string, ModuleFeedScope[]>
  >({});
  const editingModuleKey = editing?.kind === "module" ? editing.module_key : "";
  useEffect(() => {
    const declared =
      moduleSources.find((m) => m.module_key === editingModuleKey)?.feeds ?? [];
    if (!editingModuleKey || declared.length === 0) {
      setScopesByFeed({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        declared.map(async (f) => {
          try {
            const res = await workbenchFetch(
              `/api/feeds/module-scopes?module_key=${encodeURIComponent(editingModuleKey)}` +
                `&feed_ref=${encodeURIComponent(f.ref)}`,
              { credentials: "include" },
            );
            // A failure leaves that feed with its "All …" entry and nothing else — the feed
            // still works unscoped, which is the honest degradation. Never invent options.
            return [
              f.ref,
              res.ok ? ((await res.json()) as ModuleFeedScope[]) : [],
            ] as const;
          } catch {
            return [f.ref, [] as ModuleFeedScope[]] as const;
          }
        }),
      );
      if (!cancelled) setScopesByFeed(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
    };
  }, [editingModuleKey, moduleSources]);

  // Module picker options (FEEDS-03d): the installed modules, then the feeds the
  // chosen module declares. Picking a module clears any feed_ref from another module.
  const moduleOptions: SelectOption[] = moduleSources.map((m) => ({
    value: m.module_key,
    label: m.module_label,
  }));
  const selectedModule = moduleSources.find(
    (m) => m.module_key === editing?.module_key,
  );
  // ONE question, not two (ADR-0081 §8): each declared feed contributes its "All …" entry
  // followed by the narrowings it offers. The composite value is a CONTROL-level encoding
  // only — split on change back into the two wire fields, which stay separate because that
  // separation is the security property (§1). `|` is safe as a separator: it is outside both
  // MODULE_FEED_REF_REGEX and MODULE_FEED_SCOPE_REGEX, so neither half can contain one.
  const feedRefOptions: SelectOption[] = (selectedModule?.feeds ?? []).flatMap(
    (f) => [
      { value: f.ref, label: f.label },
      ...(scopesByFeed[f.ref] ?? []).map((s) => ({
        value: `${f.ref}|${s.value}`,
        label: s.group ? `${s.group}: ${s.label}` : s.label,
      })),
    ],
  );

  // The panel's REQUIRED upload seeds a static feed's records (John, 2026-07-11): a feed is
  // only usable/saveable once it has records, so the data comes in here. The records are
  // appended; the envelope is taken WHEN THE IMPORT RETURNS ONE (a Google Places JSON export
  // carries its declared aggregate + provenance) and left alone when it does not (a flat CSV
  // appended to a Google-export feed keeps the envelope it already has) — BACKLOG-0173. The
  // author never hand-edits it (too brittle, John 2026-07-11); it is the importer's word.
  const handlePanelImport = (
    data: components["schemas"]["FeedImportResult"],
  ) => {
    if (editFeed === null) return;
    const recordsField = feeds.field(editFeed, "records");
    const cur = (recordsField.value as FeedRecord[]) ?? [];
    recordsField.onChange([...cur, ...((data.records ?? []) as FeedRecord[])]);
    if (data.meta) feeds.field(editFeed, "meta").onChange(data.meta);
  };

  return (
    <>
      <Table
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.index)}
        searchable
        countUnit="feed"
        emptyMessage="No feeds yet."
        addLabel="Feed"
        onAdd={addFeed}
        addDisabled={atCap}
        addDisabledTitle={`Maximum of ${maxRows} feeds.`}
      />

      {/* Panel header names the gesture: "New Feed" when opened via +Feed, "Edit Feed"
          on an Edit click (ADR-0031 — a generic header, never the row's data). */}
      {/* The COMPOSE panel — the HTML / CSS / preview workspace, sliding in from the right
          (John, 2026-08-10). `xwide` because it is a multi-column workspace, the same class
          of surface as the Providers edit form: two Monaco editors and a live preview.

          Separate from the Edit panel above rather than a tab inside it, because the two
          answer different questions and are reached at different moments — Edit is "what IS
          this feed" (name, source, how many), Compose is "how does one ITEM look". Merging
          them would put a Monaco editor in front of an author who only came to rename a
          feed. Only one is ever open: opening either sets the other's index to null. */}
      <SidePanel
        // Guarded on the FEED, not just on the index. The arrow is the only way in today,
        // but an index can outlive the row it pointed at — change a feed's source to Module
        // while its panel is open and this closes rather than showing a composer for a
        // format the author does not own.
        open={
          composeFeed !== null &&
          !!feeds.items[composeFeed] &&
          composable(feeds.items[composeFeed] as FeedRow)
        }
        onClose={() => setComposeFeed(null)}
        title={
          composeFeed !== null
            ? (feeds.items[composeFeed] as FeedRow | undefined)?.name || "Feed"
            : "Feed"
        }
        titleTransform="none"
        xwide
      >
        {composeFeed !== null && feeds.items[composeFeed]
          ? renderFeedEditor({
              feed: feeds.items[composeFeed] as FeedRow,
              index: composeFeed,
            })
          : null}
      </SidePanel>

      <SidePanel
        open={editFeed !== null}
        onClose={closePanel}
        title={isNew ? "New Feed" : "Edit Feed"}
      >
        {editFeed !== null && editing ? (
          <Stack gap="wide">
            {/* Data Source — our Segmented toggle, extensible (API lands later). */}
            <div className="tlr-admin-field-stack">
              <span className={s.fieldCaption}>Data Source</span>
              <Segmented
                label="Data Source"
                hideLabel
                options={sourceKinds(hasModuleFeeds)}
                value={(kindField?.value as FeedKind) ?? "rss"}
                onChange={(v) => kindField?.onChange(v as FeedKind)}
              />
            </div>

            {/* Display Format — Static only. Extensible (Events/Testimonials add here). */}
            {editing.kind === "static" ? (
              <div className="tlr-admin-field-stack">
                <span className={s.fieldCaption}>Display Format</span>
                <Segmented
                  label="Display Format"
                  hideLabel
                  options={DISPLAY_FORMATS}
                  value={(feedTypeField?.value as FeedType) ?? "reviews"}
                  onChange={(v) => feedTypeField?.onChange(v as FeedType)}
                />
              </div>
            ) : null}

            {/* Display Title is the primary input; the Reference (ID) — the
                `{{#feed.NAME}}` token — auto-derives from it (D-05). See refTouched. */}
            <TextInput
              {...feeds.field(editFeed, "title")}
              label="Display Title"
              placeholder="Customer Reviews"
              onChange={(v) => {
                feeds.field(editFeed, "title").onChange(v);
                // slugify("") → "section", so guard empties to keep the Reference blank.
                if (isNew && !refTouched.current) {
                  feeds
                    .field(editFeed, "name")
                    .onChange(v.trim() ? slugify(v) : "");
                }
              }}
            />
            <TextInput
              {...feeds.field(editFeed, "name")}
              label="Reference (ID)"
              placeholder="customer-reviews"
              onChange={(v) => {
                refTouched.current = true;
                feeds.field(editFeed, "name").onChange(v);
              }}
            />

            {editing.kind === "rss" ? (
              <>
                <TextInput
                  label="URL"
                  type="url"
                  {...feeds.field(editFeed, "url")}
                  placeholder="https://…/rss"
                />
                <NumberInput
                  label="Items to show"
                  min={1}
                  max={100}
                  value={Number(countField?.value ?? 5)}
                  onChange={(n) => countField?.onChange(n ?? 5)}
                />
              </>
            ) : editing.kind === "module" ? (
              <>
                {/* Module feed (FEEDS-03d): pick the installed module, then the feed it
                    declares. Items come from the module's provider at render — no URL, no
                    upload. Only reachable when a module actually offers feeds (honest-empty). */}
                <div className="tlr-admin-field-stack">
                  <Select
                    label="Module"
                    options={moduleOptions}
                    placeholder="Choose a module…"
                    value={editing.module_key}
                    onChange={(v) => {
                      moduleKeyField?.onChange(v);
                      // Switching modules invalidates a feed_ref from the previous one —
                      // and the scope, which belonged to that feed.
                      feedRefField?.onChange("");
                      scopeField?.onChange("");
                    }}
                  />
                </div>
                <div className="tlr-admin-field-stack">
                  <Select
                    label="Feed"
                    options={feedRefOptions}
                    placeholder={
                      editing.module_key
                        ? "Choose a feed…"
                        : "Choose a module first"
                    }
                    value={
                      editing.feed_ref
                        ? editing.scope
                          ? `${editing.feed_ref}|${editing.scope}`
                          : editing.feed_ref
                        : ""
                    }
                    onChange={(v) => {
                      // Split the control-level composite back into the two wire fields.
                      // No separator means the unscoped "All …" entry, so scope clears —
                      // carrying a scope across would silently apply a narrowing the
                      // chosen feed never advertised.
                      const sep = v.indexOf("|");
                      feedRefField?.onChange(sep === -1 ? v : v.slice(0, sep));
                      scopeField?.onChange(sep === -1 ? "" : v.slice(sep + 1));
                    }}
                  />
                </div>
                <NumberInput
                  label="Items to show"
                  min={1}
                  max={100}
                  value={Number(countField?.value ?? 5)}
                  onChange={(n) => countField?.onChange(n ?? 5)}
                />
              </>
            ) : (
              <>
                {/* Static feeds are seeded HERE by upload — a feed is only usable once it has
                    records, so we don't defer to Display and never save an empty entry (John,
                    2026-07-11). The Source column updates to the record count on import. */}
                <FeedFileImport
                  // The importer has exactly two normalizers: the canonical `reviews`
                  // envelope, and the generic open-record path. An `events` feed (FEEDS-05)
                  // uses the generic one — its records ARE open records — so it maps to
                  // "custom" here rather than widening the importer with an events
                  // normalizer that does not exist. Display format and import shape are
                  // separate questions and this is where they diverge.
                  feedType={feedTypeField?.value === "reviews" ? "reviews" : "custom"}
                  showTemplate={editing.feed_type === "reviews"}
                  heading={
                    editing.feed_type === "reviews"
                      ? "Import reviews"
                      : "Import data"
                  }
                  hint={
                    editing.feed_type === "reviews"
                      ? REVIEWS_IMPORT_HINT
                      : CUSTOM_IMPORT_HINT
                  }
                  onImported={handlePanelImport}
                />
                <p className="tlr-admin-hint">
                  {editing.records.length > 0
                    ? `${editing.records.length} ${editing.feed_type === "reviews" ? "review" : "record"}${
                        editing.records.length === 1 ? "" : "s"
                      } loaded — open Display on the row to edit.`
                    : "Upload a file to add this feed."}
                </p>
                {editing.feed_type === "reviews" && editFeed !== null ? (
                  <PendingReviews
                    items={pendingFor(editing.name)}
                    onDecided={(out) => {
                      // Re-seed the two fields a decision changes from the binding the server
                      // now holds — an approval appended a record (and moved the declared
                      // summary) server-side, and the autosaving form would otherwise write its
                      // stale copy back over it. Two functional updates, so they compose; the
                      // row's other fields (title, count, composer) keep any local edit.
                      const seeded = seedFeedRow(out.feed);
                      feeds.field(editFeed, "records").onChange(seeded.records);
                      feeds.field(editFeed, "meta").onChange(seeded.meta);
                      setPendingTick((t) => t + 1);
                    }}
                  />
                ) : null}
              </>
            )}

            <p className="tlr-admin-hint">
              Changes save with the page. Publish to make them live.
            </p>
            <div className="tlr-admin-actions">
              {/* Done stays disabled until the feed is complete — a static feed needs an
                  uploaded/entered record, an rss feed a url. You can't finish an unsaveable
                  feed; closing (X) discards an incomplete new one. */}
              <Button onClick={closePanel} disabled={!isFeedComplete(editing)}>
                Done
              </Button>
            </div>
          </Stack>
        ) : null}
      </SidePanel>
    </>
  );
}
