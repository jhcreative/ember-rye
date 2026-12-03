// VariantsEditor — the Commerce tab's OPTION SETS and the matrix they imply (BACKLOG-0177,
// John 2026-09-17: "does workbench support configuring 2 variants?" — it did not; the API and
// the storefront did). The pure rules live in `variants-model.ts`; this file is the surface.
//
// WHAT THE AUTHOR DOES. Names up to two option sets ("metal": sterling silver, gold vermeil;
// "length": 16", 18") as chips. The matrix beneath is GENERATED from them — one row per
// combination (AC-M2g.08) — and each row takes what only the author knows: a price (blank
// inherits the sellable's, AC-M2g.09) and, on a counted facet, a count (AC-M2g.10). A service
// shows no count column. Removing a value removes its rows; the chip says what stock it takes
// with it, so the author reads the consequence before the click (PQ-26: a consequence the
// control cannot show).
//
// VARIATIONS (ECOM-VAR-01). A value chip can carry a PICTURE — set once per value, shown for
// every combination that includes it — through the same shared ImagePicker the cover uses. And
// a set can be switched off "Counts stock": it then adjusts the price ("engraving: initials
// +$10") and contributes no axis to the matrix, so ten pendants stay ten pendants. The pure
// rules — what makes a row, what the write carries — live in `variants-model.ts`.
//
// PERSISTENCE is the Commerce tab's discipline (FORMS-02): a 900ms debounce once the draft
// differs from what was saved AND is whole (`draftProblem` null — an incomplete set never
// reaches the backend, PQ-21), a flush on unmount, a LOUD failure with the API's own words.
// The save is the WHOLE set, through `PUT /sellables/{id}/variants`: the tab says so in one
// sentence, because "replace" is the consequence the author cannot see.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../../components/primitives/Button";
import { Checkbox } from "../../components/primitives/Checkbox";
import { Cluster } from "../../components/primitives/Cluster";
import { useImagePicker } from "../../components/primitives/ImagePicker";
import { Label } from "../../components/primitives/Label";
import { NumberInput } from "../../components/primitives/NumberInput";
import { TextInput } from "../../components/primitives/TextInput";
import { useToast } from "../../components/primitives/Toast";
import { Value } from "../../components/primitives/Value";
import { DRAFT_KEYS, putVariants, type SellableRead } from "./ecom-api";
import { keepDraft, sessionIsExpired, takeDraft } from "../../lib/session-expired";
import styles from "./VariantsEditor.module.scss";
import {
  MAX_OPTION_SETS,
  comboKey,
  combinations,
  countSum,
  draftFromRead,
  draftProblem,
  setCounts,
  setCountsTo,
  setValueDetail,
  stockBehind,
  toDecorationsWrite,
  toVariantsWrite,
  type VariantsDraft,
} from "./variants-model";

interface VariantsEditorProps {
  pageId: string;
  read: SellableRead;
  /** The facet counts its rows (physical good / event) or not (service). */
  counted: boolean;
  /** The sellable's own price, shown as each row's placeholder — what a blank inherits. */
  basePrice: string;
  /** Reports the matrix's summary so the tab can show the sellable-level count as the rows'
   *  sum while variants exist (AC-M2g.11). `null` when there are no variants. */
  onSummary: (summary: { rows: number; countSum: number | null } | null) => void;
}

