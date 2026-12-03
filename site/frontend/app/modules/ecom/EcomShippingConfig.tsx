// Ecom module — the SHIPPING TIERS surface (ecom08, ADR-0091 §2), on the Commerce tab.
//
// WHY IT IS A SITE-LEVEL SURFACE. Shipping is charged per ORDER, by how many physical items
// are in the box — one fee for 1–2 items, another for 3–6, another for 7+ (John, 2026-09-05,
// the Rockstar Blends rule; the table is any merchant's to shape). No product carries a
// shipping price of its own any more, so the per-sellable field is gone from the editor and
// this panel is the one place the number lives.
//
// IT SAVES ITSELF, like the tax panel: a module's settings must not be submitted by — or able
// to block — a core form. And it is a sibling of the payments and tax panels inside
// the tab (ShopTabs.tsx) rather than composed within either, so a failed load of one never removes
// another from the page (the lesson recorded on that wrapper).
//
// THE TABLE IS EDITED AS A SET. The merchant types each band's "up to" count and its price;
// the next band's "from" is DERIVED (previous "up to" + 1) so a gap or an overlap cannot be
// typed at all. The last band is always open-ended. What can still be wrong is caught on
// save by the server's validator and shown verbatim.

import { useEffect, useState } from "react";

import { WorkbenchSection } from "../../components/WorkbenchSection";
import { Button } from "../../components/primitives/Button";
import { Checkbox } from "../../components/primitives/Checkbox";
import { DeleteButton } from "../../components/primitives/DeleteButton";
import { Label } from "../../components/primitives/Label";
import { Select } from "../../components/primitives/Select";
import { TextInput } from "../../components/primitives/TextInput";
import { useToast } from "../../components/primitives/Toast";
import { Value } from "../../components/primitives/Value";

import styles from "./EcomTaxConfig.module.scss";

import {
  DRAFT_KEYS,
  fetchShippingConfig,
  putShippingConfig,
  type ReturnPolicyCategory,
  type ShippingConfig,
} from "./ecom-api";
import { keepDraft, sessionIsExpired, takeDraft } from "../../lib/session-expired";
import { ORDERS_WORDS } from "./orders-words";

/** The bands the form keeps across a login bounce (BACKLOG-0193). */
const SHIPPING_DRAFT_KEY = DRAFT_KEYS.config("/shipping");
import { centsToInput, inputToCents } from "./money";

/** One band as the FORM holds it. `upTo` is the string the merchant typed ("" = open-ended,
 *  which only the last band may be); `price` is a money string so a half-typed "7." survives
 *  a re-render instead of being normalised out from under the caret. */
interface TierDraft {
  upTo: string;
  price: string;
}

/** BACKLOG-0220 — the shop's shipping-and-returns statement as the FORM holds it: strings,
 *  "" = not stated. What is stated here is what a product page's Offer JSON-LD may say. */
interface PolicyDraft {
  shipsTo: string;
  category: "" | ReturnPolicyCategory;
  days: string;
  returnsPath: string;
}

function toPolicy(config: ShippingConfig): PolicyDraft {
  return {
    shipsTo: config.ships_to_country ?? "",
    category: config.return_policy_category ?? "",
    days: config.return_days === null ? "" : String(config.return_days),
    returnsPath: config.returns_path ?? "",
  };
}

const EMPTY_POLICY: PolicyDraft = { shipsTo: "", category: "", days: "", returnsPath: "" };

const RETURN_OPTIONS = [
  { value: "finite", label: "Returns within a set number of days" },
  { value: "unlimited", label: "Returns any time" },
  { value: "not_permitted", label: "No returns" },
];

/** The same rules the server holds, so Save is disabled rather than refused (PQ-18). */
function policyErrors(p: PolicyDraft): { shipsTo: string; days: string; returnsPath: string } {
  const shipsTo =
    p.shipsTo.trim() !== "" && !/^[A-Za-z]{2}$/.test(p.shipsTo.trim())
      ? "Two letters — US, CA, GB."
      : "";
  let days = "";
  if (p.category === "finite") {
    const n = Number(p.days.trim());
    if (!/^\d+$/.test(p.days.trim()) || n < 1 || n > 3650) days = "Enter the number of days, like 30.";
  }
  const returnsPath =
    p.returnsPath.trim() !== "" && !/^\/[A-Za-z0-9._~/%-]*$/.test(p.returnsPath.trim())
      ? "A page on this site, starting with / — like /shipping-returns."
      : "";
  return { shipsTo, days, returnsPath };
}

