import type { Route } from "./+types/llms";
import { buildLlmsTxt } from "../lib/aeo-artifacts";
import { aeoArtifactResponse } from "../lib/aeo-artifacts.server";
import { parseEnv } from "../lib/env.server";

// AEO artifact (behavior-contract C-8, PQ-1): llms.txt — the titled Markdown index of the
// site's pages and feeds. Built from the shared site description (app/lib/aeo-artifacts.ts,
// BACKLOG-0210): the summary is the home page's own description, the contact is the site's
// contact email (never the admin account), and a feed is listed only when it has items.
export async function loader({ context }: Route.LoaderArgs) {
  return aeoArtifactResponse(
    context.apiUrl,
    parseEnv(),
    buildLlmsTxt,
    "text/plain; charset=utf-8",
  );
}
