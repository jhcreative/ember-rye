"""BACKLOG-0292 — the reserved-slug list and its frontend mirror are one list.

`core/pages.py::RESERVED_SLUGS` is the rule the API enforces. The frontend's
`app/lib/reserved-slugs.ts` repeats it so the create form can refuse a slug before
the round trip. Both files said "mirror exactly", and nothing checked it: the
backend reserved `workbench` and the frontend `editor` (the route's retired name),
so the form accepted a slug the API then refused. This test reads the TypeScript
set and compares it with the Python one, so either side changing alone fails.

The frontend sits beside the backend in the templates tree (`frontend-react/`) and
in a generated instance (`frontend/`); the test looks in both and fails if it finds
neither, because a parity test that passes on a missing file checks nothing.
"""

from __future__ import annotations

import re
from pathlib import Path

from core.pages import RESERVED_SLUGS

_BACKEND = Path(__file__).resolve().parents[1]
_CANDIDATES = [
    _BACKEND.parent / "frontend-react" / "app" / "lib" / "reserved-slugs.ts",
    _BACKEND.parent / "frontend" / "app" / "lib" / "reserved-slugs.ts",
]


def _frontend_set() -> set[str]:
    path = next((p for p in _CANDIDATES if p.is_file()), None)
    assert path is not None, f"reserved-slugs.ts not found at {[str(p) for p in _CANDIDATES]}"
    source = path.read_text()
    block = re.search(r"RESERVED_SLUGS\s*=\s*new Set\(\[(.*?)\]\)", source, re.S)
    assert block, f"no `RESERVED_SLUGS = new Set([...])` in {path}"
    body = re.sub(r"//[^\n]*", "", block.group(1))
    return set(re.findall(r"'([^']+)'", body))


def test_frontend_mirror_equals_the_backend_list() -> None:
    frontend = _frontend_set()
    assert frontend, "the frontend set parsed as empty"
    only_backend = sorted(RESERVED_SLUGS - frontend)
    only_frontend = sorted(frontend - RESERVED_SLUGS)
    assert not only_backend and not only_frontend, (
        f"reserved slugs drifted — backend only: {only_backend}; frontend only: {only_frontend}"
    )


def test_every_literal_workbench_segment_is_reserved() -> None:
    """Every `/workbench/<literal>` first segment in the route table is reserved.

    A page's editor is `/workbench/<slug>`; a literal route with the same first
    segment shadows it. The route table is the source of the literals, so a new
    Workbench tab added without reserving its word fails here.
    """
    routes = next(
        (
            p.parent.parent / "routes.ts"
            for p in _CANDIDATES
            if (p.parent.parent / "routes.ts").is_file()
        ),
        None,
    )
    assert routes is not None, "routes.ts not found beside reserved-slugs.ts"
    source = routes.read_text()
    # The Workbench layout's direct children: from `route("workbench", …, [` up to the
    # editor's own `route("workbench/:slug"`, the lines at the children's indent.
    start = source.index('route("workbench",')
    end = source.index('route("workbench/:slug"')
    literals = {
        m.group(1).split("/")[0]
        for m in re.finditer(r'^    route\("([a-z][a-z0-9/:-]*)"', source[start:end], re.M)
    }
    assert len(literals) >= 5, f"found {sorted(literals)}; the pattern no longer matches routes.ts"
    missing = sorted(literals - RESERVED_SLUGS)
    assert not missing, f"/workbench literals a page slug could shadow: {missing}"
