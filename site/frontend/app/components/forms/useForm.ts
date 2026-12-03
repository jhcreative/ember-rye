// useForm — the hand-rolled FormGroup analog (ADR-0017). One hook owns the whole
// form: values, per-field validators, touched/dirty tracking, and a submit that
// gates on validity and hands the caller a COMPLETE, contract-typed JSON object.
//
// The form owns all state; a control is a pure view bound via `{...field(name)}`
// (value+meta down, edits+blur up) — loop-free by construction, the same
// one-way contract TextInput already uses. Validation here is CLIENT-MIRROR ONLY
// (presence, shape, format — instant UX). The backend remains the authority; its
// 422/409 is surfaced verbatim via setError/setFormError (C-3). We never encode a
// business rule in two places.
//
// `T` should be the GENERATED OpenAPI type (e.g. LoginRequest). A field whose key
// or shape doesn't match the contract is a type error, not a runtime surprise —
// forms cannot drift from the API (C-2, DOD-2).
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { reconcileStringFields } from "../../lib/form-dom-reconcile";

// A validator returns an error string, or undefined when the value is acceptable.
// `all` is the full values object so a validator can be cross-field if it must
// (rare — prefer the backend for anything that is a real rule).
export type Validator<V, T> = (value: V, all: T) => string | undefined;
export type Validators<T> = { [K in keyof T]?: Validator<T[K], T> };

// The shape a control receives. Controls declare these props structurally — they
// do NOT import this type — so the primitives stay independent of the engine and
// `{...field("x")}` still type-checks against the control's own props.
export interface FieldBinding<V> {
  id: string;
  name: string;
  value: V;
  error?: string; // surfaced only once the field is touched (see `field`)
  onChange: (next: V) => void;
  onBlur: () => void;
}

export interface FieldArrayBinding<I> {
  items: I[];
  add: (item: I) => void;
  remove: (index: number) => void;
  move: (from: number, to: number) => void;
  // Bind one element's member: `{...arr.field(i, "url")}`. Stable per (index,key).
  field: <K extends keyof I>(index: number, key: K) => FieldBinding<I[K]>;
}

export interface UseForm<T> {
  values: T;
  errors: Partial<Record<keyof T, string>>;
  touched: Partial<Record<keyof T, boolean>>;
  formError?: string; // form-level (e.g. login INVALID_CREDENTIALS — not a field)
  dirty: boolean;
  isValid: boolean;
  field: <K extends keyof T>(name: K) => FieldBinding<T[K]>;
  fieldArray: <K extends keyof T>(
    name: K,
  ) => T[K] extends Array<infer I> ? FieldArrayBinding<I> : never;
  handleSubmit: (
    onValid: (json: T) => void | Promise<void>,
  ) => (e?: FormEvent) => void;
  reset: (next?: T) => void; // restore after a 401 bounce, or echo a saved value
  /** The server now holds `sent`: make it the clean baseline WITHOUT touching the values on
   *  screen (BACKLOG-0264). An autosaving form calls this with the payload it sent, not with
   *  what's on screen when the save returns, so an edit typed while the save was in flight
   *  stays dirty and goes in the next save. `reset(saved)` would mark that edit clean unsent. */
  markSaved: (sent: T) => void;
  setValues: (patch: Partial<T>) => void;
  setError: (name: keyof T, message: string) => void; // server field-level 422
  setFormError: (message?: string) => void; // server form-level error
  // Draft persistence (AC-FORMS01.14 — the 401-restore floor). When `persistKey`
  // is set, the form auto-saves to sessionStorage on change and restores on
  // mount, so a mid-edit session lapse (the 401 → /login bounce) never loses
  // work — the admin returns to a populated form. `restored` is true on the
  // render after a draft was rehydrated. Call `clearPersisted()` after a
  // CONFIRMED successful submit (the engine is transport-agnostic, so success
  // detection is the caller's — ADR-0017).
  restored: boolean;
  clearPersisted: () => void;
}

export interface UseFormOptions<T> {
  initial: T;
  validators?: Validators<T>;
  // sessionStorage key enabling draft persistence (the 401-restore floor). Make
  // it stable + unique per form instance (e.g. `editor:${slug}`).
  persistKey?: string;
}

// Run every configured validator against a values object. Pure — used for live
// validity (isValid) and at submit. Order follows the validators map.
function runValidators<T>(
  values: T,
  validators: Validators<T>,
): Partial<Record<keyof T, string>> {
  const out: Partial<Record<keyof T, string>> = {};
  for (const key of Object.keys(validators) as (keyof T)[]) {
    const v = validators[key];
    if (!v) continue;
    const msg = v(values[key], values);
    if (msg) out[key] = msg;
  }
  return out;
}

