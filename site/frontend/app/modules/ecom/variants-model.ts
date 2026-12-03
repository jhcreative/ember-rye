// variants-model — the PURE half of the workbench's variants editor (BACKLOG-0177): the
// author's option sets, the matrix they imply, and the whole-set body the API takes. No React,
// no fetch, so vitest covers the rules (the module's component tests are Docker-only — see
// [[reference_no_component_test_tooling]]).
//
// THE SHAPE THE AUTHOR EDITS is two option sets — a key ("metal") and its values ("sterling
// silver", "gold vermeil") — and the matrix is GENERATED from them (AC-M2g.08: "two sets of
// values imply the combinations; the author does not hand-enter every pair"). Each generated
// row carries what only the author can know: an optional price (blank inherits the sellable's,
// AC-M2g.09) and, on a counted facet, a count (AC-M2g.10). Keys and values are entirely the
// author's (AC-M2g.01): nothing here knows the word "Size".
//
// THE SAVE IS THE WHOLE SET (`VariantsIn` replaces): a matrix is one thing, and a partial write
// would leave the storefront selling a combination nobody chose. Removing a value removes its
// rows; the rows' authored numbers travel by combination key, so re-adding a value later starts
// those rows blank rather than resurrecting stale numbers.

import type { SellableRead, VariantWriteRow, VariantsDecorations } from "./ecom-api";
import { centsToInput, inputToCents } from "./money";

/** What one value carries beyond its name (ECOM-VAR-01): a picture, and — on the price-only
 *  set — an adjustment as typed money (`""` = none). */
export interface ValueDraft {
  image: string | null;
  delta: string;
}

export interface OptionSetDraft {
  key: string;
  values: string[];
  /** false = the PRICE-ONLY set (ECOM-VAR-01): its values adjust the price and never fork the
   *  count, so it contributes no matrix axis. Absent = counts (every set did, before). */
  counts?: boolean;
  /** Per value, keyed by the value. Absent = no picture, no adjustment. */
  details?: Record<string, ValueDraft>;
}

/** Does this set fork the count? A set with no `counts` is a counted one. */
export function setCounts(set: OptionSetDraft): boolean {
  return set.counts !== false;
}

/** One generated row's authored numbers, as typed. `price` "" = inherits; `count` null = blank. */
export interface RowDraft {
  price: string;
  count: number | null;
}

export interface VariantsDraft {
  sets: OptionSetDraft[];
  /** Keyed by `comboKey(values)` — survives value reorders and set edits. */
  rows: Record<string, RowDraft>;
}

export type VariantWrite = VariantWriteRow;

/** The set cap the API enforces (`VariantsIn._at_most_two_option_sets`). */
export const MAX_OPTION_SETS = 2;

/** One key for one combination, in set order. `\u0000` cannot appear in an authored value. */
export function comboKey(values: readonly string[]): string {
  return values.join("\u0000");
}

/** The matrix: every combination of the sets' values, first set outermost, author's order.
 *  A set with no values contributes nothing (the matrix is empty until both sets are whole);
 *  a single whole set is a one-dimensional matrix. */
export function combinations(sets: readonly OptionSetDraft[]): string[][] {
  // Only the COUNTED sets make rows: the price-only set rides beside the matrix (ECOM-VAR-01).
  const whole = sets.filter((s) => setCounts(s) && s.key.trim() !== "" && s.values.length > 0);
  if (whole.length === 0) return [];
  return whole.reduce<string[][]>(
    (acc, set) => acc.flatMap((prefix) => set.values.map((v) => [...prefix, v])),
    [[]],
  );
}

/** The editor's draft from the server's read — the authored halves (`price_override_cents`,
 *  `count_available`) rather than the resolved ones, so a saved "inherits" stays blank. */
