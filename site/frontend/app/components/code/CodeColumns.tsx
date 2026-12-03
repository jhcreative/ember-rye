import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { DragHandle, Segmented, type SegmentedOption } from "../primitives";
import { CodeColumn } from "./CodeColumn";
import { CodeEditor, type CodeLanguage } from "./CodeEditor";
import {
  CODE_KEYS,
  type CodeKey,
  type Widths,
  type Collapsed,
  boundaryBounds,
  boundaryKeys,
  rebalance,
  canDrag,
  fitWidths,
  equalThirds,
  SUBTAB_BELOW,
} from "./code-rebalance";
import { readCodePrefs, writeCodePrefs } from "./code-prefs";
import { codeBoxHeight } from "./code-height";
import "./code-columns.scss";

interface FieldLike {
  value: string;
  onChange: (next: string) => void;
}

interface CodeColumnsProps {
  /** The three page buffers, each a useForm field binding (`form.field("html")`, …). */
  buffers: Record<CodeKey, FieldLike>;
  /** Cmd/Ctrl+S inside any editor → the page save. */
  onSave?: () => void;
  /** BACKLOG-0437: an INLINE editor (Code block, Text Hero code slot) starts short and grows
   *  with its code, to 420px. Off, the columns fill their parent (page Code mode). */
  grow?: boolean;
  /** BACKLOG-0437: focus this column's editor with the caret here once it is built. The owner
   *  clears it on `onCaretApplied`, so a later rebuild (a tab switch, a resize across the
   *  narrow breakpoint) never places it again. */
  caretAt?: { key: CodeKey; lineNumber: number; column: number };
  onCaretApplied?: () => void;
}

// The chrome above the editors before the first measure: a column header and its borders.
const ASSUMED_CHROME = 29;

const META: Record<CodeKey, { title: string; language: CodeLanguage }> = {
  html: { title: "HTML", language: "html" },
  scss: { title: "SCSS", language: "scss" },
  js: { title: "JS", language: "javascript" },
};

// A desktop-width assumption before the first measure (SSR + first paint) so the
// three-column layout renders immediately on the recommended-wide editor; the
// ResizeObserver corrects it (and flips to sub-tab when actually narrow).
const ASSUMED_ROW = 1024;

