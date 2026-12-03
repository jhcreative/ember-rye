// Ecom module — the SALES TAX config surface (ecom06), rendered on the Commerce tab.
//
// WHY IT IS A SITE-LEVEL SURFACE. Rates are not a property of any one product: a t-shirt does
// not carry Ohio's rate, the shop does. Core grew the `SiteConfig` seam for exactly this shape
// and names no module (ADR-0047); the Commerce tab iterates the registry and renders whatever
// declares one, which is how this appears without core learning the word "tax".
//
// IT SAVES ITSELF, and that is structural rather than stylistic: a module's settings must not
// be submitted by — or able to block — a core form.
//
// TWO LISTS OVER ONE SET OF STATES (John, 2026-08-04). Events and physical goods are taxed
// differently and are configured separately, so they read as two sections — but a STATE is one
// jurisdiction, and a merchant who files in Ohio files in Ohio. Both lists therefore edit the
// same rows: adding Ohio under Events and adding Ohio under Physical Goods is one Ohio, with
// two rates on it. Removing it from either place removes the state, which is why the trash
// button's accessible name says so rather than saying "remove rate".
//
// THE MERCHANT DECLARES THEIR NEXUS. Adding a state IS them saying "I collect here." Nothing on
// this screen determines where they have nexus and no copy here may suggest it does — the same
// posture the app takes about the SAQ level.

import { useEffect, useState } from "react";

import { WorkbenchSection } from "../../components/WorkbenchSection";
import { Button } from "../../components/primitives/Button";
import { Checkbox } from "../../components/primitives/Checkbox";
import { DeleteButton } from "../../components/primitives/DeleteButton";
import { StatesSelect } from "../../components/primitives/StatesSelect";
import { TextInput } from "../../components/primitives/TextInput";
import { useToast } from "../../components/primitives/Toast";

import styles from "./EcomTaxConfig.module.scss";

import { DRAFT_KEYS, fetchTaxConfig, putTaxConfig, type TaxConfig } from "./ecom-api";
import { keepDraft, sessionIsExpired, takeDraft } from "../../lib/session-expired";
import { millipercentToInput, parseRate } from "./tax-format";

/** What the tax form keeps across a login bounce (BACKLOG-0193). */
interface TaxDraftState {
  enabled: boolean;
  goodsOn: boolean;
  eventsOn: boolean;
  drafts: RateDraft[];
}
const TAX_DRAFT_KEY = DRAFT_KEYS.config("/tax");

/** One state as the FORM holds it: rates are the strings the merchant typed, so a half-typed
 *  "5." survives a re-render instead of being normalised out from under the caret. */
interface RateDraft {
  state: string;
  physical: string;
  event: string;
  shippingTaxable: boolean;
}

function toDrafts(config: TaxConfig): RateDraft[] {
  return config.rates.map((rate) => ({
    state: rate.state,
    physical: millipercentToInput(rate.physical_rate_millipercent),
    event: millipercentToInput(rate.event_rate_millipercent),
    shippingTaxable: rate.shipping_taxable,
  }));
}

