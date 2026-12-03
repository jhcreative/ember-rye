#!/usr/bin/env node
// Typecheck the MODULE frontends the way the scaffold vendors them (BACKLOG-0122).
//
// THE GAP THIS CLOSES. `npm run typecheck` sees `app/**` only. A module's frontend lives at
// `modules/<name>/frontend-react/` and reaches `tsc` solely after the scaffold copies it into
// an instance at `app/modules/<name>/` — and Tier 1 never scaffolds. Vitest, meanwhile, DOES
// pick module tests up from the repo tree, so a module could be green on tests and red on
// types at once with nobody seeing the red. It hid a real arity bug (CommerceTab against
// core's four-argument `galleriesPlacedInContent`, which silently read the bindings as blocks)
// and two possibly-null dereferences in the email config that shipped for weeks.
//
// WHY A COPY AND NOT A SYMLINK. Module files import core by RELATIVE path — `../../lib/`,
// `../../components/`, `../types` — which are correct at the VENDORED location and nowhere
// else. TypeScript cannot remap relative specifiers (`paths` only applies to bare ones), and
// with the default `preserveSymlinks: false` it resolves a symlink to its real path, which
// puts the file back where those imports do not resolve. So the only way to typecheck what
// ships is to lay the files out the way they ship. That is what vitest's alias achieves for
// the bundler and what this achieves for the compiler.
//
// The copy is removed in a `finally`, and only directories this script created are removed —
// an instance's real `app/modules/<name>` is never touched, because this runs in the TEMPLATE.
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
  console.log("no modules/ directory — nothing to typecheck");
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
    // `e2e/` holds Playwright specs the scaffold vendors elsewhere; they import fixtures that
    // do not exist in this layout, so copying them would report failures that are artefacts.
    cpSync(src, dst, {
      recursive: true,
      filter: (p) => !p.includes(`${"e2e"}`),
    });
  }

  if (process.exitCode === 2) {
    // refused above — nothing is checked, and the copies already made are removed below
  } else if (staged.length === 0) {
    console.log("no module frontends found — nothing to typecheck");
  } else {
    console.log(
      `typechecking ${staged.length} module frontend(s) in the vendored layout…`,
    );
    const run = spawnSync("npx", ["tsc", "--noEmit", "-p", "tsconfig.json"], {
      cwd: templateRoot,
      stdio: "inherit",
    });
    process.exitCode = run.status ?? 1;
  }
} finally {
  cleanup();
}