// CodeColumns — the three-column Code composition (instance 2 of the DragHandle
// primitive), DECOUPLED from the handle: it owns column widths / collapse / sub-tab,
// the localStorage tool-pref, and the breakpoint; the dividers are plain DragHandles
// fed `min`/`max` numbers from the pairwise bounds. Below SUBTAB_BELOW it falls back to
// a single editor behind a Segmented language strip.
export function CodeColumns({ buffers, onSave, grow = false, caretAt, onCaretApplied }: CodeColumnsProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowW, setRowW] = useState(ASSUMED_ROW);
  const [widths, setWidths] = useState<Widths>(() => equalThirds(ASSUMED_ROW));
  const [collapsed, setCollapsed] = useState<Collapsed>({ html: false, scss: false, js: false });
  const [activeSubTab, setActiveSubTab] = useState<CodeKey>("html");
  const hydrated = useRef(false);
  // Grow mode (0437): each editor's content height as Monaco reports it, and the chrome the
  // DOM measures between the box's edge and the editors (headers, the language strip, borders).
  const [contentH, setContentH] = useState<Record<CodeKey, number>>({ html: 0, scss: 0, js: 0 });
  const [chrome, setChrome] = useState(ASSUMED_CHROME);
  // One stable reporter per column, so CodeEditor's ref-routed callback never churns.
  const reportHeight = useMemo(() => {
    const report = (k: CodeKey) => (px: number) =>
      setContentH((h) => (h[k] === px ? h : { ...h, [k]: px }));
    return { html: report("html"), scss: report("scss"), js: report("js") };
  }, []);

  // Restore the persisted prefs AFTER mount (server + first client render use defaults →
  // no hydration mismatch). Mirrors useForm's sessionStorage restore.
  useEffect(() => {
    const p = readCodePrefs();
    setWidths(p.widths);
    setCollapsed(p.collapsed);
    setActiveSubTab(p.activeSubTab);
    hydrated.current = true;
  }, []);

  // A new Code block's caret goes in its HTML, so the narrow layout opens on that tab (Cesar's
  // final review M-A). It FOLLOWS the prop: the block asks for the caret in an effect after mount,
  // so a key read once at creation was always empty, the author's persisted tab (SCSS, JS) opened,
  // the caret waited, and tapping HTML later placed it and opened the phone's keyboard. Declared
  // after the restore above, so on a shared mount it wins.
  const caretTab = caretAt?.key;
  useEffect(() => {
    if (caretTab) setActiveSubTab(caretTab);
  }, [caretTab]);

  // Persist on change, but only once the restore has run (don't clobber stored prefs
  // with the SSR defaults on the very first commit).
  useEffect(() => {
    if (!hydrated.current) return;
    writeCodePrefs({ widths, collapsed, activeSubTab });
  }, [widths, collapsed, activeSubTab]);

  // Track the row's content width — drives the sub-tab breakpoint and the width fit.
  useEffect(() => {
    const el = rowRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0) setRowW(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const subtab = rowW < SUBTAB_BELOW;

  // The box grows TOGETHER, to the tallest column (John, 2026-10-17). A collapsed column is a
  // strip whose wrapped text is absurdly tall and is not being read, so it does not count; on
  // the narrow layout only the open tab does.
  const visibleKeys = subtab ? [activeSubTab] : CODE_KEYS.filter((k) => !collapsed[k]);
  const growStyle = grow
    ? { height: codeBoxHeight(visibleKeys.map((k) => contentH[k]), chrome) }
    : undefined;
  const rootClass = (base: string) => (grow ? `${base} tlr-code-columns--grow` : base);
  const boxHeight = growStyle?.height;

  // The chrome is the box's height less an editor body's. It is constant for a layout, so a box
  // sized from it settles in one pass (the body absorbs the change, not the chrome); it is
  // re-read when the layout flips between columns and the narrow tab strip.
  useEffect(() => {
    const el = rowRef.current;
    const body = el?.querySelector<HTMLElement>(".tlr-code-col-body, .tlr-code-subtab-body");
    if (!grow || !el || !body) return;
    const c = el.offsetHeight - body.clientHeight;
    if (c >= 0) setChrome((prev) => (Math.abs(c - prev) >= 1 ? c : prev));
  }, [grow, subtab, boxHeight]);

  const caretFor = (k: CodeKey) =>
    caretAt?.key === k ? { lineNumber: caretAt.lineNumber, column: caretAt.column } : undefined;

  // Rendered widths derive purely from stored widths + collapse + room — no resize
  // feedback loop (we never write `widths` from the ResizeObserver).
  const render = useMemo(() => fitWidths(widths, collapsed, rowW), [widths, collapsed, rowW]);

  function onDividerChange(boundary: number, nextLeft: number) {
    setWidths((w) => rebalance(fitWidths(w, collapsed, rowW), boundary, nextLeft));
  }
  function toggleCollapse(key: CodeKey) {
    setCollapsed((c) => ({ ...c, [key]: !c[key] }));
  }

  if (subtab) {
    const opts: SegmentedOption<CodeKey>[] = CODE_KEYS.map((k) => ({
      value: k,
      label: META[k].title,
    }));
    const k = activeSubTab;
    return (
      <div ref={rowRef} className={rootClass("tlr-code-columns tlr-code-columns--subtab")} style={growStyle}>
        <Segmented
          label="Code language"
          options={opts}
          value={k}
          onChange={setActiveSubTab}
        />
        <div className="tlr-code-subtab-body">
          <CodeEditor
            value={buffers[k].value}
            language={META[k].language}
            onChange={buffers[k].onChange}
            onSave={onSave}
            ariaLabel={`${META[k].title} source`}
            onContentHeight={grow ? reportHeight[k] : undefined}
            caretAt={caretFor(k)}
            onCaretApplied={onCaretApplied}
          />
        </div>
      </div>
    );
  }

  return (
    <div ref={rowRef} className={rootClass("tlr-code-columns")} style={growStyle}>
      <div className="tlr-code-row">
        {CODE_KEYS.map((key, i) => (
          <Fragment key={key}>
            <CodeColumn
              title={META[key].title}
              language={META[key].language}
              value={buffers[key].value}
              onChange={buffers[key].onChange}
              onSave={onSave}
              collapsed={collapsed[key]}
              onToggleCollapse={() => toggleCollapse(key)}
              width={render[key]}
              onContentHeight={grow ? reportHeight[key] : undefined}
              caretAt={caretFor(key)}
              onCaretApplied={onCaretApplied}
            />
            {i < CODE_KEYS.length - 1 ? (
              <DragHandle
                value={render[boundaryKeys(i)[0]]}
                min={boundaryBounds(render, i).min}
                max={boundaryBounds(render, i).max}
                onChange={(n) => onDividerChange(i, n)}
                ariaLabel={`Resize ${META[boundaryKeys(i)[0]].title} and ${META[boundaryKeys(i)[1]].title} columns`}
                disabled={!canDrag(collapsed, i)}
                step={16}
                shiftStep={64}
              />
            ) : null}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
