"""Dump the backend's OpenAPI spec — the source of truth for frontend types.

The frontend's `npm run gen:types` calls this, then runs `openapi-typescript` over
the output to regenerate `app/lib/api/types.gen.ts`. That closes the C-2 behavior
contract mechanically: the TS types are GENERATED from the live FastAPI schema, not
hand-maintained, so backend↔frontend drift fails the check instead of going silent.

Importing `main` validates settings at import (the AC-04.04 fail-fast contract), so
we seed safe fallbacks first — spec generation never opens the DB or a socket, so
in-memory placeholders are fine and never reach a real environment.

Usage:
    python scripts/dump_openapi.py            # → stdout
    python scripts/dump_openapi.py out.json   # → file
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

# Resolve `main`/`schemas`/`routers`/etc. from THIS backend tree, not from
# wherever else they might be importable. When run as a script, sys.path[0] is
# this `scripts/` directory, so the backend root is not on the path; and a venv
# may carry an editable install whose import finder maps these top-level names to
# a *different* checkout (e.g. a git worktree's venv pointing back at the main
# repo). Prepending the backend root makes the spec a faithful dump of the code
# sitting next to this script — the whole point of generating types from the
# live schema is defeated if it dumps a stale sibling checkout instead.
_BACKEND_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_BACKEND_ROOT))

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("JWT_SECRET", "x" * 32)
os.environ.setdefault("ADMIN_EMAIL", "admin@example.com")
os.environ.setdefault("ADMIN_PASSWORD_HASH", "x")

from main import app  # noqa: E402  (env must be seeded before main imports)


def main() -> None:
    # sort_keys=True is REQUIRED for parity with the framework CI drift gate
    # (scripts/gen-api-types.mjs, which dumps with sort_keys=True). Without it this
    # non-sorting dump produces a differently-ordered spec, openapi-typescript emits
    # differently-ordered members, and the instance's `npm run gen:types:check` reports
    # a phantom whole-spec diff against the committed (sorted) types.gen.ts. Keep these
    # two dumpers byte-identical (auto-memory reference_gen_types_check_misleads).
    spec = json.dumps(app.openapi(), indent=2, sort_keys=True)
    if len(sys.argv) > 1:
        with open(sys.argv[1], "w", encoding="utf-8") as fh:
            fh.write(spec + "\n")
    else:
        sys.stdout.write(spec)


if __name__ == "__main__":
    main()
