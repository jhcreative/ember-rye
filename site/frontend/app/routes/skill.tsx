import type { Route } from "./+types/skill";
import { buildSkillMd } from "../lib/aeo-artifacts";
import { aeoArtifactResponse } from "../lib/aeo-artifacts.server";
import { parseEnv } from "../lib/env.server";

// AEO artifact (PQ-1, BACKLOG-0210): skill.md — what an agent can do on this site. It 404ed on
// every instance until 2026-09-24 (Madi F-8).
export async function loader({ context }: Route.LoaderArgs) {
  return aeoArtifactResponse(
    context.apiUrl,
    parseEnv(),
    buildSkillMd,
    "text/markdown; charset=utf-8",
  );
}
