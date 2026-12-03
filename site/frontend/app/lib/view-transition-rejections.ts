import { useEffect } from "react";

// Moved out of root.tsx (BACKLOG-0233: root.tsx may not grow; v1.1.0 added the skip link).
// Every `viewTransition` navigation (SiteNav's NavLinks, the in-page link handler in root.tsx)
// makes React Router call `document.startViewTransition()` — and React Router does not
// attach a `.catch()` to what that returns. When the browser can't complete a transition
// cleanly, its `ready` promise rejects with `InvalidStateError: Transition was aborted
// because of invalid state` — most commonly because the document was not the visible tab
// at that instant — and with no `.catch()` anywhere in the call chain, that surfaces as an
// unhandled promise rejection on every affected navigation (John, 2026-09-02: "digging in"
// after noticing it fires on EVERY client-side nav in testing, hero pages and plain
// content pages alike — confirmed by hand this is a known, cross-framework gap other
// routers hit too, not something specific to this app's own view-transition wiring).
//
// The navigation itself is unaffected either way (confirmed: page content is always
// correct afterward) — this only silences the console noise, and only for THIS known
// DOMException shape. A genuinely unexpected rejection is not a DOMException named
// InvalidStateError/AbortError mentioning "transition," so it still reaches the console
// exactly as before.
export function useSuppressBenignViewTransitionRejections() {
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      const reason = e.reason as unknown;
      if (
        reason instanceof DOMException &&
        (reason.name === "InvalidStateError" || reason.name === "AbortError") &&
        /transition/i.test(reason.message)
      ) {
        e.preventDefault();
      }
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, []);
}