export function draftFromRead(read: SellableRead): VariantsDraft {
  const sets = read.option_sets.map((s) => {
    const details: Record<string, ValueDraft> = {};
    for (const d of s.details) {
      if (d.image_media_id !== null || d.price_delta_cents !== 0) {
        details[d.value] = {
          image: d.image_media_id,
          delta: d.price_delta_cents === 0 ? "" : centsToInput(d.price_delta_cents),
        };
      }
    }
    const set: OptionSetDraft = { key: s.key, values: [...s.values] };
    if (!s.counts) set.counts = false;
    if (Object.keys(details).length > 0) set.details = details;
    return set;
  });
  const rows: Record<string, RowDraft> = {};
  for (const v of read.variants) {
    rows[comboKey(v.options.map((o) => o.value))] = {
      price: v.price_override_cents == null ? "" : centsToInput(v.price_override_cents),
      count: v.count_available ?? null,
    };
  }
  return { sets, rows };
}

/** What stops the draft from being saved, in the author's words, or null when it can go.
 *  An INCOMPLETE set never reaches the backend (PQ-21): a key with no values, values with no
 *  key, a duplicated key or value, or a counted facet with a blank count. */
export function draftProblem(draft: VariantsDraft, counted: boolean): string | null {
  const active = draft.sets.filter((s) => s.key.trim() !== "" || s.values.length > 0);
  if (active.length > MAX_OPTION_SETS) return "A sellable may have at most two option sets.";
  const keys = new Set<string>();
  for (const s of active) {
    const key = s.key.trim();
    if (key === "") return "Name the option set (for example “metal”) before adding values.";
    if (s.values.length === 0) return `“${key}” needs at least one value.`;
    if (keys.has(key.toLowerCase())) return `“${key}” is used twice.`;
    keys.add(key.toLowerCase());
    const seen = new Set<string>();
    for (const v of s.values) {
      if (v.trim() === "") return `“${key}” has an empty value.`;
      if (seen.has(v.toLowerCase())) return `“${v}” is listed twice under “${key}”.`;
      seen.add(v.toLowerCase());
      const delta = s.details?.[v]?.delta ?? "";
      if (delta.trim() !== "" && inputToCents(delta) == null) {
        return `“${delta}” is not an adjustment (${key} · ${v}).`;
      }
    }
  }
  // At most ONE price-only set (ECOM-VAR-01): the column that names it holds one key.
  if (active.filter((s) => !setCounts(s)).length > 1) {
    return "Only one option set can adjust the price without counting stock.";
  }
  for (const combo of combinations(active)) {
    const row = draft.rows[comboKey(combo)];
    if (row && row.price.trim() !== "" && inputToCents(row.price) == null) {
      return `“${row.price}” is not a price (${combo.join(" · ")}).`;
    }
    if (counted && (row == null || row.count == null)) {
      return `Give ${combo.join(" · ")} a count — every combination is counted on its own.`;
    }
  }
  return null;
}

/** The whole-set body for `PUT /sellables/{id}/variants`. Call only when `draftProblem` is
 *  null. An author with no sets sends `[]`, which removes every variant (the sellable reverts
 *  to its own price and count). */
export function toVariantsWrite(draft: VariantsDraft, counted: boolean): VariantWrite[] {
  const active = draft.sets.filter(
    (s) => setCounts(s) && s.key.trim() !== "" && s.values.length > 0,
  );
  const [first, second] = active;
  if (!first) return [];
  return combinations(active).map((combo) => {
    const row = draft.rows[comboKey(combo)] ?? { price: "", count: null };
    return {
      option_1_key: first.key.trim(),
      option_1_value: combo[0],
      option_2_key: second ? second.key.trim() : null,
      option_2_value: second ? combo[1] : null,
      price_cents: row.price.trim() === "" ? null : inputToCents(row.price),
      count_available: counted ? row.count : null,
    };
  });
}

/** The sum of the rows' counts — what the sellable-level "Units on hand" reads while variants
 *  exist (AC-M2g.11: the count lives on the row that is bought). Null when nothing is counted. */
