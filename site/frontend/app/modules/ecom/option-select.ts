// option-select.ts — the Select primitive's PUBLIC twin (John, 2026-09-17: "build the dropdown
// with our primitive, not the browser default").
//
// The storefront is React-free (ADR-0093), so components/primitives/Select.tsx cannot render
// here. This is the same construct in vanilla parts, dressed on top of the native <select> that
// sellable-body.ts emits:
//
//   • the native <select> STAYS and stays the source of truth — its value is what cart-enhance
//     reads, and a `change` event on it is what re-prices the row. It is hidden from the
//     accessibility tree (aria-hidden, tabindex -1) once the combobox exists, never removed:
//     without JavaScript the page has a working native select.
//   • a <button role="combobox"> is the trigger (same face and edge as the primitive's input),
//     and a <ul role="listbox"> of <li role="option"> is the popup — the WAI-ARIA "select-only
//     combobox" pattern, which is exactly what Select.tsx implements.
//   • keyboard model (PQ-6), identical to Select.tsx: Enter/Space/ArrowDown/ArrowUp open;
//     arrows move the ACTIVE option past disabled ones (wrapping); Home/End; a printable
//     character jumps to the next option starting with it; Enter/Space choose; Escape closes
//     without choosing; Tab closes and moves on. Focus stays on the trigger throughout —
//     `aria-activedescendant` names the active option, so a screen reader follows.
//   • a click outside closes; choosing writes the native select, fires `change`, closes, and
//     returns focus to the trigger.
//
// The pure parts (which option is next, which one a typed letter reaches) are exported and
// unit-tested; the DOM wiring is thin on purpose.

export interface OptionState {
  value: string;
  label: string;
  disabled: boolean;
}

/** The next ENABLED index from `current` in `step` direction, wrapping. -1 if none are enabled. */
export function nextEnabled(options: OptionState[], current: number, step: 1 | -1): number {
  const n = options.length;
  if (n === 0) return -1;
  for (let i = 1; i <= n; i++) {
    const idx = (((current + step * i) % n) + n) % n;
    if (!options[idx].disabled) return idx;
  }
  return -1;
}

/** The first / last enabled index (Home / End). -1 if none. */
export function edgeEnabled(options: OptionState[], which: "first" | "last"): number {
  const order = which === "first" ? options.keys() : [...options.keys()].reverse();
  for (const i of order) if (!options[i].disabled) return i;
  return -1;
}

/** Type-ahead: the next enabled option AFTER `current` whose label starts with `char`
 *  (case-insensitive), wrapping; -1 if none. Typing the same letter again advances. */
export function typeAhead(options: OptionState[], current: number, char: string): number {
  const c = char.toLowerCase();
  const n = options.length;
  for (let i = 1; i <= n; i++) {
    const idx = (current + i) % n;
    const o = options[idx];
    if (!o.disabled && o.label.toLowerCase().startsWith(c)) return idx;
  }
  return -1;
}

// ONE document listener for every dressed select, installed once (Cesar's review, 2026-09-17):
// the earlier cut added a `pointerdown` listener per instance, and core re-applies enhancers
// after a container swap, so each swap would have stacked another listener holding a detached
// wrapper. The open instances register here; a pointer outside all of them closes them.
const OPEN = new Set<{ wrap: HTMLElement; close: () => void }>();
let outsideBound = false;
function bindOutsideOnce(): void {
  if (outsideBound) return;
  outsideBound = true;
  document.addEventListener("pointerdown", (e) => {
    for (const inst of OPEN) {
      if (!inst.wrap.contains(e.target as Node)) inst.close();
    }
  });
}

const POINTER = '<svg class="tlr-select__pointer" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M5 4.13 L5 11.87 L14 8 Z" fill="currentColor"/></svg>';
let seq = 0;

function readOptions(select: HTMLSelectElement): OptionState[] {
  return [...select.options].map((o) => ({ value: o.value, label: o.textContent ?? o.value, disabled: o.disabled }));
}

