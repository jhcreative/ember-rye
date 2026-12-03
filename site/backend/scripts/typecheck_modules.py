#!/usr/bin/env python3
"""Typecheck the MODULE backends the way the scaffold vendors them (BACKLOG-0009).

THE GAP THIS CLOSES.  Tier 1's ``mypy --strict .`` runs from ``templates/backend`` and sees
core only.  A module's backend lives at ``modules/<name>/backend/`` in the repo tree and
reaches the type checker solely after the scaffold copies it to
``backend/modules/<name>/backend/`` inside an instance — and Tier 1 never scaffolds.  Pytest,
meanwhile, DOES collect module tests, so a module can be green on tests and red on types at
once with nobody seeing the red.  That is the same shape BACKLOG-0122 found on the TypeScript
side, where it had been hiding a real arity bug and two possibly-null dereferences for weeks.

WHY A COPY AND NOT A PATH ENTRY.  Module source imports core by BARE name — ``core.*``,
``models``, ``schemas``, ``routers`` — because at the vendored location the backend app root
IS the import root.  In the repo tree those names do not resolve from ``modules/<name>/``
at all.  This is the structural fact BACKLOG-0009 named in 2026-08-04: *module source cannot
satisfy the repo tree and the vendored tree at once, so the answer is structural — a vendored
type-check job, not a lint pass.*  Laying the files out the way they ship is the only way to
check what ships.  Same reasoning, same shape, as ``typecheck-modules.mjs``.

The copy is removed in a ``finally``, and only directories this script created are removed.
It refuses to run where ``modules/`` already exists, so an instance tree is never touched.

WHY A RATCHET AND NOT A PASS/FAIL GATE.  The job's first honest run reported 107 findings,
and ADR-0094 records the reasoning: gating at zero today would mean either fixing all 107 in
a branch that is being cut for a client cutover, or standing up a permanently red step —
which is the exact disease this whole block of work exists to cure (BACKLOG-0116 sat red for
seventeen releases and stopped being read).  So the count is RECORDED, per module and per
error code, and the gate fails when it RISES.  Green today, honest about the debt, and a
regression cannot slip in behind the existing number.

Its limitation, named rather than discovered: per-(module, code) counts cannot tell a fixed
error from a new one of the same code in the same module.  That is a deliberate trade for an
artifact small enough to read in a diff.  It closes the regression path that matters — a NEW
kind of error, or more of an existing kind — and it is strictly better than the nothing that
preceded it.

  python scripts/typecheck_modules.py              # compare against the baseline
  python scripts/typecheck_modules.py --baseline   # re-record it (READ THE DIFF)
"""

from __future__ import annotations

import collections
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND.parent.parent
MODULES_SRC = REPO_ROOT / "modules"
VENDOR_ROOT = BACKEND / "modules"

# The scaffold writes these two parent packages so ``modules.<name>.backend`` resolves from
# the app root; the module ships its own ``backend/__init__.py``.  See
# scaffold/lib/module-install.js, "Copy the module backend + place package __init__.py files".
PACKAGE_INIT = "# Package marker — mirrors what scaffold/lib/module-install.js writes.\n"

BASELINE_PATH = Path(__file__).resolve().parent / "module-typecheck-baseline.json"

# `modules/<name>/backend/...: error: ... [code]`
_ERROR_RE = re.compile(r"^modules/(?P<module>[^/]+)/.*?: error: .*?\[(?P<code>[a-z-]+)\]$")


def tally(output: str) -> dict[str, dict[str, int]]:
    """Count findings per module and error code. Order-independent and diff-readable."""
    counts: dict[str, collections.Counter[str]] = collections.defaultdict(collections.Counter)
    for line in output.splitlines():
        m = _ERROR_RE.match(line.strip())
        if m:
            counts[m["module"]][m["code"]] += 1
    return {mod: dict(sorted(codes.items())) for mod, codes in sorted(counts.items())}


def compare(baseline: dict[str, dict[str, int]], got: dict[str, dict[str, int]]) -> list[str]:
    """Return the regressions — a rise in any (module, code) pair, or a wholly new one."""
    risen = []
    for mod, codes in got.items():
        for code, n in codes.items():
            was = baseline.get(mod, {}).get(code, 0)
            if n > was:
                risen.append(f"  {mod}: [{code}] {was} -> {n}")
    return risen