export function countSum(draft: VariantsDraft): number | null {
  const combos = combinations(draft.sets);
  if (combos.length === 0) return null;
  let sum = 0;
  for (const combo of combos) sum += draft.rows[comboKey(combo)]?.count ?? 0;
  return sum;
}

/** The counts that would be dropped by removing `value` from set `setIndex` — so the editor
 *  can say so in words before the author does it. */
export function stockBehind(draft: VariantsDraft, setIndex: number, value: string): number {
  // `combinations` runs over the COUNTED sets only, so a draft index must be mapped to its
  // position among them (Cesar's cold review #4: with a price-only set first, the draft's
  // index 1 read `combo[1]` — undefined — and every chip said 0 was behind it).
  const set = draft.sets[setIndex];
  if (!set || !setCounts(set)) return 0;
  const countedIndex = draft.sets
    .slice(0, setIndex)
    .filter((s) => setCounts(s) && s.key.trim() !== "" && s.values.length > 0).length;
  let total = 0;
  for (const combo of combinations(draft.sets)) {
    if (combo[countedIndex] === value) total += draft.rows[comboKey(combo)]?.count ?? 0;
  }
  return total;
}

/** The decorations half of the whole-set write (ECOM-VAR-01): every value that carries a
 *  picture or an adjustment, and the price-only set's name. A price-only set's values are
 *  ALL written (they exist nowhere else); a counted set's only where decorated. Call only
 *  when `draftProblem` is null. */
export function toDecorationsWrite(draft: VariantsDraft): VariantsDecorations {
  const active = draft.sets.filter((s) => s.key.trim() !== "" && s.values.length > 0);
  const priceOnly = active.find((s) => !setCounts(s)) ?? null;
  const option_values: VariantsDecorations["option_values"] = [];
  for (const set of active) {
    const key = set.key.trim();
    for (const value of set.values) {
      const detail = set.details?.[value];
      const image = detail?.image ?? null;
      const delta = setCounts(set) ? 0 : (inputToCents(detail?.delta ?? "") ?? 0);
      if (set === priceOnly || image !== null) {
        option_values.push({ key, value, image_media_id: image, price_delta_cents: delta });
      }
    }
  }
  return { option_values, price_only_key: priceOnly ? priceOnly.key.trim() : null };
}

/** Flip a set between counted and price-only. Going price-only drops its axis from the
 *  matrix (the rows' numbers travel by combination key and simply stop being read); going
 *  counted drops its adjustments (a counted value's price is its row's). */
export function setCountsTo(draft: VariantsDraft, index: number, counts: boolean): VariantsDraft {
  return {
    ...draft,
    sets: draft.sets.map((s, j) => {
      if (j !== index) return s;
      const next: OptionSetDraft = { key: s.key, values: s.values };
      if (!counts) next.counts = false;
      if (s.details) {
        const details: Record<string, ValueDraft> = {};
        for (const [value, d] of Object.entries(s.details)) {
          const kept: ValueDraft = { image: d.image, delta: counts ? "" : d.delta };
          if (kept.image !== null || kept.delta !== "") details[value] = kept;
        }
        if (Object.keys(details).length > 0) next.details = details;
      }
      return next;
    }),
  };
}

/** Set one value's decoration; an all-blank decoration is removed rather than kept empty. */
export function setValueDetail(
  draft: VariantsDraft,
  index: number,
  value: string,
  patch: Partial<ValueDraft>,
): VariantsDraft {
  return {
    ...draft,
    sets: draft.sets.map((s, j) => {
      if (j !== index) return s;
      const current = s.details?.[value] ?? { image: null, delta: "" };
      const next = { ...current, ...patch };
      const details = { ...(s.details ?? {}) };
      if (next.image === null && next.delta.trim() === "") delete details[value];
      else details[value] = next;
      const out: OptionSetDraft = { ...s };
      if (Object.keys(details).length > 0) out.details = details;
      else delete out.details;
      return out;
    }),
  };
}
