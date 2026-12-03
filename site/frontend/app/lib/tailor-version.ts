// BACKLOG-0162 (John's ruling, 2026-09-16) — what a reader of the rendered site sees of
// Tailor's version. The scaffold stamps `PUBLIC_TAILOR_VERSION` with a `-dirty` suffix when
// the build came from uncommitted scaffold inputs, and that suffix is RIGHT where an operator
// reads it — `tailor.json` (the rebuild record) and `/api/health` (both backend reads,
// untouched by this). It is wrong in front of a visitor or an author: "Made with Tailor
// v0.9.77-dirty" reads as a dev build of the product they are being asked to trust, and
// our build hygiene is not their concern. One place strips it, and it feeds both the
// workbench footer and the public hydration payload.

/** The version as shown on the rendered site: the scaffold's stamp without a `-dirty` suffix. */
export function displayTailorVersion(stamped: string | undefined): string {
  // "0.1.0" is the mock for an instance scaffolded before stamping existed; the real value
  // lands on the next re-scaffold (root.tsx has said so since the stamp was added).
  return (stamped ?? "0.1.0").replace(/-dirty$/, "");
}