export function useForm<T extends Record<string, unknown>>({
  initial,
  validators = {},
  persistKey,
}: UseFormOptions<T>): UseForm<T> {
  const [values, setValuesState] = useState<T>(initial);
  const [touched, setTouched] = useState<Partial<Record<keyof T, boolean>>>({});
  const [serverErrors, setServerErrors] = useState<
    Partial<Record<keyof T, string>>
  >({});
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [restored, setRestored] = useState(false);
  // The pristine snapshot for `dirty`. A ref so it survives renders and only
  // moves on reset/setValues(echo), not on every keystroke.
  const initialRef = useRef<T>(initial);

  // Restore a persisted draft on mount (client-only — sessionStorage doesn't
  // exist during SSR, and restoring in an effect avoids a hydration mismatch:
  // the server renders `initial`, the client rehydrates, THEN we swap in the
  // draft). This is the 401-restore landing: after the /login bounce the admin
  // returns here and finds their work intact.
  useEffect(() => {
    if (!persistKey || typeof window === "undefined") return;
    try {
      const raw = window.sessionStorage.getItem(persistKey);
      if (raw) {
        setValuesState(JSON.parse(raw) as T);
        setRestored(true);
      }
    } catch {
      // Corrupt/oversized draft — ignore and start clean rather than crash.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only: the draft is restored once, on landing (the post-login return is a fresh mount); re-running on a key change would resurrect an old draft mid-session
  }, []);

  // Auto-save the draft whenever the values change AND the form is dirty. Writing
  // on every change (sessionStorage is synchronous + cheap) means the draft is
  // already on disk the instant a mid-edit submit 401s and navigates away — no
  // explicit "save before redirect" race.
  useEffect(() => {
    if (!persistKey || typeof window === "undefined") return;
    try {
      const a = initialRef.current;
      const isDirty = (Object.keys(values) as (keyof T)[]).some(
        (k) => !Object.is(a[k], values[k]),
      );
      if (isDirty) window.sessionStorage.setItem(persistKey, JSON.stringify(values));
    } catch {
      // Storage full / disabled — degrade silently to no-persistence.
    }
  }, [persistKey, values]);

  const clearPersisted = useCallback(() => {
    if (!persistKey || typeof window === "undefined") return;
    try {
      window.sessionStorage.removeItem(persistKey);
    } catch {
      /* nothing to clear */
    }
    setRestored(false);
  }, [persistKey]);

  // Client-mirror validity over the live values. Server errors are layered on
  // top for display but do NOT make the form "invalid" for resubmission — the
  // user can fix and resubmit; the server re-judges.
  const clientErrors = useMemo(
    () => runValidators(values, validators),
    [values, validators],
  );
  const isValid = useMemo(
    () => Object.keys(clientErrors).length === 0,
    [clientErrors],
  );

  // Display errors: a touched field shows its client error, else any server
  // error pinned to it. Untouched + no server error → silent.
  const errors = useMemo<Partial<Record<keyof T, string>>>(() => {
    const out: Partial<Record<keyof T, string>> = {};
    for (const key of Object.keys(values) as (keyof T)[]) {
      if (touched[key] && clientErrors[key]) out[key] = clientErrors[key];
      else if (serverErrors[key]) out[key] = serverErrors[key];
    }
    return out;
  }, [values, touched, clientErrors, serverErrors]);

  // The clean baseline as STATE as well as the ref: `markSaved` moves it without changing
  // `values`, so `dirty` has to recompute when either side of the comparison moves.
  const [baseline, setBaseline] = useState<T>(initial);
  const dirty = useMemo(() => {
    for (const key of Object.keys(values) as (keyof T)[]) {
      if (!Object.is(baseline[key], values[key])) return true;
    }
    return false;
  }, [values, baseline]);

  const setFieldValue = useCallback(
    (name: keyof T, next: unknown | ((prev: unknown) => unknown)) => {
      setValuesState((prev) => ({
        ...prev,
        // `next` may be an UPDATER (prev → value). This lets two writes in ONE handler
        // each see the result of the previous (e.g. "Insert starter" setting item_html
        // AND item_css) instead of both reading the stale render value and the last one
        // clobbering the first.
        [name]: typeof next === "function" ? (next as (p: unknown) => unknown)(prev[name]) : next,
      }));
    // A fresh edit clears the stale server error on that field; the backend
    // re-judges on the next submit.
    setServerErrors((prev) => {
      if (!(name in prev)) return prev;
      const { [name]: _drop, ...rest } = prev;
      return rest as Partial<Record<keyof T, string>>;
    });
    setFormError(undefined);
  }, []);

  const field = useCallback(
    <K extends keyof T>(name: K): FieldBinding<T[K]> => ({
      id: String(name),
      name: String(name),
      value: values[name],
      error: errors[name],
      onChange: (next) => setFieldValue(name, next),
      onBlur: () => setTouched((prev) => ({ ...prev, [name]: true })),
    }),
    [values, errors, setFieldValue],
  );

  const fieldArray = useCallback(
    (name: keyof T) => {
      const list = (values[name] as unknown as unknown[]) ?? [];
      // Every mutation goes through a FUNCTIONAL update so two writes in one handler
      // compose (each sees the previous result) instead of the second clobbering the
      // first from a stale closure (the "Insert starter sets CSS but not HTML" bug).
      const update = (fn: (prev: unknown[]) => unknown[]) =>
        setFieldValue(name, (prev: unknown) => fn((prev as unknown[]) ?? []));
      return {
        items: list,
        add: (item: unknown) => update((prev) => [...prev, item]),
        remove: (index: number) => update((prev) => prev.filter((_, i) => i !== index)),
        move: (from: number, to: number) =>
          update((prev) => {
            if (to < 0 || to >= prev.length) return prev;
            const next = [...prev];
            const [moved] = next.splice(from, 1);
            next.splice(to, 0, moved);
            return next;
          }),
        field: (index: number, key: string): FieldBinding<unknown> => ({
          id: `${String(name)}.${index}.${key}`,
          name: `${String(name)}.${index}.${key}`,
          value: (list[index] as Record<string, unknown>)?.[key],
          error: undefined, // array-element validation is FORMS-02 territory
          onChange: (next) =>
            update((prev) =>
              prev.map((r, i) =>
                i === index ? { ...(r as Record<string, unknown>), [key]: next } : r,
              ),
            ),
          onBlur: () => {},
        }),
      };
    },
    [values, setFieldValue],
  ) as UseForm<T>["fieldArray"];

  // THE DOM IS THE TRUTH FOR WHAT IS IN THE FIELD AT SUBMIT (John, 2026-08-13, from a
  // login that sent a password he had never typed).
  //
  // This form engine is deliberately controlled — "the form owns all state" — and until
  // now `handleSubmit` submitted that state and nothing else. That is correct for every
  // value a human types, because typing goes through `onChange`. It is WRONG for a value
  // written NATIVELY into the input, and the most common writer of those is a password
  // manager: Chrome's autofill sets `input.value` directly, which does not reliably reach
  // React. So the box showed one password and the request carried another — a stale one
  // React had captured earlier — and the server answered "Invalid email or password",
  // which was true of what it received and a lie about what the user did.
  //
  // Same root cause this tree has already paid for twice: React 19's synthetic
  // `onBeforeInput` not firing for a native `beforeinput`, and the browser-automation
  // note that `form_input` does not fire React state while typing does. A password
  // manager is `form_input`. It is the NORMAL way people log in, not an edge case.
  //
  // So at submit we reconcile: for any field whose state value is a string, if the form
  // element carries a different value under that field's `name`, the DOM wins. Scoped to
  // strings on purpose — number/array/object fields have no meaningful FormData
  // representation here, and a blind merge would corrupt a `fieldArray`.
  //
  // Validators then run on the RECONCILED values, so an autofilled field can no longer
  // fail a `required()` that the user can plainly see is satisfied.
  // The one DOM touch. The RULE is `reconcileStringFields` (app/lib/form-dom-reconcile),
  // kept pure and over an iterable so it is testable in this tree's node-only vitest —
  // logic left inside a hook here is reachable only from a browser.
  const reconcileWithDom = useCallback(
    (current: T, form: EventTarget | null): T => {
      if (typeof HTMLFormElement === "undefined") return current; // SSR: no form to read
      if (!(form instanceof HTMLFormElement)) return current;
      return reconcileStringFields(
        current as T & Record<string, unknown>,
        new FormData(form).entries(),
      );
    },
    [],
  );

  const handleSubmit = useCallback(
    (onValid: (json: T) => void | Promise<void>) => (e?: FormEvent) => {
      e?.preventDefault();
      const submitted = reconcileWithDom(values, e?.currentTarget ?? null);
      // Keep React state in step with what we are about to send, so the field the user is
      // looking at and the value the server receives cannot disagree after this point.
      if (submitted !== values) setValuesState(submitted);
      const all = Object.keys(submitted).reduce(
        (acc, k) => ({ ...acc, [k]: true }),
        {} as Partial<Record<keyof T, boolean>>,
      );
      setTouched(all); // surface every error on a submit attempt
      const found = runValidators(submitted, validators);
      if (Object.keys(found).length > 0) return; // gate: invalid never submits
      void onValid(submitted);
    },
    [values, validators, reconcileWithDom],
  );

  const reset = useCallback((next?: T) => {
    const target = next ?? initialRef.current;
    initialRef.current = target;
    setBaseline(target);
    setValuesState(target);
    setTouched({});
    setServerErrors({});
    setFormError(undefined);
  }, []);

  const markSaved = useCallback((sent: T) => {
    initialRef.current = sent;
    setBaseline(sent);
  }, []);

  const setValues = useCallback((patch: Partial<T>) => {
    setValuesState((prev) => ({ ...prev, ...patch }));
  }, []);

  const setError = useCallback((name: keyof T, message: string) => {
    setServerErrors((prev) => ({ ...prev, [name]: message }));
  }, []);

  return {
    values,
    errors,
    touched,
    formError,
    dirty,
    isValid,
    field,
    fieldArray,
    handleSubmit,
    reset,
    markSaved,
    setValues,
    setError,
    setFormError,
    restored,
    clearPersisted,
  };
}