function upgrade(select: HTMLSelectElement): void {
  const id = `tlr-select-${++seq}`;
  const options = readOptions(select);
  const wrap = document.createElement("div");
  wrap.className = "tlr-select";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "tlr-select__trigger";
  trigger.id = `${id}-trigger`;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `${id}-list`);
  const labelledBy = select.getAttribute("aria-labelledby");
  if (labelledBy) trigger.setAttribute("aria-labelledby", `${labelledBy} ${trigger.id}`);
  const valueEl = document.createElement("span");
  valueEl.className = "tlr-select__value";
  trigger.append(valueEl);
  trigger.insertAdjacentHTML("beforeend", POINTER);

  const list = document.createElement("ul");
  list.className = "tlr-select__listbox";
  list.id = `${id}-list`;
  list.setAttribute("role", "listbox");
  list.hidden = true;
  const items: HTMLLIElement[] = options.map((o, i) => {
    const li = document.createElement("li");
    li.className = "tlr-select__option";
    li.id = `${id}-opt-${i}`;
    li.setAttribute("role", "option");
    li.dataset.index = String(i);
    li.textContent = o.label;
    if (o.disabled) {
      li.setAttribute("aria-disabled", "true");
      li.classList.add("tlr-select__option--disabled");
    }
    list.append(li);
    return li;
  });

  // the native select stays, hidden from AT and the tab order; the combobox speaks for it
  select.setAttribute("aria-hidden", "true");
  select.tabIndex = -1;
  select.classList.add("tlr-select__native");
  select.parentElement?.insertBefore(wrap, select);
  wrap.append(trigger, list, select);

  let active = -1;

  function selectedIndex(): number {
    return options.findIndex((o) => o.value === select.value);
  }
  function paint(): void {
    const sel = selectedIndex();
    valueEl.textContent = sel >= 0 ? options[sel].label : "";
    items.forEach((li, i) => {
      li.setAttribute("aria-selected", i === sel ? "true" : "false");
      li.classList.toggle("tlr-select__option--active", i === active);
    });
    if (active >= 0) trigger.setAttribute("aria-activedescendant", items[active].id);
    else trigger.removeAttribute("aria-activedescendant");
  }
  const instance = { wrap, close };
  function open(): void {
    if (!list.hidden) return;
    list.hidden = false;
    OPEN.add(instance);
    trigger.setAttribute("aria-expanded", "true");
    active = selectedIndex() >= 0 && !options[selectedIndex()].disabled ? selectedIndex() : edgeEnabled(options, "first");
    paint();
  }
  function close(): void {
    if (list.hidden) return;
    list.hidden = true;
    OPEN.delete(instance);
    trigger.setAttribute("aria-expanded", "false");
    active = -1;
    paint();
  }
  function choose(i: number): void {
    if (i < 0 || options[i].disabled) return;
    if (select.value !== options[i].value) {
      select.value = options[i].value;
      // the SAME event the native control fires: cart-enhance re-prices on it and nothing here
      // knows about prices
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    close();
    trigger.focus();
  }

  trigger.addEventListener("click", () => (list.hidden ? open() : close()));
  trigger.addEventListener("keydown", (e: KeyboardEvent) => {
    const k = e.key;
    if (list.hidden) {
      if (k === "Enter" || k === " " || k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); open(); }
      return;
    }
    if (k === "ArrowDown") { e.preventDefault(); active = nextEnabled(options, active, 1); paint(); }
    else if (k === "ArrowUp") { e.preventDefault(); active = nextEnabled(options, active, -1); paint(); }
    else if (k === "Home") { e.preventDefault(); active = edgeEnabled(options, "first"); paint(); }
    else if (k === "End") { e.preventDefault(); active = edgeEnabled(options, "last"); paint(); }
    else if (k === "Enter" || k === " ") { e.preventDefault(); choose(active); }
    else if (k === "Escape") { e.preventDefault(); close(); }
    else if (k === "Tab") { close(); }
    else if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const hit = typeAhead(options, active, k);
      if (hit >= 0) { active = hit; paint(); }
    }
  });
  list.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus on the trigger
  list.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLLIElement>("[role=option]");
    if (li) choose(Number(li.dataset.index));
  });
  list.addEventListener("mousemove", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLLIElement>("[role=option]");
    if (li && !options[Number(li.dataset.index)].disabled) { active = Number(li.dataset.index); paint(); }
  });
  bindOutsideOnce();
  // something else changed the native select (a container swap restored markup, a script) — follow it
  select.addEventListener("change", () => paint());

  paint();
}

/** Dress every variant <select> under `root` that is not dressed yet. Safe to re-run. */
export function enhanceOptionSelects(root: ParentNode): void {
  for (const select of root.querySelectorAll<HTMLSelectElement>(
    "select[data-tlr-variant]:not(.tlr-select__native)",
  )) {
    upgrade(select);
  }
}
