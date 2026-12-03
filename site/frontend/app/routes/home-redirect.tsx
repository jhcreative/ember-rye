import { redirect } from "react-router";

import type { Route } from "./+types/home-redirect";

// /home → 308 permanent redirect to / (behavior-contract C-1, duplicate-content
// defense). Loader-only resource route; the redirect throws before any render.
export function loader(_: Route.LoaderArgs) {
  throw redirect("/", 308);
}
