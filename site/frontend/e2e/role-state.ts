// The role suites' sessions (BACKLOG-0296). Constants only, for the reason admin-state.ts gives:
// `roles.setup.ts` defines a test, and importing from it would register that test elsewhere.

import { ADMIN_STATE } from "./admin-state";

export type SuiteRole = "admin" | "editor" | "author";

/** The fixture accounts `tools/clienttest/seed_roles.py` makes and activates. */
export const ROLE_ACCOUNTS = {
  editor: "editor-fixture@example.com",
  author: "author-fixture@example.com",
} as const;

export const ROLE_PASSWORD =
  process.env.E2E_ROLE_PASSWORD ?? "Role-Fixture-1234!";

export const ROLE_STATE: Record<SuiteRole, string> = {
  admin: ADMIN_STATE,
  editor: "e2e/.auth/editor.json",
  author: "e2e/.auth/author.json",
};

/** The role a role project runs as, read from its name (`as-author` → author). */
export function roleOfProject(projectName: string): SuiteRole {
  const role = projectName.replace(/^as-/, "");
  if (role !== "admin" && role !== "editor" && role !== "author")
    throw new Error(
      `${projectName} is not a role project (as-admin, as-editor, as-author)`,
    );
  return role;
}