export function VariantsEditor({ pageId, read, counted, basePrice, onSummary }: VariantsEditorProps) {
  const toast = useToast();
  const pickImage = useImagePicker();
  const [draft, setDraft] = useState<VariantsDraft>(() => draftFromRead(read));
  const [message, setMessage] = useState<string | null>(null);
  // Per-set "new value" text, outside the draft: typing a value is not yet a change to the set.
  const [pending, setPending] = useState<string[]>(["", ""]);

  const saved = useRef<VariantsDraft>(draft);
  const lastAttempt = useRef<VariantsDraft | null>(null);
  const latest = useRef<VariantsDraft>(draft);
  latest.current = draft;

  const problem = draftProblem(draft, counted);
  const combos = useMemo(() => combinations(draft.sets), [draft.sets]);

  // A draft kept across a login bounce (BACKLOG-0193) — taken once on mount; `saved` keeps
  // the server's value, so the restored draft is dirty and autosaves as soon as it is valid.
  useEffect(() => {
    const kept = takeDraft<VariantsDraft>(DRAFT_KEYS.variants(pageId));
    if (kept) setDraft(kept);
  }, [pageId]);

  useEffect(() => {
    onSummary(combos.length > 0 ? { rows: combos.length, countSum: countSum(draft) } : null);
  }, [combos, draft, onSummary]);

  const save = useCallback(
    async (value: VariantsDraft) => {
      lastAttempt.current = value;
      const result = await putVariants(
        pageId,
        toVariantsWrite(value, counted),
        toDecorationsWrite(value),
      );
      if (result.ok) {
        saved.current = value;
        setMessage(null);
        toast({ dedupeKey: "variants-save", tone: "success", message: "Saved" });
        return;
      }
      if (sessionIsExpired()) {
        // The seam is sending the page to /login; keep the matrix, show nothing.
        keepDraft(DRAFT_KEYS.variants(pageId), value);
        return;
      }
      setMessage(result.message);
      toast({ dedupeKey: "variants-save", tone: "error", message: result.message });
    },
    [pageId, counted, toast],
  );

  useEffect(() => {
    if (draft === saved.current || draft === lastAttempt.current) return;
    if (draftProblem(draft, counted) !== null) return; // incomplete never reaches the backend
    const timer = setTimeout(() => void save(draft), 900);
    return () => clearTimeout(timer);
  }, [draft, counted, save]);

  useEffect(
    () => () => {
      const value = latest.current;
      if (value !== saved.current && value !== lastAttempt.current && draftProblem(value, counted) === null) {
        void save(value);
      }
    },
    [save, counted],
  );

  // ── Set edits ─────────────────────────────────────────────────────────────────────────
  const setKey = (i: number, key: string) =>
    setDraft((d) => ({ ...d, sets: d.sets.map((s, j) => (j === i ? { ...s, key } : s)) }));
  const addSet = () =>
    setDraft((d) => (d.sets.length >= MAX_OPTION_SETS ? d : { ...d, sets: [...d.sets, { key: "", values: [] }] }));
  const removeSet = (i: number) =>
    setDraft((d) => ({ ...d, sets: d.sets.filter((_, j) => j !== i) }));
  const addValue = (i: number) => {
    const value = pending[i]?.trim() ?? "";
    if (value === "") return;
    setDraft((d) => {
      const set = d.sets[i];
      if (!set || set.values.some((v) => v.toLowerCase() === value.toLowerCase())) return d;
      return { ...d, sets: d.sets.map((s, j) => (j === i ? { ...s, values: [...s.values, value] } : s)) };
    });
    setPending((p) => p.map((v, j) => (j === i ? "" : v)));
  };
  const removeValue = (i: number, value: string) =>
    setDraft((d) => ({ ...d, sets: d.sets.map((s, j) => (j === i ? { ...s, values: s.values.filter((v) => v !== value) } : s)) }));
  const setRow = (key: string, patch: Partial<{ price: string; count: number | null }>) =>
    setDraft((d) => {
      const current = d.rows[key] ?? { price: "", count: null };
      return { ...d, rows: { ...d.rows, [key]: { ...current, ...patch } } };
    });
  // ── Variations (ECOM-VAR-01) ──────────────────────────────────────────────────────────
  const choosePicture = async (i: number, value: string) => {
    const r = await pickImage({ metadata: "none", title: `Picture — ${value}` });
    if (!r) return;
    setDraft((d) => setValueDetail(d, i, value, { image: r.media_id }));
  };
  const removePicture = (i: number, value: string) =>
    setDraft((d) => setValueDetail(d, i, value, { image: null }));
  const setDelta = (i: number, value: string, delta: string) =>
    setDraft((d) => setValueDetail(d, i, value, { delta }));
  const anyPicture = draft.sets.some((s) => Object.values(s.details ?? {}).some((d) => d.image));
  const priceOnly = draft.sets.find((s) => !setCounts(s)) ?? null;

  return (
    <div className={styles.section} data-testid="variants-editor">
      {/* The add control follows its title (ADR-0105 canon rule 4): "+Second option set" sat
          under the sets, below the fold once the first set had values. A second set is still
          APPENDED: "Option" then "Second option" is the order the matrix and the buyer read. */}
      <div className="tlr-admin-field-stack">
        <Label>Option sets</Label>
        {draft.sets.length < MAX_OPTION_SETS ? (
          <Button variant="text" className="tlr-view-link" onClick={addSet}>
            {draft.sets.length === 0 ? "+Option set" : "+Second option set"}
          </Button>
        ) : null}
      </div>

      {draft.sets.map((set, i) => (
        <div key={i} className={styles.set} data-testid={`option-set-${i}`}>
          <Cluster gap="wide">
            <div className={styles.keyField}>
              <TextInput
                label={i === 0 ? "Option" : "Second option"}
                placeholder={i === 0 ? "metal" : "length"}
                value={set.key}
                onChange={(next) => setKey(i, next)}
              />
            </div>
            <div className={styles.valueField}>
              <TextInput
                label="Add a value"
                placeholder={i === 0 ? "sterling silver" : '16"'}
                value={pending[i] ?? ""}
                onChange={(next) => setPending((p) => p.map((v, j) => (j === i ? next : v)))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addValue(i);
                  }
                }}
              />
            </div>
            <Button variant="text" className="tlr-view-link" onClick={() => addValue(i)}>
              +Value
            </Button>
            <Button variant="text" className="tlr-view-link" onClick={() => removeSet(i)}>
              Remove set
            </Button>
          </Cluster>
          {counted ? (
            <Checkbox
              id={`variants-set-${i}-counts`}
              label="Counts stock"
              value={setCounts(set)}
              onChange={(next) => setDraft((d) => setCountsTo(d, i, next))}
            />
          ) : null}
          {set.values.length > 0 ? (
            <div className="tlr-tags-block-chips" role="list" aria-label={`${set.key || "Option"} values`}>
              {set.values.map((v) => {
                const behind = counted && setCounts(set) ? stockBehind(draft, i, v) : 0;
                const image = set.details?.[v]?.image ?? null;
                return (
                  <span key={v} className="tlr-tag-chip tlr-tag-chip--editable" role="listitem">
                    {image ? (
                      <img
                        className={styles.chipThumb}
                        src={`/api/media/${image}?w=300`}
                        alt=""
                        data-testid={`value-picture-${v}`}
                      />
                    ) : null}
                    <span className="tlr-tag-chip-name">{v}</span>
                    <button
                      type="button"
                      className={`tlr-tag-chip-count ${styles.chipAction}`}
                      onClick={() => (image ? removePicture(i, v) : void choosePicture(i, v))}
                      aria-label={image ? `Remove picture — ${v}` : `Add picture — ${v}`}
                    >
                      {image ? "no picture" : "+picture"}
                    </button>
                    <button
                      type="button"
                      className="tlr-tag-chip-count tlr-tag-chip-x"
                      onClick={() => removeValue(i, v)}
                      aria-label={
                        behind > 0
                          ? `Remove ${v} — drops ${behind} in stock across its combinations`
                          : `Remove ${v}`
                      }
                      title={behind > 0 ? `Removing drops ${behind} in stock` : undefined}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          ) : null}
          {!setCounts(set) && set.values.length > 0 ? (
            <div className={styles.adjustments} role="table" aria-label={`${set.key || "Option"} adjustments`}>
              <div className={styles.matrixHead} role="row">
                <span role="columnheader">{set.key || "Value"}</span>
                <span role="columnheader">Adds</span>
              </div>
              {set.values.map((v) => (
                <div key={v} className={styles.matrixRow} role="row" data-testid="adjustment-row">
                  <span role="cell">
                    <Value variant="readonly">{v}</Value>
                  </span>
                  <span role="cell" className={styles.priceCell}>
                    <TextInput
                      label={`Adds — ${v}`}
                      hideLabel
                      placeholder="0.00"
                      value={set.details?.[v]?.delta ?? ""}
                      onChange={(next) => setDelta(i, v, next)}
                    />
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ))}

      {combos.length > 0 ? (
        <div className={styles.matrix} role="table" aria-label="Combinations">
          <div className={styles.matrixHead} role="row">
            <span role="columnheader">Combination</span>
            <span role="columnheader">Price</span>
            {counted ? <span role="columnheader">Count</span> : null}
          </div>
          {combos.map((combo) => {
            const key = comboKey(combo);
            const row = draft.rows[key] ?? { price: "", count: null };
            return (
              <div key={key} className={styles.matrixRow} role="row" data-testid="variant-row">
                <span role="cell">
                  <Value variant="readonly">{combo.join(" · ")}</Value>
                </span>
                <span role="cell" className={styles.priceCell}>
                  <TextInput
                    label={`Price — ${combo.join(" · ")}`}
                    hideLabel
                    placeholder={basePrice}
                    value={row.price}
                    onChange={(next) => setRow(key, { price: next })}
                  />
                </span>
                {counted ? (
                  <span role="cell">
                    <NumberInput
                      ariaLabel={`Count — ${combo.join(" · ")}`}
                      min={0}
                      value={row.count}
                      onChange={(n) => setRow(key, { count: n })}
                    />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {/* PQ-26: the two consequences the controls cannot show — what a blank price means, and
          that the save replaces the set. And the API's refusal, verbatim, when there is one. */}
      {combos.length > 0 ? (
        <p className="tlr-admin-hint">
          A blank price inherits {basePrice || "the sellable's price"}. Saving replaces every
          combination; a value removed here is no longer sold.
        </p>
      ) : null}
      {priceOnly ? (
        <p className="tlr-admin-hint">
          “{priceOnly.key || "This set"}” adds to the price of whichever combination is chosen and
          never changes a count — a buyer must pick one of its values.
        </p>
      ) : null}
      {anyPicture ? (
        <p className="tlr-admin-hint">
          A value's picture replaces the cover on the product page and in the cart for every
          combination that includes it.
        </p>
      ) : null}
      {problem && draft !== saved.current ? (
        <p className="tlr-admin-hint" role="status">
          {problem}
        </p>
      ) : null}
      {message ? (
        <p className="tlr-admin-hint" role="alert">
          {message}
        </p>
      ) : null}
    </div>
  );
}
