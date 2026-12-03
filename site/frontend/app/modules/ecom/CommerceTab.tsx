// The Commerce editor tab (ECOM-FRESH-M2d) — where an author edits a sellable's
// `sellable_ext` fields. It is ONE MORE EDITOR TAB, not a new editor shell (AC-M2d.00):
// it arrives through the `ModuleEntry.editorTab` seam, is mounted by core's generic
// `x/:tab` route inside the existing tab bar, and follows the FORMS-02 model the rest of
// the editor follows — route-driven tabs, switching tabs saves, per-field errors in the
// field's own UI, and no second global action competing with Publish.
//
// The seam is not new work: `editorTab` + `itemEditor` already existed, declared by Blog,
// and the type's own docstrings use "commerce" and "Product" as their worked examples
// (ADR-0047 §4/§7). Ecom is the module those examples were written for.
//
// SALVAGED from E7's CommerceTab: the load/autosave/error-anchoring machinery below is
// E7's, and it earned its shape (the re-baseline race, the one-attempt-per-body guard,
// the save-on-navigate flush). The FIELD SET is new — ADR-0058's facets are not E7's
// kinds. Three invariants carry most of the weight:
//
//   • FACET-CONDITIONAL UI (AC-M2d.01 / PQ-5). `sellable_kind` is a discriminator and the
//     backend's union is `extra="forbid"`. So the form shows ONLY the selected facet's
//     fields — a service has no inventory input AT ALL, a physical good no bookable. We
//     never render a field the contract will 422 on, and a field that does not apply is
//     ABSENT, not disabled and not blank.
//   • CENTS-SAFE MONEY (AC-M2d.03). The author types "19.99"; the wire carries 1999. The
//     conversion is integer-only (money.ts) — no float round-trip, ever.
//   • THE BACKEND IS THE AUTHORITY (AC-M2d.02). Client validators are a presence/shape
//     mirror for instant feedback; the PUT re-validates independently, and its 422 is
//     surfaced per-field via `form.setError` (anchored under the control, no reflow —
//     PQ-12), never as a bare toast.
import { useCallback, useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router";

import { useForm, type Validators } from "../../components/forms/useForm";
import { Cluster } from "../../components/primitives/Cluster";
import { FieldError } from "../../components/primitives/FieldError";
import { NumberInput } from "../../components/primitives/NumberInput";
import { Select, type SelectOption } from "../../components/primitives/Select";
import { Stack } from "../../components/primitives/Stack";
import { StatesSelect } from "../../components/primitives/StatesSelect";
import { Label } from "../../components/primitives/Label";
import { TextInput } from "../../components/primitives/TextInput";
import { Value } from "../../components/primitives/Value";
import { useToast } from "../../components/primitives/Toast";
import type { EditorOutletContext } from "../../routes/workbench.$slug";
import type { ModuleEditorTab } from "../types";
import {
  ECOM_PILLAR_SLUG,
  fetchSellableForEditor,
  fetchSellableRows,
  DRAFT_KEYS,
  putSellable,
  type SellableListRow,
  type SellableRead,
} from "./ecom-api";
import { sessionIsExpired, workbenchFetch } from "../../lib/session-expired";
import {
  toWrite,
  type Bookable,
  type CommerceForm,
  type SellableKind,
} from "./commerce-form";
import { instantToZonedInput, zonedInputToInstant } from "./event-time";
import { centsToInput, inputToCents } from "./money";
import { VariantsEditor } from "./VariantsEditor";
import styles from "./CommerceTab.module.scss";

const KIND_OPTIONS: SelectOption[] = [
  { label: "Physical good", value: "physical_good" },
  { label: "Service", value: "service" },
  { label: "Event", value: "event" },
];

const CURRENCY_OPTIONS: SelectOption[] = [
  { label: "USD — US dollar", value: "USD" },
  { label: "CAD — Canadian dollar", value: "CAD" },
  { label: "EUR — Euro", value: "EUR" },
  { label: "GBP — Pound sterling", value: "GBP" },
  { label: "AUD — Australian dollar", value: "AUD" },
];

// The author sets the RAW SIGNAL, never a display string. "In stock" is DERIVED (the
// offer rail, the schema.org token); what is authored is whether the service is offered.
const BOOKABLE_OPTIONS: SelectOption[] = [
  { label: "Offered", value: "offered" },
  { label: "Paused", value: "paused" },
];

const BLANK: CommerceForm = {
  sellable_kind: "physical_good",
  brand: "",
  addon_page_id: "",
  gallery_name: "",
  price: "",
  currency: "USD",
  inventory_units: null,
  sku: "",
  gtin: "",
  bookable: "",
  capacity: null,
  starts_at: "",
  ends_at: "",
  event_state: "",
};

/** Seed the form from the read shape. Facet-conditional fields the read does not carry
 *  (a service has no `inventory_units` at all) stay at their blank value. */
function seedForm(read: SellableRead | null): CommerceForm {
  if (!read) return BLANK;
  const base: CommerceForm = {
    ...BLANK,
    sellable_kind: read.sellable_kind,
    brand: read.brand ?? "",
    addon_page_id: read.addon_page_id ?? "",
    gallery_name: read.gallery_name ?? "",
    price: centsToInput(read.price_cents),
    currency: read.currency,
  };
  if (read.sellable_kind === "physical_good") {
    return {
      ...base,
      inventory_units: read.inventory_units,
      sku: read.sku ?? "",
      gtin: read.gtin ?? "",
    };
  }
  if (read.sellable_kind === "event") {
    return {
      ...base,
      capacity: read.capacity,
      starts_at: instantToZonedInput(read.starts_at, siteZone),
      ends_at: read.ends_at ? instantToZonedInput(read.ends_at, siteZone) : "",
      event_state: read.event_state ?? "",
    };
  }
  return { ...base, bookable: read.bookable };
}

// The site's zone, resolved once per editor mount. Module-scope because the validators
// below are module-scope (useForm memoizes on their identity) and they must judge a
// `datetime-local` against the SAME clock the save boundary uses. Null until loaded and
// when unconfigured — both mean "fall back to the browser's clock", which the field hint
// then says out loud rather than claiming a site clock it cannot honour.
let siteZone: string | null = null;

async function loadSiteZone(): Promise<string | null> {
  try {
    const res = await workbenchFetch("/api/site-settings", {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { site_timezone?: string | null };
    return body.site_timezone?.trim() || null;
  } catch {
    return null;
  }
}

// Client-mirror validators — presence + shape only, for instant feedback. The two
// facet-required fields are validated CONDITIONALLY: a blank `inventory_units` is an error
// for a physical good and simply not a field for a service, which is the same rule the
// backend's union expresses. Declared at module scope so its identity is stable across
// renders (useForm memoizes on it).
const VALIDATORS: Validators<CommerceForm> = {
  price: (value) =>
    inputToCents(value) === null ? "Enter a price like 19.99." : undefined,
  currency: (value) => (value.length === 3 ? undefined : "Choose a currency."),
  inventory_units: (value, all) =>
    all.sellable_kind === "physical_good" && (value === null || value < 0)
      ? "Enter the number of units on hand (0 or more)."
      : undefined,
  bookable: (value, all) =>
    all.sellable_kind === "service" && value === ""
      ? "Choose whether this service is currently offered."
      : undefined,
  capacity: (value, all) =>
    all.sellable_kind === "event" && (value === null || value < 0)
      ? "Enter how many seats this event has (0 or more)."
      : undefined,
  starts_at: (value, all) =>
    all.sellable_kind === "event" &&
    zonedInputToInstant(value, siteZone) === null
      ? "Enter the date and time this event starts."
      : undefined,
  ends_at: (value, all) => {
    if (all.sellable_kind !== "event" || value.trim() === "") return undefined;
    const end = zonedInputToInstant(value, siteZone);
    const start = zonedInputToInstant(all.starts_at, siteZone);
    if (end === null)
      return "Enter a valid end date and time, or leave it blank.";
    if (start !== null && end <= start)
      return "The end must be after the start.";
    return undefined;
  },
};

// The backend field a 422 names → the form field that hosts its message. Most are
// identical; `price_cents` is the one that differs, because the author edits a display
// string, not the integer.
const FIELD_FOR_BACKEND: Record<string, keyof CommerceForm> = {
  sellable_kind: "sellable_kind",
  brand: "brand",
  gallery_name: "gallery_name",
  addon_page_id: "addon_page_id",
  price_cents: "price",
  currency: "currency",
  inventory_units: "inventory_units",
  sku: "sku",
  gtin: "gtin",
  bookable: "bookable",
  capacity: "capacity",
  event_state: "event_state",
  starts_at: "starts_at",
  ends_at: "ends_at",
};

// ---- The tab: load, then mount the form -------------------------------------------

type LoadState =
  | { phase: "loading" }
  | { phase: "ready"; read: SellableRead | null }
  | { phase: "error" };

export function CommerceTab() {
  const { page } = useOutletContext<EditorOutletContext>();
  const [state, setState] = useState<LoadState>({ phase: "loading" });

  useEffect(() => {
    let live = true;
    setState({ phase: "loading" });
    // The zone is resolved BEFORE the read is seeded into the form: `seedForm` renders the
    // stored instant as a wall-clock string, and doing that against the wrong clock is the
    // defect this ordering prevents (an editor in another zone would see — and then save —
    // an hour that is not the one the page shows).
    void loadSiteZone()
      .then((zone) => {
        siteZone = zone;
        return fetchSellableForEditor(page.id);
      })
      .then(({ status, read }) => {
        if (!live) return;
        if (status === 200 && read) {
          setState({ phase: "ready", read });
          return;
        }
        if (status === 404) {
          // A 404 unambiguously means "no sellable_ext row yet" — this page is not a
          // sellable, so a blank form is the honest start (the first save creates the row).
          // Unambiguous ONLY because the editor read passes `?preview=1`: without it, a
          // draft's existing row is hidden and the form would blank over live data.
          setState({ phase: "ready", read: null });
          return;
        }
        // Status 0 (offline) or a 5xx: we do NOT know, and "we do not know" must never be
        // rendered as an empty form over data that may exist.
        setState({ phase: "error" });
      });
    return () => {
      live = false;
    };
  }, [page.id]);

  if (state.phase === "loading") {
    return <p className="tlr-admin-hint">Loading commerce fields…</p>;
  }

  if (state.phase === "error") {
    return (
      <p className="tlr-admin-hint" role="alert">
        The commerce fields could not be loaded. Reload the page to try again.
      </p>
    );
  }

  // `key` re-mounts the form when the page changes, so useForm re-seeds from the new read
  // (its `initial` is a mount-time value).
  return (
    <CommerceFields key={page.id} pageId={page.id} read={state.read} />
  );
}

// ---- The form ----------------------------------------------------------------------

function CommerceFields({ pageId, read }: { pageId: string; read: SellableRead | null }) {
  const form = useForm<CommerceForm>({
    initial: seedForm(read),
    validators: VALIDATORS,
    // The 401-restore floor (AC-FORMS01.14, BACKLOG-0193): the draft is on disk on every
    // change, so the login bounce a dead session takes never loses the commerce details.
    persistKey: DRAFT_KEYS.sellable(pageId),
  });
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  // Guards the post-await state writes (a save can settle after the tab is left). Set in
  // the effect BODY, not only at ref init, so a StrictMode remount restores it to true.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const kind = form.values.sellable_kind;
  // BACKLOG-0177 — the variants section reports its matrix; while variants exist the
  // sellable-level count is the rows' SUM and read-only (AC-M2g.11: the count lives on the
  // row that is bought; two editable numbers would be a lie one of them tells).
  const [variantSummary, setVariantSummary] = useState<{ rows: number; countSum: number | null } | null>(null);
  const countLocked = variantSummary !== null && variantSummary.rows > 0;

  // ── The product gallery (ECOM-GAL-01) — NOT HERE any more (v0.9.83 item 2, John 2026-09-20).
  // The control lives in the Sellable tab's fold band with the pitch and its thumbnails
  // (`SellableFold`, `PUT /sellables/{id}/fold`). `gallery_name` STAYS in this form's values:
  // the whole-record PUT replaces every column, so this tab round-trips the value it read
  // — invisibly — rather than nulling the choice on every price edit.
  //
  // (Why it moved, beyond John's placement: this control read `pageForm.values.galleries`,
  // the PAGE's copy that BIND-01 retired in favour of the site registry, so on any product
  // imported or created since 2026-08-17 it offered only "None". The band reads the registry.)

  // Candidate add-ons: the shop pillar's other PHYSICAL goods. Loaded once per page; a new
  // sellable created while this tab is open appears on the next open (rare, honest).
  const [addonRows, setAddonRows] = useState<SellableListRow[]>([]);
  useEffect(() => {
    let live = true;
    void fetchSellableRows(ECOM_PILLAR_SLUG)
      .then((rows) => { if (live) setAddonRows(rows); })
      .catch(() => { if (live) setAddonRows([]); });
    return () => { live = false; };
  }, []);
  const addonOptions: SelectOption[] = [
    { label: "None", value: "" },
    ...addonRows
      .filter((r) => r.kind === "physical_good" && r.pageId !== pageId)
      .map((r) => ({ label: r.status === "published" ? r.title : `${r.title} (draft — not shown until published)`, value: r.pageId })),
  ];

  // The live form state, readable from an async/unmount closure (the save-on-navigate
  // flush and the post-save re-baseline both need "what is true NOW", not what was true
  // when the effect or callback was created).
  const latest = useRef({
    dirty: form.dirty,
    isValid: form.isValid,
    values: form.values,
  });
  latest.current = {
    dirty: form.dirty,
    isValid: form.isValid,
    values: form.values,
  };

  // The exact values object last sent. The form stays dirty after a rejected save (nothing
  // was stored), and the client mirror still thinks it is valid — so without this the
  // debounce would re-PUT the same rejected body every 900ms forever. One attempt per
  // distinct body: an edit makes a new values object and the autosave resumes.
  const lastAttempt = useRef<CommerceForm | null>(null);

  // The four form methods `save` calls, taken off `form` (a new object every render) so the
  // dependency list below can name them: each is a stable useCallback or state setter in useForm.
  const { reset: resetForm, clearPersisted, setError, setFormError } = form;
  const save = useCallback(
    async (values: CommerceForm) => {
      const body = toWrite(values, siteZone);
      // An incomplete record never reaches the backend. The autosave gate below means
      // this is belt-and-braces, not the only guard.
      if (!body) return;
      lastAttempt.current = values;
      setSaving(true);
      const result = await putSellable(pageId, body);
      if (mounted.current) setSaving(false);

      if (result.ok) {
        // Re-baseline ONLY if nothing changed while the PUT was in flight. If the author
        // kept typing, the newer values are genuinely unsaved — clearing `dirty` here
        // would strand them (the debounce below picks them up instead). The clone is a
        // NEW top-level reference so `dirty` recomputes.
        if (mounted.current && latest.current.values === values) {
          resetForm({ ...values });
          clearPersisted();
        }
        toast({
          dedupeKey: "commerce-save",
          tone: "success",
          message: "Saved",
        });
        return;
      }
      // The seam is sending the page to /login; the draft is already persisted. Nothing to
      // show — the surface is gone.
      if (sessionIsExpired()) return;

      // AC-M2d.02 — the 422 is the backend's verdict and it lands ON THE FIELD (PQ-12),
      // not in a toast. Only what cannot be attributed to a field (401, 404, a bad
      // discriminator, a network failure) becomes the form-level message.
      let anchored = 0;
      if (mounted.current) {
        for (const [backendField, message] of Object.entries(
          result.fieldErrors,
        )) {
          const field = FIELD_FOR_BACKEND[backendField];
          if (!field) continue;
          setError(field, message);
          anchored += 1;
        }
        if (anchored === 0) setFormError(result.message);
      }
      // A failed save is LOUD either way — the author must never believe work was stored
      // that wasn't (DOD-5). When the detail is on the fields, the toast says so.
      toast({
        dedupeKey: "commerce-save",
        tone: "error",
        message:
          anchored > 0
            ? "Not saved — check the highlighted fields."
            : result.message,
      });
    },
    [pageId, resetForm, clearPersisted, setError, setFormError, toast],
  );

  // Surface every client error the moment the form is touched at all, so a required field
  // the author has not visited still explains why nothing is saving (PQ-5 — no silent
  // "nothing happens"). handleSubmit is the engine's touch-all; the callback is a no-op
  // because the autosave below owns the actual PUT.
  const touchAll = form.handleSubmit(() => {});
  useEffect(() => {
    if (form.dirty) touchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires on the transition into dirty; touchAll is re-created every render by design
  }, [form.dirty]);

  // Autosave — the same debounce + gate the master editor form uses (FORMS-02): it fires
  // ONLY when the form is both dirty and valid, so a save never offers to send an invalid
  // form, and there is no second global action competing with Publish.
  useEffect(() => {
    if (!form.dirty || !form.isValid) return;
    if (form.values === lastAttempt.current) return; // already tried this exact body
    const timer = setTimeout(() => void save(form.values), 900);
    return () => clearTimeout(timer);
  }, [form.values, form.dirty, form.isValid, save]);

  // Save-on-navigate (FORMS-02: switching tabs IS saving). Leaving this tab unmounts the
  // route, which cancels the debounce above — so the pending valid change is flushed here
  // instead of being dropped. `latest` (declared above) carries the live state in.
  useEffect(
    () => () => {
      const { dirty, isValid, values } = latest.current;
      if (dirty && isValid && values !== lastAttempt.current) void save(values);
    },
    [save],
  );

  return (
    <Stack gap="medium">
      {/* The two-column config template shared with the Page and Site tabs, split by the
          brand's rotated saddle-stitch seam — so Commerce reads as one more editor tab
          rather than a bolted-on module surface. */}
      <div className="tlr-config-grid">
        {/* ── OFFER — what every sellable has, whatever its facet ─────────── */}
        <Stack gap="medium">
          <div className="tlr-section-head">
            <h2>Offer</h2>
          </div>

          {/* ONE LINE — Type · Price · Currency (John, 2026-09-20): three short controls,
              each sized to its content (PQ-15), read as one row rather than three. */}
          <Cluster gap="wide">
            {/* Three fixed options ("Physical good" the longest), so the field is drawn for
                them — not the generic 300px (John: "make this input smaller given fixed
                options"). */}
            <Select
              label="Type"
              className={styles.kindField}
              options={KIND_OPTIONS}
              value={kind}
              error={form.errors.sellable_kind}
              onChange={(next) =>
                form.field("sellable_kind").onChange(next as SellableKind)
              }
              onBlur={form.field("sellable_kind").onBlur}
            />
            {/* Money is edited as a display value and stored as integer cents — "19.99"
                becomes 1999 exactly (money.ts). A plain text field, not a number spinner:
                the minor unit is part of the value, and a stepper would invite float. */}
            <div className={styles.priceField}>
              <TextInput label="Price" placeholder="19.99" {...form.field("price")} />
            </div>
            <Select
              label="Currency"
              options={CURRENCY_OPTIONS}
              value={form.values.currency}
              error={form.errors.currency}
              onChange={(next) => form.field("currency").onChange(next)}
              onBlur={form.field("currency").onBlur}
            />
          </Cluster>

          <TextInput label="Brand" {...form.field("brand")} />

          {/* BACKLOG-0177 — option sets + the generated matrix. Only once the row exists (a
              first save creates it): the variants PUT is per sellable. */}
          {read ? (
            <VariantsEditor
              key={`${read.page_id}:${kind}`}
              pageId={pageId}
              read={read}
              counted={kind !== "service"}
              basePrice={form.values.price}
              onSummary={setVariantSummary}
            />
          ) : null}

          {/* The ONE add-on (John, 2026-09-17): another physical good on this site, offered as
              an "add …?" checkbox in the buy row and added to the cart as its own line. Not a
              variant — a chain does not consume a pendant, so it keeps its own count. */}
          <Select
            label="Add-on (optional)"
            options={addonOptions}
            value={form.values.addon_page_id}
            error={form.errors.addon_page_id}
            onChange={(next) => form.field("addon_page_id").onChange(next)}
            onBlur={form.field("addon_page_id").onBlur}
          />
          <FieldError id="commerce-addon-error" message={form.errors.addon_page_id} />
          {/* PQ-26: only the consequence the author cannot see from here. */}
          <p className="tlr-admin-hint">
            A draft add-on is stored but not offered until it is published.
          </p>
        </Stack>

        <div className="tlr-seam tlr-seam--vertical" aria-hidden="true" />

        {/* ── DETAILS — the SELECTED FACET's fields, and only those (AC-M2d.01) ─ */}
        <Stack gap="medium">
          <div className="tlr-section-head">
            <h2>
              {kind === "service"
                ? "Service"
                : kind === "event"
                  ? "Event"
                  : "Goods"}
            </h2>
          </div>

          {kind === "physical_good" ? (
            <>
              {/* The raw availability signal. The author sets units on hand; the page's
                  quiet-when-healthy display and the schema.org token are both DERIVED
                  from it — nobody types "In stock". */}
              {countLocked ? (
                <div className="tlr-admin-field-stack" data-testid="count-sum">
                  <Label>Units on hand</Label>
                  <Value variant="readonly">
                    {`${variantSummary?.countSum ?? 0} across ${variantSummary?.rows ?? 0} combinations`}
                  </Value>
                </div>
              ) : (
                <div className={styles.numberField}>
                  <NumberInput
                    id="commerce-inventory-units"
                    label="Units on hand"
                    min={0}
                    value={form.values.inventory_units}
                    onChange={(next) => {
                      const field = form.field("inventory_units");
                      field.onChange(next);
                      // NumberInput has no blur channel; edit implies touched, so the
                      // field's own error can surface as soon as it is wrong.
                      field.onBlur();
                    }}
                  />
                  <FieldError
                    id="commerce-inventory-units-error"
                    message={form.errors.inventory_units}
                  />
                </div>
              )}
              {/* No per-item shipping field since ecom08: shipping is charged per ORDER,
                  tiered by how many items are in the box, and lives on the Commerce tab
                  under Shipping (ADR-0091 §2). A number here would be a second model.
                  No hint about it either (PQ-26, John 2026-09-20): a sentence explaining an
                  absent field, under a count, was noise beside the count. */}

              <TextInput label="SKU" {...form.field("sku")} />
              <TextInput label="GTIN" {...form.field("gtin")} />
            </>
          ) : kind === "event" ? (
            <>
              {/* An event is ONE occurrence at ONE moment that many people attend —
                  "a group class at 7pm tonight". Not an appointment slot: there is no
                  slot grid and no per-attendee time. Recurring is not v1. */}
              <TextInput
                label="Starts"
                type="datetime-local"
                {...form.field("starts_at")}
              />
              <FieldError
                id="commerce-starts-at-error"
                message={form.errors.starts_at}
              />

              <TextInput
                label="Ends (optional)"
                type="datetime-local"
                {...form.field("ends_at")}
              />
              <FieldError
                id="commerce-ends-at-error"
                message={form.errors.ends_at}
              />
              <p className="tlr-admin-hint">
                {siteZone
                  ? `Times are this site's local clock (${siteZone}).`
                  : "No site timezone is set, so these use your browser's clock — set one on the Site tab."}{" "}
                Leave the end blank if the event has no stated finish.
              </p>

              {/* Seats at THIS occurrence — deliberately not "inventory": units of stock
                  leave, seats are taken. */}
              {countLocked ? (
                <div className="tlr-admin-field-stack" data-testid="count-sum">
                  <Label>Seats</Label>
                  <Value variant="readonly">
                    {`${variantSummary?.countSum ?? 0} across ${variantSummary?.rows ?? 0} sections`}
                  </Value>
                </div>
              ) : (
                <div className={styles.numberField}>
                  <NumberInput
                    id="commerce-capacity"
                    label="Seats"
                    min={0}
                    value={form.values.capacity}
                    onChange={(next) => {
                      const field = form.field("capacity");
                      field.onChange(next);
                      field.onBlur();
                    }}
                  />
                  <FieldError
                    id="commerce-capacity-error"
                    message={form.errors.capacity}
                  />
                </div>
              )}
              <p className="tlr-admin-hint">
                An event that has passed is unavailable however many seats remain.
              </p>

              {/* WHERE IT IS HELD — the fact that decides this ticket's tax (ecom06). Per
                  EVENT rather than per shop, because a shop can run Florida in the winter
                  and Michigan in the summer and be licensed in both. */}
              <StatesSelect
                label="Held in"
                value={form.values.event_state}
                onChange={(next) => {
                  const field = form.field("event_state");
                  field.onChange(next);
                  field.onBlur();
                }}
              />
              <p className="tlr-admin-hint">
                A shop that charges tax cannot sell a ticket until its state is set.
              </p>
            </>
          ) : (
            <>
              {/* The service's raw availability signal. */}
              <Select
                label="Bookable"
                placeholder="Choose…"
                options={BOOKABLE_OPTIONS}
                value={form.values.bookable}
                error={form.errors.bookable}
                onChange={(next) =>
                  form.field("bookable").onChange(next as Bookable | "")
                }
                onBlur={form.field("bookable").onBlur}
              />
            </>
          )}
        </Stack>
      </div>

      {/* Form-level failures only (a dead session, a missing page, an unreachable server).
          A per-field 422 never lands here — it is anchored on its own control. */}
      {form.formError ? (
        <p className="tlr-admin-error" role="alert">
          {form.formError}
        </p>
      ) : null}

      {/* PQ-14 — there is NO standing "Saved" caption at rest: the save is reported by the
          transient Toast raised above. This line exists only while a save is genuinely in
          flight, so the tab never claims a state it isn't in (DOD-5, no silent save). */}
      {saving ? <p className="tlr-admin-hint">Saving…</p> : null}
    </Stack>
  );
}

/**
 * ADR-0046 §3 — the module's contribution to the editor tab bar. The claim is the pillar
 * predicate: this module edits the pages it owns, which are the children of its own mount
 * pillar. Core never learns the word "commerce" — it reads `id`/`label` off this object
 * and mounts `Component` through the generic `x/:tab` route.
 */
export const commerceEditorTab: ModuleEditorTab = {
  id: "commerce",
  label: "Commerce",
  claims: (page) => page.parentSlug === ECOM_PILLAR_SLUG,
  Component: CommerceTab,
};
