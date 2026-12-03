import type { Route } from "./+types/agent-permissions";
import { buildAgentPermissions } from "../lib/aeo-artifacts";
import { aeoArtifactResponse } from "../lib/aeo-artifacts.server";
import { parseEnv } from "../lib/env.server";

// AEO artifact (PQ-1, BACKLOG-0210): agent-permissions.json — the access rules for agent
// consumers. Served at the root AND at /.well-known/ (routes.ts mounts this module twice);
// both 404ed on every instance until 2026-09-24 (Madi F-8).
export async function loader({ context }: Route.LoaderArgs) {
  return aeoArtifactResponse(
    context.apiUrl,
    parseEnv(),
    buildAgentPermissions,
    "application/json; charset=utf-8",
  );
}
