// footer-fine-print.ts (FOOT-01) — the pure composer for the site footer's fine print panel.
//
// The site-settings row carries `footer_text` as {title, columns[][], lines[]} (plain text,
// validated and capped by the backend). This module turns that into the exact shape root.tsx
// renders, and answers the one question the footer asks: is there anything to show? A panel
// with no title, no column paragraph and no line renders NOTHING — no empty container, no
// stray gap (AC-FOOT.03). Kept pure so vitest can pin it without a DOM.

export interface FooterText {
  title?: string | null;
  columns?: string[][];
  lines?: string[];
}

export interface FinePrint {
  title: string | null;
  columns: string[][]; // only non-empty columns, only non-blank paragraphs
  lines: string[];
}

function clean(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.map((p) => (typeof p === "string" ? p.trim() : "")).filter((p) => p.length > 0);
}

/** null when there is nothing to render; otherwise the trimmed, non-empty panel. */
export function finePrintOf(raw: unknown): FinePrint | null {
  if (!raw || typeof raw !== "object") return null;
  const ft = raw as FooterText;
  const title = typeof ft.title === "string" && ft.title.trim() ? ft.title.trim() : null;
  const columns = (Array.isArray(ft.columns) ? ft.columns : []).map(clean).filter((c) => c.length > 0);
  const lines = clean(ft.lines);
  if (!title && columns.length === 0 && lines.length === 0) return null;
  return { title, columns, lines };
}