export function EcomTaxConfig() {
  const [config, setConfig] = useState<TaxConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [goodsOn, setGoodsOn] = useState(true);
  const [eventsOn, setEventsOn] = useState(true);
  const [drafts, setDrafts] = useState<RateDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let live = true;
    fetchTaxConfig()
      .then((next) => {
        if (!live) return;
        setConfig(next);
        // A draft kept across a login bounce (BACKLOG-0193) sits over the server's view,
        // dirty, so the author sees what they had typed and the Save button is live.
        const kept = takeDraft<TaxDraftState>(TAX_DRAFT_KEY);
        setEnabled(kept ? kept.enabled : next.enabled);
        setGoodsOn(kept ? kept.goodsOn : next.goods_enabled);
        setEventsOn(kept ? kept.eventsOn : next.events_enabled);
        setDrafts(kept ? kept.drafts : toDrafts(next));
        if (kept) setDirty(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  /** A switch that sits beside a heading — the section's own on/off, in the label voice. */
  const headSwitch = (id: string, on: boolean, set: (v: boolean) => void) => (
    <span className={styles.enable}>
      <Checkbox
        id={id}
        label="Enable"
        value={on}
        onChange={(next) => {
          set(next);
          setDirty(true);
        }}
      />
    </span>
  );

  // The heading and its switch render even while the rest is loading, so the section never
  // appears as a bare "Loading…" line where a title should be. The switch is the first of the
  // section's actions (ADR-0105 canon rule 4): right after the title, pinned on scroll.
  const enableSwitch = headSwitch("tlr-tax-enabled", enabled, setEnabled);

  if (!config) {
    return (
      <WorkbenchSection title="Sales Tax" actions={enableSwitch}>
        <p className="tlr-admin-hint">Loading tax settings…</p>
      </WorkbenchSection>
    );
  }

  // Per-field errors, recomputed every render from the drafts themselves — so a rate that
  // becomes valid clears its own message without anything having to remember to clear it.
  const rateErrors = drafts.map((draft) => {
    const physical = parseRate(draft.physical);
    const event = parseRate(draft.event);
    return {
      state: draft.state ? "" : "Choose a state.",
      physical: physical.ok ? "" : physical.error,
      event: event.ok ? "" : event.error,
    };
  });

  const duplicateStates = new Set(
    drafts
      .map((d) => d.state)
      .filter((state, index, all) => state && all.indexOf(state) !== index),
  );

  const valid =
    rateErrors.every((row) => !row.state && !row.physical && !row.event) &&
    duplicateStates.size === 0;

  function mutate(next: RateDraft[]) {
    setDrafts(next);
    setDirty(true);
  }

  function patch(index: number, change: Partial<RateDraft>) {
    mutate(drafts.map((d, i) => (i === index ? { ...d, ...change } : d)));
  }

  // A new state is the newest row, so it goes on top (ADR-0105 canon rule 5), right under the
  // +State that made it. The saved list comes back in the server's order.
  function addState() {
    mutate([{ state: "", physical: "0", event: "0", shippingTaxable: false }, ...drafts]);
  }

  const stateField = (draft: RateDraft, index: number) => (
    <span className={styles.stateCell}>
      <StatesSelect
        label="State"
        value={draft.state}
        onChange={(next) => patch(index, { state: next })}
        error={
          duplicateStates.has(draft.state)
            ? "This state is already listed."
            : rateErrors[index].state || undefined
        }
      />
    </span>
  );

  // THE delete primitive (PQ-24) — one shape, one colour, everywhere. The accessible name says
  // STATE, because that is what goes: a state is one jurisdiction and both lists are views of
  // it, so removing it here removes both of its rates.
  const removeButton = (draft: RateDraft, index: number) => (
    <DeleteButton
      label={draft.state ? `Remove ${draft.state}` : "Remove this state"}
      onClick={() => mutate(drafts.filter((_, i) => i !== index))}
    />
  );

  async function save() {
    setSaving(true);
    try {
      const result = await putTaxConfig({
        enabled,
        goods_enabled: goodsOn,
        events_enabled: eventsOn,
        rates: drafts.map((draft) => {
          const physical = parseRate(draft.physical);
          const event = parseRate(draft.event);
          return {
            state: draft.state,
            // Validity is gated before this runs, so the `: 0` branches are unreachable
            // rather than a silent fallback that could store a zero nobody typed.
            physical_rate_millipercent: physical.ok ? physical.millipercent : 0,
            event_rate_millipercent: event.ok ? event.millipercent : 0,
            shipping_taxable: draft.shippingTaxable,
          };
        }),
      });
      if (result.ok) {
        // Re-seed from the SERVER's view, not from local state: a save that was silently
        // altered (a normalised state code, a clamped rate) must show what is actually stored.
        setConfig(result.config);
        setEnabled(result.config.enabled);
        setGoodsOn(result.config.goods_enabled);
        setEventsOn(result.config.events_enabled);
        setDrafts(toDrafts(result.config));
        setDirty(false);
        toast({ message: "Tax settings saved.", tone: "success" });
      } else if (sessionIsExpired()) {
        // The seam is sending the page to /login; keep what was typed, show nothing.
        keepDraft(TAX_DRAFT_KEY, { enabled, goodsOn, eventsOn, drafts } satisfies TaxDraftState);
      } else {
        toast({ message: result.message, tone: "error" });
      }
    } finally {
      setSaving(false);
    }
  }

  // Enable, +State, then Save, after the title and pinned on scroll (ADR-0105 canon rule 4).
  // +State shows only while tax is on, as it did at the foot of the lists. Save is disabled
  // until there is something to save AND it is valid — a button that submits known-bad rates
  // is a lying affordance (PQ-18), and here the lie costs money.
  return (
    <WorkbenchSection
      title="Sales Tax"
      actions={
        <>
          {enableSwitch}
          {enabled ? (
            <Button variant="text" className={styles.addState} onClick={addState}>
              +State
            </Button>
          ) : null}
          <Button onClick={save} disabled={!dirty || !valid || saving}>
            {saving ? "Saving…" : "Save tax settings"}
          </Button>
        </>
      }
    >
      <div className={styles.panel}>

        {/* OFF is a complete answer, so nothing else renders. It is also the setting for a shop
            whose prices already include tax — there is no separate "inclusive" mode to find, and
            offering one would imply a second behaviour that does not exist. */}
        {enabled ? (
          <>

            <div className={styles.groupHead}>
              <h3>Events</h3>
              {headSwitch("tlr-tax-events", eventsOn, setEventsOn)}
            </div>
            {!eventsOn ? null : drafts.length === 0 ? (
              // The honest empty state: "no states" is a real configuration — tax on, nothing
              // collected anywhere — rather than an empty table that reads as a load failure.
              <p className="tlr-admin-hint">No states yet. Until one is added, nothing is taxed.</p>
            ) : (
              drafts.map((draft, index) => (
                <div className={styles.row} key={`event-${index}`}>
                  {stateField(draft, index)}
                  <span className={styles.rateCell}>
                    <TextInput
                      label="Events Tax %"
                      value={draft.event}
                      onChange={(next) => patch(index, { event: next })}
                      error={rateErrors[index].event || undefined}
                    />
                  </span>
                  {removeButton(draft, index)}
                </div>
              ))
            )}

            <div className={styles.groupHead}>
              <h3>Physical Goods</h3>
              {headSwitch("tlr-tax-goods", goodsOn, setGoodsOn)}
            </div>
            {(!goodsOn ? [] : drafts).map((draft, index) => (
              <div className={styles.row} key={`goods-${index}`}>
                {stateField(draft, index)}
                {/* Rates are TEXT, not the NumberInput primitive: that one parses with
                    `parseInt`, so "5.75" becomes 5 as it is typed — a rate an order of magnitude
                    wrong, in the one field where that undercharges every order. */}
                <span className={styles.rateCell}>
                  <TextInput
                    label="Goods Tax %"
                    value={draft.physical}
                    onChange={(next) => patch(index, { physical: next })}
                    error={rateErrors[index].physical || undefined}
                  />
                </span>
                <span className={styles.check}>
                  <Checkbox
                    id={`tlr-tax-ship-${index}`}
                    label="Tax shipping"
                    value={draft.shippingTaxable}
                    onChange={(next) => patch(index, { shippingTaxable: next })}
                  />
                </span>
                {removeButton(draft, index)}
              </div>
            ))}
          </>
        ) : null}
      </div>
    </WorkbenchSection>
  );
}
