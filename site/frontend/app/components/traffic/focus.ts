import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

// FOCUS LANDING (BACKLOG-0265 S6, PQ-6: WCAG 2.4.3 focus order, 2.1.1 keyboard).
//
// WHAT GOES WRONG WITHOUT IT. Several controls on the Traffic Ledger remove themselves when they
// work: "Clear filter" once the filter is gone, "and 31 more gaps" once they're shown, "Keep
// counting" once the count is current, "Try again" once the read succeeds, "Add redirect" once the
// row has one. The focused element leaves the document, the browser drops focus on <body>, and a
// keyboard or screen-reader user is thrown back to the top of the page with nothing said. Measured
// on the lane head S6 was cut from (feafaca9): Clear filter, "more gaps", a saved redirect and a
// client navigation into a statement each left focus on <body>
// (e2e/workbench-analytics-a11y.spec.ts).
//
// THE RULE. After the change the control caused, if NOTHING holds focus, land it on the next
// meaningful thing (a heading, the revealed row, the badge), which carries `tabIndex={-1}` so it
// can take focus without becoming a Tab stop. If anything else already holds focus, leave it: this
// only ever repairs a loss, it never takes focus from where the reader put it.

/** True when focus has fallen to <body> (or nowhere). */
export function focusLost(): boolean {
  const a = document.activeElement;
  return !a || a === document.body;
}

function useLanding(effect: typeof useEffect, target: RefObject<HTMLElement | null>, key: unknown): void {
  const last = useRef(key);
  effect(() => {
    if (Object.is(last.current, key)) return;
    last.current = key;
    if (focusLost()) target.current?.focus();
  }, [key, target]);
}

/** After `key` changes (never on the first render), land a lost focus on `target`. */
export function useFocusLanding(target: RefObject<HTMLElement | null>, key: unknown): void {
  useLanding(useEffect, target, key);
}

/** The same, but it lands BEFORE any section's own landing: effects run child-first, so a page
 *  whose whole read recovered would otherwise hand focus to whichever section sits deepest. A
 *  layout effect runs ahead of every passive one, so the page's heading wins, and the sections'
 *  landings then find focus held and leave it. */
export function useFocusLandingFirst(target: RefObject<HTMLElement | null>, key: unknown): void {
  useLanding(useLayoutEffect, target, key);
}

const noSubscribe = () => () => {};

/**
 * True when this component MOUNTED in the browser (a client navigation), false when it was server-
 * rendered and hydrated. A page that arrives by client navigation has lost focus with the link
 * that took the reader there, so it lands focus on its heading; a server-rendered first paint must
 * never move focus (the reader, or their skip link, hasn't started yet).
 */
export function useMountedInBrowser(): boolean {
  const client = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  const [mounted] = useState(client);
  return mounted;
}
