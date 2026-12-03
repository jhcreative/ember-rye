// Boot-time env validation — the React variant's half of BP-5's Day-0 fail-fast
// contract (behavior-contract C-13). Server-only (.server.ts → never in the
// client bundle). Reads process.env at runtime (one image, many instances:
// values arrive via the container's env_file, not baked into the build).
//
// These drive the document head (title, theme-color, fonts, favicon) and the
// footer Contact link — the values the SvelteKit variant baked into app.html
// via scaffold placeholders. Here they flow through the root loader instead, so
// this template carries no scaffold placeholders in any .tsx (it stays buildable
// standalone; per-instance values come from .env).

import { z } from "zod";

import { coerceNavSeamMotif } from "./nav-seam";

const PublicEnvSchema = z.object({
  PUBLIC_API_URL: z.string().url("PUBLIC_API_URL must be a valid URL"),
  PUBLIC_SITE_NAME: z.string().min(1, "PUBLIC_SITE_NAME must be non-empty"),
  PUBLIC_ADMIN_EMAIL: z.string().email("PUBLIC_ADMIN_EMAIL must be a valid email"),
  // Optional: sensible fallbacks below keep the template buildable/runnable
  // before a scaffold fills them in.
  PUBLIC_SITE_DOMAIN: z.string().optional(),
  // Instance brand hex. Normalize DEFENSIVELY, because an env file is a hostile
  // little format for a value that starts with `#`:
  //   - a bare `PUBLIC_PRIMARY_COLOR=#3D2A6E` is read as an empty value by parsers
  //     that treat `#` as a comment (Node's process.loadEnvFile does — quote it);
  //   - some parsers pass surrounding quotes through literally;
  //   - a hand-edit might drop the leading `#`.
  // Coerce anything that isn't a clean 6-digit hex to undefined so the consumer's
  // default (#3D2A6E) applies — never let a blank fall through to the button's
  // blue fallback (the symptom that surfaced this). Belt-and-suspenders with the
  // quoting in .env.example / the scaffold's .env.template.
  PUBLIC_PRIMARY_COLOR: z
    .string()
    .optional()
    .transform((v) => {
      if (!v) return undefined;
      const cleaned = v.trim().replace(/^["']|["']$/g, "");
      const m = /^#?([0-9a-fA-F]{6})$/.exec(cleaned);
      return m ? `#${m[1]}` : undefined;
    }),
  PUBLIC_SENTRY_DSN: z.string().optional(),
  // Tailor version that generated this instance (stamped at scaffold time from the
  // Tailor repo package.json). Optional — instances scaffolded before this existed
  // simply omit it, and the editor header falls back to a mock (long-term-support
  // metadata, never load-bearing).
  PUBLIC_TAILOR_VERSION: z.string().optional(),
  // Front-of-house nav seam motif (ADR-0032 §6) — a closed 3-set theme knob:
  // "saddle-stitch" | "hairline" | "flush". Coerced to a known value here (unknown or
  // blank → the saddle-stitch default), so a fat-fingered .env can never paint a broken
  // seam. Canonical set + default: lib/nav-seam.ts / definitions/themes/nav-seam.json.
  PUBLIC_NAV_SEAM_MOTIF: z
    .string()
    .optional()
    .transform((v) => coerceNavSeamMotif(v)),
});

export type PublicEnv = z.infer<typeof PublicEnvSchema>;

let cached: PublicEnv | null = null;

export function parseEnv(): PublicEnv {
  if (cached !== null) return cached;
  const result = PublicEnvSchema.safeParse(process.env);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const path = issue.path.join(".") || "<root>";
      return `  - ${path}: ${issue.message}`;
    });
    throw new Error(
      [
        "Frontend env validation failed. Required variables are missing or invalid:",
        ...lines,
        "",
        "See .env.example for the required shape.",
      ].join("\n"),
    );
  }
  cached = result.data;
  return cached;
}
