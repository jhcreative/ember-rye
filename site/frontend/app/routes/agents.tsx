import type { Route } from "./+types/agents";
import { buildAgentsMd } from "../lib/aeo-artifacts";
import { aeoArtifactResponse } from "../lib/aeo-artifacts.server";
import { parseEnv } from "../lib/env.server";

// AEO artifact (behavior-contract C-8, PQ-1): AGENTS.md — how an agent should read this site.
// The name is the resolved wordmark (ADR-0069) and the contact is the site's own contact email
// (BACKLOG-0210) — the same description llms.txt, skill.md and agent-permissions.json use.
export async function loader({ context }: Route.LoaderArgs) {
  return aeoArtifactResponse(
    context.apiUrl,
    parseEnv(),
    buildAgentsMd,
    "text/markdown; charset=utf-8",
  );
}