function toDrafts(config: ShippingConfig): TierDraft[] {
  return config.tiers.map((tier) => ({
    upTo: tier.max_items === null ? "" : String(tier.max_items),
    price: centsToInput(tier.cents),
  }));
}

/** The derived "from" of each band: 1 for the first, previous "up to" + 1 after that. */
function fromOf(drafts: TierDraft[], index: number): number | null {
  if (index === 0) return 1;
  const previous = parseCount(drafts[index - 1].upTo);
  return previous === null ? null : previous + 1;
}

function parseCount(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= 1 ? n : null;
}

export function EcomShippingConfig() {
  const [config, setConfig] = useState<ShippingConfig | null>(null);
  const [drafts, setDrafts] = useState<TierDraft[]>([]);
  // BACKLOG-0197 — the free-over line, as typed (dollars; "" = no threshold). Saved with the
  // bands: the table and the line are one statement about how the shop charges.
  const [freeOver, setFreeOver] = useState("");
  const [policy, setPolicy] = useState<PolicyDraft>(EMPTY_POLICY);
  // BACKLOG-0325 — the handwritten gift card at checkout. Off until the merchant offers it.
  const [gift, setGift] = useState(false);
  // BACKLOG-0370 — the card box's placeholder; "" is the default (stored as null).
  const [giftPlaceholder, setGiftPlaceholder] = useState("");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [failed, setFailed] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let live = true;
    fetchShippingConfig()
      .then((next) => {
        if (!live) return;
        setConfig(next);
        setFreeOver(next.free_over_cents === null ? "" : centsToInput(next.free_over_cents));
        // A draft kept across a login bounce sits over the server's view, dirty. A draft
        // written by the previous shape (bands only, an array) is still honoured.
        setGift(next.gift_enabled === true);
        setGiftPlaceholder(next.gift_placeholder ?? "");
        const raw = takeDraft<
          | {
              drafts: TierDraft[];
              freeOver: string;
              policy?: PolicyDraft;
              gift?: boolean;
              giftPlaceholder?: string;
            }
          | TierDraft[]
        >(SHIPPING_DRAFT_KEY);
        const kept = Array.isArray(raw) ? { drafts: raw, freeOver: "" } : raw;
        setDrafts(kept ? kept.drafts : toDrafts(next));
        setPolicy(kept?.policy ?? toPolicy(next));
        if (kept) {
          if ("gift" in kept && kept.gift !== undefined) setGift(kept.gift);
          if ("giftPlaceholder" in kept && kept.giftPlaceholder !== undefined)
            setGiftPlaceholder(kept.giftPlaceholder);
          setFreeOver(kept.freeOver);
          setDirty(true);
        }
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  if (!config) {
    return (
      <WorkbenchSection title="Shipping">
        {/* A failed load is a state the merchant reads, not a spinner that never ends. */}
        <p className="tlr-admin-hint">
          {failed
            ? "Couldn't load the shipping settings. Reload to try again."
            : "Loading shipping settings…"}
        </p>
      </WorkbenchSection>
    );
  }

  // Per-band errors, recomputed every render from the drafts — a band that becomes valid
  // clears its own message without anything having to remember to clear it.
  const errors = drafts.map((draft, index) => {
    const last = index === drafts.length - 1;
    const from = fromOf(drafts, index);
    const upTo = parseCount(draft.upTo);
    let upToError = "";
    if (!last) {
      if (upTo === null) upToError = "Enter the highest item count for this band.";
      else if (from !== null && upTo < from)
        upToError = `Must be ${from} or more.`;
    } else if (draft.upTo.trim() !== "") {
      upToError = "The last band covers every larger order — leave this blank.";
    }
    const price =
      inputToCents(draft.price) === null
        ? "Enter a shipping price like 7.00 (0 for free)."
        : "";
    return { upTo: upToError, price };
  });

  const freeOverError =
    freeOver.trim() !== "" && inputToCents(freeOver) === null
      ? "Enter an order value like 150 — or leave it blank for no free-shipping line."
      : "";
  const policyError = policyErrors(policy);
  const valid =
    drafts.length > 0 &&
    errors.every((row) => !row.upTo && !row.price) &&
    !freeOverError &&
    !policyError.shipsTo &&
    !policyError.days &&
    !policyError.returnsPath;

  function patchPolicy(change: Partial<PolicyDraft>) {
    setPolicy({ ...policy, ...change });
    setDirty(true);
  }

  function mutate(next: TierDraft[]) {
    setDrafts(next);
    setDirty(true);
  }

  function patch(index: number, change: Partial<TierDraft>) {
    mutate(drafts.map((d, i) => (i === index ? { ...d, ...change } : d)));
  }

  function addBand() {
    // The bands keep their item-count order, so a new one is NOT put on top (ADR-0105 rule 5
    // exempts a list whose order is the content: band 1 is the smallest box).
    // A new band is inserted BEFORE the open-ended one, which stays last: the merchant is
    // splitting the top of the table, not appending past infinity.
    const open = drafts.length ? drafts[drafts.length - 1] : { upTo: "", price: "0.00" };
    const bounded = drafts.slice(0, -1);
    const lastBounded = bounded.length ? parseCount(bounded[bounded.length - 1].upTo) : 0;
    const suggested = lastBounded === null ? "" : String(lastBounded + 2);
    mutate([...bounded, { upTo: suggested, price: open.price }, open]);
  }

  function remove(index: number) {
    mutate(drafts.filter((_, i) => i !== index));
  }

  async function save() {
    setSaving(true);
    try {
      const result = await putShippingConfig({
        tiers: drafts.map((draft, index) => ({
          // Validity is gated before this runs, so the fallbacks are unreachable rather
          // than a silent value nobody typed.
          min_items: fromOf(drafts, index) ?? 1,
          max_items:
            index === drafts.length - 1 ? null : (parseCount(draft.upTo) ?? 1),
          cents: inputToCents(draft.price) ?? 0,
        })),
        free_over_cents: freeOver.trim() === "" ? null : inputToCents(freeOver),
        ships_to_country: policy.shipsTo.trim() === "" ? null : policy.shipsTo.trim().toUpperCase(),
        return_policy_category: policy.category === "" ? null : policy.category,
        return_days: policy.category === "finite" ? Number(policy.days.trim()) : null,
        returns_path: policy.returnsPath.trim() === "" ? null : policy.returnsPath.trim(),
        gift_enabled: gift,
        gift_placeholder: giftPlaceholder.trim() === "" ? null : giftPlaceholder.trim(),
      });
      if (result.ok) {
        // Re-seed from the SERVER's view so what is shown is what is stored.
        setConfig(result.config);
        setDrafts(toDrafts(result.config));
        setFreeOver(
          result.config.free_over_cents === null ? "" : centsToInput(result.config.free_over_cents),
        );
        setPolicy(toPolicy(result.config));
        setGift(result.config.gift_enabled === true);
        setGiftPlaceholder(result.config.gift_placeholder ?? "");
        setDirty(false);
        toast({ message: "Shipping settings saved.", tone: "success" });
      } else if (sessionIsExpired()) {
        // The seam is sending the page to /login; keep the bands, show nothing.
        keepDraft(SHIPPING_DRAFT_KEY, { drafts, freeOver, policy, gift, giftPlaceholder });
      } else {
        toast({ message: result.message, tone: "error" });
      }
    } finally {
      setSaving(false);
    }
  }

  // +Band and Save follow the title and pin on scroll (ADR-0105 canon rule 4): the Save acts on
  // the whole panel, bands, free-over line and returns alike, so it must be in view from any of
  // them. Disabled until there is something to save AND it is valid — a button that submits a
  // known-broken table is a lying affordance (PQ-18), and here the lie is a refused checkout.
  return (
    <WorkbenchSection
      title="Shipping"
      actions={
        <>
          <Button variant="text" className={styles.addState} onClick={addBand}>
            +Band
          </Button>
          <Button onClick={save} disabled={!dirty || !valid || saving}>
            {saving ? "Saving…" : "Save shipping settings"}
          </Button>
        </>
      }
    >
      <div className={styles.panel}>
        <p className="tlr-admin-hint">
          Services and events never count toward a band. Until a band exists, physical goods
          cannot be bought — the checkout refuses rather than guessing a rate.
        </p>

        {drafts.length === 0 ? (
          <p className="tlr-admin-hint">No shipping bands yet.</p>
        ) : (
          drafts.map((draft, index) => {
            const last = index === drafts.length - 1;
            const from = fromOf(drafts, index);
            return (
              <div className={styles.row} key={index}>
                {/* "From" is DERIVED (previous "up to" + 1), so it is shown as a value, not
                    offered as a field — a gap or an overlap cannot be typed at all. */}
                <span className={styles.rateCell}>
                  <Label>From</Label>
                  <Value>{from === null ? "—" : String(from)}</Value>
                </span>
                {last ? (
                  <span className={styles.rateCell}>
                    <Label>Up to</Label>
                    <Value>and up</Value>
                  </span>
                ) : (
                  <span className={styles.rateCell}>
                    <TextInput
                      label="Up to"
                      value={draft.upTo}
                      onChange={(next) => patch(index, { upTo: next })}
                      error={errors[index].upTo || undefined}
                    />
                  </span>
                )}
                <span className={styles.rateCell}>
                  {/* Money is TEXT, not the NumberInput primitive — that one parses with
                      `parseInt`, so "7.50" becomes 7 as it is typed. */}
                  <TextInput
                    label="Shipping"
                    value={draft.price}
                    onChange={(next) => patch(index, { price: next })}
                    error={errors[index].price || undefined}
                  />
                </span>
                <DeleteButton label={`Remove band ${index + 1}`} onClick={() => remove(index)} />
              </div>
            );
          })
        )}

        {/* BACKLOG-0197 — the free-over line. Judged at the till on the DISCOUNTED value of the
            physical goods, so a code cannot carry a cart over it and a service cannot either.
            The public storefront quotes it, so the strip's caption and the checkout can say
            one number. Blank = no line. */}
        <div className={styles.row}>
          <span className={styles.freeOverCell}>
            <TextInput
              label="Free shipping from"
              value={freeOver}
              onChange={(next) => {
                setFreeOver(next);
                setDirty(true);
              }}
              error={freeOverError || undefined}
            />
          </span>
        </div>
        <p className="tlr-admin-hint">
          An order of exactly this amount ships free. Counted on what the buyer pays for the
          goods that ship, after any discount. Leave it blank and shipping is only ever free by
          a coupon.
        </p>

        {/* BACKLOG-0220 — where the shop ships and how it takes returns. Only what is stated
            here reaches a product's structured data; a blank says nothing there. */}
        <div className={styles.row}>
          <span className={styles.freeOverCell}>
            <TextInput
              label="Ships to (country code)"
              value={policy.shipsTo}
              onChange={(next) => patchPolicy({ shipsTo: next })}
              error={policyError.shipsTo || undefined}
            />
          </span>
          <span className={styles.freeOverCell}>
            <Select
              label="Returns"
              value={policy.category}
              placeholder="Not stated"
              options={RETURN_OPTIONS}
              onChange={(next) =>
                patchPolicy({ category: next as PolicyDraft["category"], days: next === "finite" ? policy.days : "" })
              }
            />
          </span>
          {policy.category === "finite" ? (
            <span className={styles.freeOverCell}>
              <TextInput
                label="Days to return"
                value={policy.days}
                onChange={(next) => patchPolicy({ days: next })}
                error={policyError.days || undefined}
              />
            </span>
          ) : null}
          <span className={styles.freeOverCell}>
            <TextInput
              label="Returns page"
              value={policy.returnsPath}
              onChange={(next) => patchPolicy({ returnsPath: next })}
              error={policyError.returnsPath || undefined}
            />
          </span>
        </div>
        <p className="tlr-admin-hint">
          Product pages tell search engines what one item costs to ship and your return policy
          — only what you state here. Leave the country blank and they say nothing about either.
        </p>

        {/* BACKLOG-0325 — the buyer may mark a parcel as a gift and write the card; the owner
            writes it by hand. Saved with the rest of the panel; no fee in v1. */}
        <div className={styles.row}>
          <Checkbox
            id="tlr-shipping-gift"
            label={ORDERS_WORDS.giftOffer}
            value={gift}
            onChange={(next) => {
              setGift(next);
              setDirty(true);
            }}
          />
        </div>
        {/* BACKLOG-0370 — the shop's words for the card box. Its own placeholder is the default, so
            a blank field shows what the buyer will read. */}
        {gift ? (
          <div className={styles.row}>
            <span className={styles.freeOverCell}>
              <TextInput
                id="tlr-shipping-gift-placeholder"
                label={ORDERS_WORDS.giftPlaceholder}
                value={giftPlaceholder}
                placeholder={ORDERS_WORDS.giftPlaceholderDefault}
                maxLength={80}
                onChange={(next) => {
                  setGiftPlaceholder(next);
                  setDirty(true);
                }}
              />
            </span>
          </div>
        ) : null}
      </div>
    </WorkbenchSection>
  );
}
