// Two router hooks App calls once each, moved out of root.tsx so the root stays under its
// BACKLOG-0233 length ceiling: the page-transition direction (MOTION-01) and the authored-code
// barrier (BACKLOG-0575).
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  createPath,
  useBlocker,
  useLocation,
  useNavigationType,
} from "react-router";

import { readHistoryIndex, resolveDirection } from "./nav-direction";
import {
  authoredCodeHasRun,
  barrierLoad,
  mustLoadDocument,
  installTraverseGuard,
  reloadsOnArrival,
  traversePop,
} from "./page-script";

// BACKLOG-0586: added at module load, before the router adds its own popstate listener (see traversePop).
if (typeof window !== "undefined") installTraverseGuard(window);

// useLayoutEffect on the client (runs before paint, so the attribute is set in time for the
// transition the router opened around this navigation), useEffect on the server (SSR has no
// layout phase — avoids React's isomorphic-layout-effect warning).
const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

// Branded page-transition direction (MOTION-01). On each PUBLIC client navigation, resolve
// forward|back and stamp `data-nav-direction` on <html> so the document-level
// ::view-transition slide keyframes (app.scss) pick the right direction. A browser back/
// forward button (POP) follows the history index; a link/menu click (PUSH/REPLACE) follows
// hierarchy DEPTH, so going UP to a pillar from a child slides back like the browser button
// (John, 2026-07-16) — see resolveDirection. Public-only (`animated`): on an /workbench or /ops
// route — a tool, not an experience (PQ-9, AC-5) — we clear the attribute so no slide runs.
// The View Transitions opt-in itself lives on the public NavLinks (SiteNav); this hook only
// supplies the direction the CSS reads.
export function useNavDirection(animated: boolean) {
  const { key, pathname } = useLocation();
  const action = useNavigationType();
  const prev = useRef({ index: readHistoryIndex(), path: pathname });
  useIsoLayoutEffect(() => {
    const root = document.documentElement;
    if (!animated) {
      delete root.dataset.navDirection;
      prev.current = { index: readHistoryIndex(), path: pathname };
      return;
    }
    const index = readHistoryIndex();
    root.dataset.navDirection = resolveDirection({
      action,
      prevIndex: prev.current.index,
      nextIndex: index,
      prevPath: prev.current.path,
      nextPath: pathname,
    });
    prev.current = { index, path: pathname };
  }, [key, animated]);
}

// BACKLOG-0575, rule 6 of lib/page-script.ts: once author code (a page script or the site's JS
// layer) has run in this document, the Workbench, /login and the other barred paths are entered
// by a FULL document load, so listeners that code left on window and document never share a
// window with an admin page. The blocker catches every navigation the router starts (links,
// `navigate`, a form, back and forward); the effect is the fallback for one it does not see (a
// loader's or an action's redirect) and reloads at once. The one blocker in the app: a router
// keeps one at a time, so a second `useBlocker` must fold into this one.
export function useAuthoredCodeBarrier(pathname: string) {
  // The router's action for the navigation it stopped (BACKLOG-0586): the blocker reports the
  // target, not how the visitor asked for it, so the predicate keeps it for the load below.
  const action = useRef<"POP" | "PUSH" | "REPLACE">("PUSH");
  const target = useRef(0);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation, historyAction }) => {
      action.current = historyAction;
      // On a POP the browser is already on the target entry while this runs: keep its index.
      target.current = readHistoryIndex();
      return mustLoadDocument(
        currentLocation.pathname,
        nextLocation.pathname,
        authoredCodeHasRun(),
      );
    },
  );
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    const to = createPath(blocker.location);
    const how = barrierLoad(action.current);
    if (how === "traverse") traversePop(window, target.current);
    else if (how === "replace") window.location.replace(to);
    else window.location.assign(to);
  }, [blocker]);
  // The path this document showed before, null on its first render. A document LOADED on a
  // barred path is already the full load rule 6 asks for: before BACKLOG-0584 /reset-password and
  // /forgot-password carried the site's JS layer, so reloading on arrival reloaded for ever (Tier 3,
  // 2026-12-02). Only an arrival by client navigation reloads.
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const from = previous.current;
    previous.current = pathname;
    if (reloadsOnArrival(from, pathname, authoredCodeHasRun()))
      window.location.reload();
  }, [pathname]);
}
