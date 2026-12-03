// The router seam (BACKLOG-0483). Primitives that route (Button's `to`, Tab) import Link and
// useLocation from here, never from react-router, so the same files can ship in @tailor/ui
// (packages/tailor-ui), whose `router.tsx` takes them from an injected adapter instead. In a
// Tailor site this is React Router itself, unchanged.
export { Link, useLocation } from "react-router";
