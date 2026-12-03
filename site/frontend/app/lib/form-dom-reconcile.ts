// Reconcile a controlled form's state with what is actually IN the fields at submit.
//
// WHY THIS EXISTS. `useForm` is deliberately controlled — "the form owns all state" — and
// submitted the state it owned. That is right for every value a human types, because typing
// goes through `onChange`. It is wrong for a value written NATIVELY into the input, and the
// commonest writer of those is a password manager: Chrome's autofill sets `input.value`
// directly, which does not reliably reach React.
//
// The result was a login that sent a password the user had never typed — the box showed one
// value, the request carried a stale one React had captured earlier, and the server said
// "Invalid email or password", which was true of what it received and a lie about what the
// person did (John, 2026-08-13).
//
// Same root cause this tree has already paid for twice: React 19's synthetic `onBeforeInput`
// not firing for a native `beforeinput`, and the browser-automation note that `form_input`
// does not fire React state while typing does. A password manager IS `form_input`, and it is
// the normal way people log in.
//
// WHY IT LIVES HERE AND NOT IN THE HOOK. vitest runs node-only in this tree with no jsdom and
// no React hook testing, so logic inside `useForm` is testable only through a browser. Taking
// `FormData` entries rather than an `HTMLFormElement` keeps this a pure function over an
// iterable — the hook does the one DOM touch and this holds the rule.

/** A `FormData` entry value: a string for a normal input, a `File` for an upload. */
type EntryValue = string | { name: string };

/**
 * Return `current` with any STRING field replaced by the form's value for the same key.
 *
 * Scoped to strings deliberately. A `number`, an array or a nested object has no faithful
 * `FormData` representation here, and a blind merge would flatten a `fieldArray` into the
 * string `"[object Object]"` — a data-loss bug traded for an autofill one. A field the form
 * does not carry (no `name`, or not rendered) is left exactly as state has it.
 *
 * Returns the SAME object when nothing differs, so a caller can use identity to decide
 * whether anything needs re-rendering.
 */
export function reconcileStringFields<T extends Record<string, unknown>>(
  current: T,
  entries: Iterable<readonly [string, EntryValue]>,
): T {
  const fromDom = new Map<string, string>();
  for (const [key, value] of entries) {
    // A File has no business overwriting a string field, and `FormData` yields the LAST
    // value for a repeated name — which is what a browser submits, so we match it.
    if (typeof value === "string") fromDom.set(key, value);
  }

  let next = current;
  for (const key of Object.keys(current)) {
    if (typeof current[key] !== "string") continue;
    if (!fromDom.has(key)) continue;
    const domValue = fromDom.get(key) as string;
    if (domValue === current[key]) continue;
    if (next === current) next = { ...current };
    (next as Record<string, unknown>)[key] = domValue;
  }
  return next;
}
