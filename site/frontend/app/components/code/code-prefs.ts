import { type Widths, type Collapsed, type CodeKey, CODE_KEYS } from "./code-rebalance";

// Persisted Code-editor layout — a GLOBAL tool preference (the author's preferred
// column split + collapse state + last sub-tab), not page content. Lives in
// localStorage, decoupled from the per-page form draft (sessionStorage, useForm).

export interface CodePrefs {
  widths: Widths;
  collapsed: Collapsed;
  activeSubTab: CodeKey;
}

const KEY = "tlr.code.columns.v1";

export const DEFAULT_PREFS: CodePrefs = {
  widths: { html: 360, scss: 320, js: 320 },
  collapsed: { html: false, scss: false, js: false },
  activeSubTab: "html",
};

function isKey(v: unknown): v is CodeKey {
  return v === "html" || v === "scss" || v === "js";
}

function mergeNums(v: unknown, fallback: Widths): Widths {
  const o = (v ?? {}) as Record<string, unknown>;
  const out = { ...fallback };
  CODE_KEYS.forEach((k) => {
    const n = o[k];
    if (typeof n === "number" && Number.isFinite(n)) out[k] = n;
  });
  return out;
}

function mergeBools(v: unknown, fallback: Collapsed): Collapsed {
  const o = (v ?? {}) as Record<string, unknown>;
  const out = { ...fallback };
  CODE_KEYS.forEach((k) => {
    const b = o[k];
    if (typeof b === "boolean") out[k] = b;
  });
  return out;
}

/**
 * Read the persisted prefs. SSR-safe (returns defaults when `window` is absent) and
 * tolerant of a corrupt/partial/legacy blob — every missing or malformed field falls
 * back to its default, so an older or hand-edited payload never throws. Mirrors the
 * SSR-guarded restore pattern in useForm.ts.
 */
export function readCodePrefs(): CodePrefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const p = JSON.parse(raw) as Partial<CodePrefs>;
    return {
      widths: mergeNums(p.widths, DEFAULT_PREFS.widths),
      collapsed: mergeBools(p.collapsed, DEFAULT_PREFS.collapsed),
      activeSubTab: isKey(p.activeSubTab) ? p.activeSubTab : DEFAULT_PREFS.activeSubTab,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeCodePrefs(prefs: CodePrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // storage full or disabled — it's only a tool preference; safe to drop.
  }
}
