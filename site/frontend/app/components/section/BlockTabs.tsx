import { useRef, type KeyboardEvent } from "react";

import styles from "../primitives/Tab.module.scss";
import type { BlockTab } from "../../lib/section/block-choices";

// The New Panel's tab row (BACKLOG-0349 AC-2, AC-4). The Tab primitive's look, and not the primitive:
// Tab is routed navigation and says so to a screen reader, and these swap choices in one panel, which
// IS the ARIA tabs pattern. So a real tablist: roving tabindex, arrows move and select, Home and End.
export function blockTabId(id: string): string {
  return `tlr-add-tab-${id}`;
}
export const BLOCK_PANEL_ID = "tlr-add-tabpanel";

export function BlockTabs({
  tabs,
  active,
  onSelect,
}: {
  tabs: readonly BlockTab[];
  active: string;
  onSelect: (id: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  function move(to: number) {
    const next = tabs[(to + tabs.length) % tabs.length];
    onSelect(next.id);
    row.current?.querySelector<HTMLElement>(`#${blockTabId(next.id)}`)?.focus();
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.findIndex((t) => t.id === active);
    const target = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    move(target);
  }
  return (
    <div
      ref={row}
      role="tablist"
      aria-label="Block types"
      className={`${styles.bar} tlr-add-tabs`}
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={blockTabId(tab.id)}
            aria-selected={selected}
            aria-controls={BLOCK_PANEL_ID}
            tabIndex={selected ? 0 : -1}
            className={`${styles.tab} ${selected ? styles.active : ""} tlr-add-tab`}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
