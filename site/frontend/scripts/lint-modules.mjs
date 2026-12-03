#!/usr/bin/env node
// Lint the MODULE frontends the way the scaffold vendors them (BACKLOG-0244).
//
// THE GAP THIS CLOSES. `npm run lint` is `eslint .`, and eslint.config.js scopes the
// react-hooks rules to `app/**`. A module's frontend lives at `modules/<name>/frontend-react/`
// and reaches `app/modules/<name>/` only inside an instance, so `rules-of-hooks` and
// `exhaustive-deps` had never run over a line of module code — while those same files carried
// five `exhaustive-deps` suppressions nobody's linter could check (BACKLOG-0028). 0234's
// generated-tree lint found four live warnings there that the template gate never saw.
//
// Same layout trick, same reasons, as typecheck-modules.mjs (BACKLOG-0122): module files import
// core by RELATIVE path, correct only at the vendored location, so the only way to lint what
// ships is to lay it out the way it ships. The copy is removed in a `finally`; an existing
// `app/modules/<name>` (an instance tree) is refused, never overwritten.
//
// `--max-warnings 0`: a module has no baseline to protect, so it starts at zero. An
// `exhaustive-deps` finding is fixed, or suppressed WITH a reason (`-- why`) that
// scripts/check-suppressions.py counts and ratchets.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const templateRoot = join(here, "..");
const repoRoot = join(templateRoot, "..", "..");
const modulesDir = join(repoRoot, "modules");
const vendorRoot = join(templateRoot, "app", "modules");

if (!existsSync(modulesDir)) {
  console.log("no modules/ directory — nothing to lint");
  process.exit(0);
}

// Every exit path removes the copies: they sit inside the TEMPLATE (module-install.js writes
// app/modules/), so one left behind ships into every new instance and makes the next run refuse.
// `process.exit()` skips a `finally`, and a signal kills node before it runs — so there is no
// process.exit() inside the try, and INT/TERM are handled (v0.9.95 cold review; the handler
// runs once the blocking spawn returns, because the terminal signals the child too).
const staged = [];
const cleanup = () => {
  for (const dir of staged.splice(0))
    rmSync(dir, { recursive: true, force: true });
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}
try {
  for (const name of readdirSync(modulesDir)) {
    const src = join(modulesDir, name, "frontend-react");
    if (!existsSync(src) || !statSync(src).isDirectory()) continue;
    const dst = join(vendorRoot, name);
    if (existsSync(dst)) {
      console.error(
        `refusing to overwrite ${dst} — this script only runs in the template, where ` +
          `app/modules/<name> should not exist. Is this an instance tree?`,
      );
      process.exitCode = 2;
      break;
    }
    mkdirSync(dst, { recursive: true });
    staged.push(dst);
    // `e2e/` is Playwright, outside the react-hooks scope in app/** as well.
    cpSync(src, dst, {
      recursive: true,
      filter: (p) => !p.includes(`${"e2e"}`),
    });
  }

  if (process.exitCode === 2) {
    // refused above — nothing is checked, and the copies already made are removed below
  } else if (staged.length === 0) {
    console.log("no module frontends found — nothing to lint");
  } else {
    console.log(
      `linting ${staged.length} module frontend(s) in the vendored layout…`,
    );
    const run = spawnSync(
      "npx",
      ["eslint", "--max-warnings", "0", "app/modules"],
      {
        cwd: templateRoot,
        stdio: "inherit",
      },
    );
    process.exitCode = run.status ?? 1;
  }
} finally {
  cleanup();
}
