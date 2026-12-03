// Ecom module — the COUPONS surface (ecom08, ADR-0091 §3), on the Commerce tab.
//
// A coupon is one row with two independent effects: something off the subtotal (a flat
// amount or a percentage) and/or free shipping. "Free shipping only" is the `none` kind with
// the box ticked; "10% off and free shipping" is `percent` with the box ticked (John's four
// cases, 2026-09-05). No stacking, no product scoping — those are a promotion engine, and
// no client has asked for one.
//
// `uses` IS READ-ONLY HERE. It counts settled payments and survives a save; the merchant
// edits a window or a cap without resetting the history the cap is measured against.
//
// IT SAVES ITSELF and sat as a sibling on the old Commerce tab (now its own tab, ShopTabs.tsx), for the reasons the shipping
// and tax panels record.

import { useEffect, useState } from "react";

import { WorkbenchSection } from "../../components/WorkbenchSection";
import { Button } from "../../components/primitives/Button";
import { Checkbox } from "../../components/primitives/Checkbox";
import { DeleteButton } from "../../components/primitives/DeleteButton";
import { FieldError } from "../../components/primitives/FieldError";
import { Select } from "../../components/primitives/Select";
import { Table } from "../../components/primitives/Table";
import type { TableColumn } from "../../components/primitives/Table";
import { TextInput } from "../../components/primitives/TextInput";
import { useToast } from "../../components/primitives/Toast";

import styles from "./EcomCoupons.module.scss";

import {
  DRAFT_KEYS,
  fetchCoupons,
  putCoupons,
  type Coupon,
  type CouponKind,
} from "./ecom-api";
import { keepDraft, sessionIsExpired, takeDraft, workbenchFetch } from "../../lib/session-expired";

/** The codes the form keeps across a login bounce (BACKLOG-0193). */
const COUPONS_DRAFT_KEY = DRAFT_KEYS.config("/coupons");
import { instantToZonedInput, zonedInputToInstant } from "./event-time";
import { centsToInput, inputToCents } from "./money";

interface CouponDraft {
  /** The row's identity in this form only (never saved): a stable React key while codes are
   *  being typed and new rows are prepended. */
  uid: number;
  code: string;
  kind: CouponKind;
  /** Money string for `amount`, a percent string ("10" or "12.5") for `percent`. */
  value: string;
  freeShipping: boolean;
  /** `datetime-local` strings, "" for open. */
  activeFrom: string;
  activeTo: string;
  maxUses: string;
  enabled: boolean;
  uses: number;
}

const KINDS: { value: CouponKind; label: string }[] = [
  { value: "amount", label: "$ off the order" },
  { value: "percent", label: "% off the order" },
  { value: "none", label: "Free shipping only" },
];

// THE SITE'S CLOCK, NOT THE MERCHANT'S BROWSER. A coupon window is "midnight, where the shop
// is" — the same rule an event's start already follows (`event-time.ts`, the 2026-07-30
// defect). A merchant in New York editing a Pacific shop would otherwise expire a code three
// hours early. The zone is read once from site settings, exactly as the Commerce tab does.
let siteZone: string | null = null;

async function loadSiteZone(): Promise<string | null> {
  try {
    const res = await workbenchFetch("/api/site-settings", { headers: { accept: "application/json" } });
    if (!res.ok) return null;
    const body = (await res.json()) as { site_timezone?: string | null };
    return body.site_timezone?.trim() || null;
  } catch {
    return null;
  }
}

/** ISO instant → the site-zone `datetime-local` value, "" when unset. */
function toLocalInput(iso: string | null): string {
  return iso ? instantToZonedInput(iso, siteZone) : "";
}

/** The reverse: "" → null; anything unparseable → undefined (an error, not an absence). */
function fromLocalInput(value: string): string | null | undefined {
  if (value.trim() === "") return null;
  return zonedInputToInstant(value, siteZone) ?? undefined;
}

/** Basis points ↔ the percent the merchant types. 1250 ↔ "12.5". */
function bpToInput(bp: number): string {
  return (bp / 100).toString();
}
function inputToBp(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const bp = Math.round(Number(trimmed) * 100);
  return bp >= 0 && bp <= 10_000 ? bp : null;
}

let nextUid = 1;

// The server sends newest first (created_at, ADR-0105 canon rule 5); the order is kept.
function toDrafts(coupons: Coupon[]): CouponDraft[] {
  return coupons.map((c) => ({
    uid: nextUid++,
    code: c.code,
    kind: c.kind,
    value:
      c.kind === "amount"
        ? centsToInput(c.value)
        : c.kind === "percent"
          ? bpToInput(c.value)
          : "",
    freeShipping: c.free_shipping,
    activeFrom: toLocalInput(c.active_from),
    activeTo: toLocalInput(c.active_to),
    maxUses: c.max_uses === null ? "" : String(c.max_uses),
    enabled: c.enabled,
    uses: c.uses,
  }));
}