def main() -> int:
    if not MODULES_SRC.is_dir():
        print("no modules/ directory — nothing to typecheck")
        return 0

    if VENDOR_ROOT.exists():
        print(
            f"refusing to overwrite {VENDOR_ROOT} — this script only runs in the TEMPLATE, "
            f"where backend/modules/ should not exist. Is this an instance tree?",
            file=sys.stderr,
        )
        return 2

    names = sorted(
        p.name for p in MODULES_SRC.iterdir() if (p / "backend").is_dir()
    )
    if not names:
        print("no module backends found — nothing to typecheck")
        return 0

    try:
        VENDOR_ROOT.mkdir()
        (VENDOR_ROOT / "__init__.py").write_text(PACKAGE_INIT)
        for name in names:
            dst = VENDOR_ROOT / name
            dst.mkdir()
            (dst / "__init__.py").write_text(PACKAGE_INIT)
            # Migrations are excluded from both linters by pyproject (they are generated and
            # must not be reformatted), so copying them only produces noise.
            shutil.copytree(
                MODULES_SRC / name / "backend",
                dst / "backend",
                ignore=shutil.ignore_patterns("migrations", "__pycache__", ".mypy_cache"),
            )

        print(
            f"typechecking {len(names)} module backend(s) in the vendored layout: "
            f"{', '.join(names)}"
        )
        # LINT FIRST, AT ZERO (BACKLOG-0189). `ruff check .` in Tier 1 sees core only, for the
        # same structural reason mypy does — and pyproject's per-file-ignores for a module's
        # tests/conftest are written against the VENDORED path, so running ruff over the repo's
        # modules/ tree from here matches none of them (and `--fix` there strips the side-effect
        # fixture imports every module conftest depends on — measured 2026-09-21). This is the
        # one layout where the config means what it says. Not a ratchet: the count was seven
        # E501s and forty import orders when this landed, all fixed the same day.
        lint = subprocess.run(
            [sys.executable, "-m", "ruff", "check", "--extend-select", "RUF100", "modules"],
            cwd=BACKEND,
            capture_output=True,
            text=True,
        )
        if lint.returncode != 0:
            print(lint.stdout + lint.stderr)
            print(
                "module lint FAILED in the vendored layout (ruff, core's pyproject rules).\n"
                "Fix at the source under modules/<name>/backend/ — never in this copy.",
                file=sys.stderr,
            )
            return 1
        print("module lint clean (ruff, vendored layout).")

        run = subprocess.run(
            [sys.executable, "-m", "mypy", "--strict", "modules"],
            cwd=BACKEND,
            capture_output=True,
            text=True,
        )
        output = run.stdout + run.stderr
        got = tally(output)
        total = sum(n for codes in got.values() for n in codes.values())

        if "--baseline" in sys.argv:
            BASELINE_PATH.write_text(json.dumps(got, indent=2) + "\n")
            print(output)
            print(
                f"baseline re-recorded: {total} finding(s) in {BASELINE_PATH.name}.\n"
                f"NOW READ THE DIFF. A baseline that goes UP without a reason you can name is\n"
                f"the regression this file exists to catch, being written down instead of caught."
            )
            return 0

        if not BASELINE_PATH.exists():
            print(output)
            print(
                f"no baseline recorded yet — run with --baseline to write {BASELINE_PATH.name}",
                file=sys.stderr,
            )
            return 1

        baseline = json.loads(BASELINE_PATH.read_text())
        expected = sum(n for codes in baseline.values() for n in codes.values())
        risen = compare(baseline, got)

        if risen:
            print(output)
            print("module typecheck REGRESSED against the recorded baseline:", file=sys.stderr)
            print("\n".join(risen), file=sys.stderr)
            print(
                "\nFix it, or — if the rise is deliberate and explained — re-record with\n"
                "  python scripts/typecheck_modules.py --baseline\n"
                "and say why in the commit. See ADR-0094 / BACKLOG-0009.",
                file=sys.stderr,
            )
            return 1

        if total < expected:
            print(output)
            print(
                f"module typecheck IMPROVED: {expected} -> {total}. Re-record the baseline:\n"
                f"  python scripts/typecheck_modules.py --baseline"
            )
            return 0

        print(f"module typecheck holding at the recorded baseline: {total} known finding(s).")
        print("Paying them down is BACKLOG-0134. Nothing new got in.")
        return 0
    finally:
        shutil.rmtree(VENDOR_ROOT, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
