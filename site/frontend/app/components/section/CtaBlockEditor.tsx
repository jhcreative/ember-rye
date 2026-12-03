import { type FocusEvent, createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { TextInput } from "../primitives";
import type { Cta } from "../../lib/section/section-model";
import { safeHrefClient } from "../../lib/section/href-client";
import { platformOf } from "../../lib/listen-platforms";
import { ListenIcon } from "./ListenIcon";

// ── The LISTEN ROW in the editor (BACKLOG-0310) ──────────────────────────────────────────────
// The public page draws a listen page's LEAD Section CTAs as platform pills in one row
// (section-render `renderCta`, keyed by an installed module's `leadListenRow`). The Content tab
// asks the SAME predicate and provides the lead Section's 1-based stack position here; the
// Section editor whose `ordinal` matches is the listen row (it carries `tlr-listen-row`, the
// class the row rule keys on) and hands `listen` to its CTAs, which then draw the SAME pill:
// the same classes, the same `data-platform`, the same icon drawing (ListenIcon ≡ the public
// string, pinned in listen-platforms.test.ts). Null (the default) = no listen row on this page.
export const ListenRowContext = createContext<number | null>(null);

/** True when the Section at stack position `ordinal` is this page's listen row. */
export function useListenRow(ordinal: number | undefined): boolean {
  const lead = useContext(ListenRowContext);
  return lead != null && ordinal === lead;
}

// The CTA content-node editor (ADR-0030 §CTA). It edits the cta via `onChange` (never the
// prose setNode — a cta has no inlines). Both fields use the SAME TextInput primitive.
//
// COLLAPSES LIKE THE INLINE LINK TOOL (John, 2026-07-03): at rest it is JUST the button (no
// standing form wasting space); clicking the button opens the label + link config, and it
// collapses back to the button when focus leaves. A freshly-added / incomplete cta opens in
// edit mode so there's something to fill.
//
// The LINK works like the inline Link tool — the SAME client mirror (`safeHrefClient` =
// core/href.py's rule), the SAME verbatim refusal message (via TextInput's `error`), and the
// SAME rule that an unsafe value NEVER commits: validation is on intent (blur), the model
// href only ever changes to a validated-safe value (or null), so the saved tree can't 422
// and no unsafe destination reaches a public page. The label is capped at the schema's 80.
const MAX_CTA_LABEL = 80;

interface CtaBlockEditorProps {
  cta: Cta;
  onChange: (next: Cta) => void;
  onFocus?: () => void;
  active?: boolean;
  /** Publishes the open editor's root element so the Section can place its controls tab on
   *  this box's top-left. Called with null when the editor collapses back to the button. */
  onRoot?: (el: HTMLDivElement | null) => void;
  /** This CTA sits in the page's listen row (useListenRow): a platform href draws as a pill. */
  listen?: boolean;
}

function isComplete(cta: Cta): boolean {
  return (cta.label ?? "").trim().length > 0 && !!(cta.href ?? "").trim();
}

export function CtaBlockEditor({ cta, onChange, onFocus, active, onRoot, listen }: CtaBlockEditorProps) {
  const label = cta.label ?? "";
  // The pill (BACKLOG-0310): only in the listen row, only for a platform host — read from the
  // COMMITTED href, the one the page will render, never the in-progress draft.
  const platform = listen ? platformOf(cta.href) : null;
  const buttonClass = platform ? "tlr-cta-button tlr-cta-listen" : "tlr-cta-button";
  const icon = platform ? <ListenIcon platform={platform} /> : null;
  const linkId = useId();
  // Open (form shown) vs collapsed (just the button). A new / incomplete cta opens so it can
  // be filled; a complete one rests as the button until clicked.
  const [editing, setEditing] = useState(() => !isComplete(cta));
  const rootRef = useRef<HTMLDivElement>(null);

  // The href INPUT keeps its own draft so an in-progress value isn't erased; the model href
  // updates only on a valid commit (blur). Re-sync if the model href changes from outside.
  const [hrefDraft, setHrefDraft] = useState(cta.href ?? "");
  const [hrefError, setHrefError] = useState<string | undefined>(undefined);
  const lastCommitted = useRef(cta.href ?? "");
  useEffect(() => {
    if ((cta.href ?? "") !== lastCommitted.current) {
      setHrefDraft(cta.href ?? "");
      lastCommitted.current = cta.href ?? "";
    }
  }, [cta.href]);

  // On opening, drop focus into the first field (parity with the inline Link tool opening).
  useEffect(() => {
    if (editing) rootRef.current?.querySelector("input")?.focus();
  }, [editing]);

  function commitHref() {
    const res = safeHrefClient(hrefDraft);
    if (!res.ok) {
      setHrefError(res.message);
      return;
    }
    setHrefError(undefined);
    lastCommitted.current = res.value ?? "";
    onChange({ ...cta, href: res.value });
  }

  function open() {
    setEditing(true);
    onFocus?.();
  }

  // Collapse when focus leaves the whole editor (commit the href on the way out) — the same
  // "done → disappears" behaviour as the inline Link field.
  function onRootBlur(e: FocusEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      commitHref();
      setEditing(false);
    }
  }

  // Publish the open root to the parent AND keep the local ref (focus + blur-containment both
  // read it). One callback ref so the two can never disagree about which node is current.
  function takeRoot(el: HTMLDivElement | null) {
    rootRef.current = el;
    onRoot?.(el);
  }

  // Collapsed — just the button (clicking it opens the config).
  if (!editing) {
    return (
      <div className="tlr-section-cta tlr-cta-collapsed" contentEditable={false}>
        <button type="button" className={buttonClass} data-platform={platform ?? undefined} onClick={open}>
          {icon}
          {label || "Button text"}
        </button>
      </div>
    );
  }

  // Editing — the button preview over the label + link fields.
  return (
    <div
      ref={takeRoot}
      className="tlr-cta-editor"
      contentEditable={false}
      data-active={active || undefined}
      onFocus={onFocus}
      onBlur={onRootBlur}
    >
      <div className="tlr-section-cta tlr-cta-preview" aria-hidden="true">
        <span className={buttonClass} data-platform={platform ?? undefined}>
          {icon}
          {label || "Button text"}
        </span>
      </div>

      <div className="tlr-cta-fields">
        <TextInput
          label="Button text"
          value={label}
          onChange={(v) => onChange({ ...cta, label: v.slice(0, MAX_CTA_LABEL) })}
          placeholder="Book a consultation"
        />
        <TextInput
          id={linkId}
          label="Link"
          type="url"
          value={hrefDraft}
          onChange={(v) => {
            setHrefDraft(v);
            if (hrefError) setHrefError(undefined);
          }}
          onBlur={commitHref}
          error={hrefError}
          placeholder="/contact or https://…"
        />
      </div>
    </div>
  );
}