export function EcomCouponsConfig() {
  const [loaded, setLoaded] = useState(false);
  const [drafts, setDrafts] = useState<CouponDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [failed, setFailed] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let live = true;
    // Zone first, then the codes — a draft rendered before the zone is known would show the
    // browser's local time and then jump when the zone arrived.
    loadSiteZone()
      .then((zone) => {
        siteZone = zone;
        return fetchCoupons();
      })
      .then((next) => {
        if (!live) return;
        // A draft kept across a login bounce sits over the server's view, dirty.
        const kept = takeDraft<CouponDraft[]>(COUPONS_DRAFT_KEY);
        setDrafts(kept ?? toDrafts(next.coupons));
        if (kept) setDirty(true);
        setLoaded(true);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  if (!loaded) {
    return (
      <WorkbenchSection title="Coupons">
        {/* A failed load is a state the merchant reads, not a spinner that never ends. */}
        <p className="tlr-admin-hint">
          {failed ? "Couldn't load the coupons. Reload to try again." : "Loading coupons…"}
        </p>
      </WorkbenchSection>
    );
  }

  const codes = drafts.map((d) => d.code.trim().toUpperCase());
  const errors = drafts.map((draft, index) => {
    const code = draft.code.trim();
    let codeError = "";
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(code))
      codeError = "Letters, digits, - and _ only.";
    else if (codes.indexOf(codes[index]) !== index)
      codeError = "This code is already listed.";
    let valueError = "";
    if (draft.kind === "amount" && inputToCents(draft.value) === null)
      valueError = "Enter an amount like 15.00.";
    if (draft.kind === "percent" && inputToBp(draft.value) === null)
      valueError = "Enter a percent between 0 and 100, like 10 or 12.5.";
    const doesNothing =
      draft.kind === "none" && !draft.freeShipping
        ? "A free-shipping coupon needs the box ticked — otherwise it does nothing."
        : "";
    const from = fromLocalInput(draft.activeFrom);
    const to = fromLocalInput(draft.activeTo);
    let windowError = "";
    if (from === undefined || to === undefined) windowError = "Enter a valid date and time.";
    else if (from && to && to < from) windowError = "Ends before it starts.";
    const maxUses =
      draft.maxUses.trim() === "" || /^[1-9]\d*$/.test(draft.maxUses.trim())
        ? ""
        : "Enter a whole number of uses, or leave blank for unlimited.";
    return { code: codeError, value: valueError, doesNothing, window: windowError, maxUses };
  });

  const valid = errors.every(
    (e) => !e.code && !e.value && !e.doesNothing && !e.window && !e.maxUses,
  );

  function mutate(next: CouponDraft[]) {
    setDrafts(next);
    setDirty(true);
  }
  function patch(index: number, change: Partial<CouponDraft>) {
    mutate(drafts.map((d, i) => (i === index ? { ...d, ...change } : d)));
  }
  // A new coupon is the newest, so it goes on top (ADR-0105 canon rule 5), right under the
  // +Coupon that made it.
  function add() {
    mutate([
      {
        uid: nextUid++,
        code: "",
        kind: "percent",
        value: "10",
        freeShipping: false,
        activeFrom: "",
        activeTo: "",
        maxUses: "",
        enabled: true,
        uses: 0,
      },
      ...drafts,
    ]);
  }

  async function save() {
    setSaving(true);
    try {
      const result = await putCoupons(
        drafts.map((d) => ({
          code: d.code.trim().toUpperCase(),
          kind: d.kind,
          // Validity is gated before this runs; the `?? 0` branches are unreachable.
          value:
            d.kind === "amount"
              ? (inputToCents(d.value) ?? 0)
              : d.kind === "percent"
                ? (inputToBp(d.value) ?? 0)
                : 0,
          free_shipping: d.freeShipping,
          active_from: fromLocalInput(d.activeFrom) ?? null,
          active_to: fromLocalInput(d.activeTo) ?? null,
          max_uses: d.maxUses.trim() === "" ? null : Number(d.maxUses.trim()),
          enabled: d.enabled,
        })),
      );
      if (result.ok) {
        setDrafts(toDrafts(result.config.coupons));
        setDirty(false);
        toast({ message: "Coupons saved.", tone: "success" });
      } else if (sessionIsExpired()) {
        // The seam is sending the page to /login; keep the codes, show nothing.
        keepDraft(COUPONS_DRAFT_KEY, drafts);
      } else {
        toast({ message: result.message, tone: "error" });
      }
    } finally {
      setSaving(false);
    }
  }

  // One row per coupon, one column per field, so each field lines up down the page (John,
  // 2026-10-01: "make the coupon fields layout in grid so inputs line up left to right when you
  // read down the page"). The column header names the field; each control keeps its own name
  // for assistive tech (hideLabel), with the code in it so twelve "Enabled" boxes are tellable
  // apart. No column sorts: rows reordering under the cursor mid-edit would lose the reader.
  const indexOf = new Map(drafts.map((d, i) => [d.uid, i]));
  const name = (d: CouponDraft) => d.code.trim() || "new coupon";
  const columns: TableColumn<CouponDraft>[] = [
    {
      key: "code",
      header: "Code",
      cell: (d) => (
        <span className={`${styles.cell} ${styles.code}`}>
          <TextInput
            label={`Code of ${name(d)}`}
            hideLabel
            value={d.code}
            onChange={(next) => patch(indexOf.get(d.uid)!, { code: next })}
            error={errors[indexOf.get(d.uid)!].code || undefined}
          />
        </span>
      ),
    },
    {
      key: "kind",
      header: "Kind",
      cell: (d) => {
        const index = indexOf.get(d.uid)!;
        return (
          <span className={`${styles.cell} ${styles.kind}`}>
            <Select
              label={`Kind of ${name(d)}`}
              hideLabel
              value={d.kind}
              options={KINDS}
              onChange={(next) =>
                patch(index, {
                  kind: next as CouponKind,
                  value: next === "none" ? "" : d.value,
                  // A free-shipping-only code that does not waive shipping does nothing;
                  // picking the kind ticks the box so the row means something.
                  freeShipping: next === "none" ? true : d.freeShipping,
                })
              }
            />
            <FieldError
              id={`tlr-coupon-nothing-${d.uid}`}
              message={errors[index].doesNothing || undefined}
            />
          </span>
        );
      },
    },
    {
      key: "value",
      header: "Off",
      cell: (d) =>
        d.kind === "none" ? (
          <span className="tlr-admin-hint">—</span>
        ) : (
          <span className={`${styles.cell} ${styles.number}`}>
            <TextInput
              label={`${d.kind === "amount" ? "Amount" : "Percent"} off, ${name(d)}`}
              hideLabel
              value={d.value}
              onChange={(next) => patch(indexOf.get(d.uid)!, { value: next })}
              error={errors[indexOf.get(d.uid)!].value || undefined}
            />
            <span className="tlr-admin-hint" aria-hidden="true">
              {d.kind === "amount" ? "$" : "%"}
            </span>
          </span>
        ),
    },
    {
      key: "free",
      header: "Free shipping",
      align: "center",
      cell: (d) => (
        <Checkbox
          id={`tlr-coupon-free-${d.uid}`}
          label={`Free shipping, ${name(d)}`}
          hideLabel
          value={d.freeShipping}
          onChange={(next) => patch(indexOf.get(d.uid)!, { freeShipping: next })}
        />
      ),
    },
    {
      key: "enabled",
      header: "Enabled",
      align: "center",
      cell: (d) => (
        <Checkbox
          id={`tlr-coupon-on-${d.uid}`}
          label={`Enabled, ${name(d)}`}
          hideLabel
          value={d.enabled}
          onChange={(next) => patch(indexOf.get(d.uid)!, { enabled: next })}
        />
      ),
    },
    {
      key: "window",
      header: "Active from · until",
      // Two inputs stacked in one column: the window is one idea, and side by side they would
      // push the grid past the panel.
      cell: (d) => {
        const index = indexOf.get(d.uid)!;
        return (
          <span className={`${styles.cell} ${styles.window}`}>
            <TextInput
              label={`Active from, ${name(d)}`}
              hideLabel
              type="datetime-local"
              value={d.activeFrom}
              onChange={(next) => patch(index, { activeFrom: next })}
            />
            <TextInput
              label={`Active until, ${name(d)}`}
              hideLabel
              type="datetime-local"
              value={d.activeTo}
              onChange={(next) => patch(index, { activeTo: next })}
              error={errors[index].window || undefined}
            />
          </span>
        );
      },
    },
    {
      key: "max",
      header: "Max uses",
      cell: (d) => (
        <span className={`${styles.cell} ${styles.number}`}>
          <TextInput
            label={`Max uses, ${name(d)}`}
            hideLabel
            value={d.maxUses}
            onChange={(next) => patch(indexOf.get(d.uid)!, { maxUses: next })}
            error={errors[indexOf.get(d.uid)!].maxUses || undefined}
          />
        </span>
      ),
    },
    {
      key: "used",
      header: "Used",
      align: "end",
      cell: (d) => <span className={styles.used}>{d.uses}×</span>,
    },
    {
      key: "remove",
      header: "",
      cell: (d) => (
        <DeleteButton
          label={d.code ? `Remove ${d.code}` : "Remove this coupon"}
          onClick={() => mutate(drafts.filter((x) => x.uid !== d.uid))}
        />
      ),
    },
  ];

  return (
    <WorkbenchSection
      title="Coupons"
      note="Uses count paid orders only."
      actions={
        <>
          <Button variant="text" className={styles.addCoupon} onClick={add}>
            +Coupon
          </Button>
          <Button onClick={save} disabled={!dirty || !valid || saving}>
            {saving ? "Saving…" : "Save coupons"}
          </Button>
        </>
      }
    >
      <Table
        columns={columns}
        rows={drafts}
        rowKey={(d) => String(d.uid)}
        caption="Coupons"
        emptyMessage={<span className="tlr-admin-hint">No coupons yet.</span>}
      />
    </WorkbenchSection>
  );
}
