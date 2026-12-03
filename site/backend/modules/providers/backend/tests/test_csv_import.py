"""CSV parser tests — MOD-01 T-I6 (Orly gate). PURE: no DB, no app, no fixtures.

This file exercises the security-critical parser in isolation — it imports only
`csv_import` (stdlib-only) so it runs in ANY context, including before the module
is vendored into an instance. The router-level import behaviour (partial-accept,
skip reasons, transactionality) is tested separately in test_providers_import.py
against the running app.

Import style: when vendored the module sits at `app/modules/providers/backend/`,
so the running suite imports `from modules.providers.backend import csv_import`.
In the Tailor repo the same file is reachable as a sibling; both are covered by
importing the module object under test with a fallback so the file is runnable
in either layout.
"""

from __future__ import annotations

import pytest

try:  # vendored-instance layout
    from modules.providers.backend import csv_import as ci
except ModuleNotFoundError:  # in-repo sibling layout
    import csv_import as ci  # type: ignore[no-redef]  # the other layout's name for the same module


@pytest.mark.parametrize("trigger", ["=cmd()", "+1+1", "-2+3", "@SUM(A1)", "\t=x", "\r=x"])
def test_formula_injection_is_neutralised(trigger: str) -> None:
    """Any cell whose first non-space char is a formula trigger is quoted (inert)."""
    out = ci.sanitize_cell(trigger)
    assert out.startswith("'"), f"{trigger!r} not neutralised → {out!r}"
    # Value is PRESERVED (lossless): the original text is still present after the quote.
    assert out[1:] == trigger


def test_normal_cells_pass_through() -> None:
    assert ci.sanitize_cell("Acme Advisors") == "Acme Advisors"
    assert ci.sanitize_cell("") == ""
    assert ci.sanitize_cell("  spaced") == "  spaced"


def test_happy_parse_and_semicolon_split() -> None:
    raw = b"name,region_codes,service_slugs\nAcme,CA;TX,plumbing;electrical\n"
    rows = ci.parse_providers_csv(raw)
    assert len(rows) == 1
    assert rows[0].name == "Acme"
    assert rows[0].region_codes == ["CA", "TX"]
    assert rows[0].service_slugs == ["plumbing", "electrical"]
    assert rows[0].row == 2  # header is row 1


def test_injected_name_is_inert_through_parse() -> None:
    rows = ci.parse_providers_csv(b"name\n=HYPERLINK(evil)\n")
    assert rows[0].name.startswith("'=")


def test_oversize_rejected_before_parse() -> None:
    with pytest.raises(ci.CsvImportError, match="max size"):
        ci.parse_providers_csv(b"x" * (ci.MAX_UPLOAD_BYTES + 1))


def test_row_cap_enforced() -> None:
    big = b"name\n" + b"a\n" * (ci.MAX_ROWS + 5)
    with pytest.raises(ci.CsvImportError, match="max rows"):
        ci.parse_providers_csv(big)


def test_bad_encoding_rejected() -> None:
    with pytest.raises(ci.CsvImportError, match="UTF-8"):
        ci.parse_providers_csv(b"name\n\xff\xfe bad\n")


def test_malformed_csv_is_a_clean_error_not_a_crash() -> None:
    """A field larger than csv.field_size_limit raises _csv.Error during iteration;
    the parser turns it into a CsvImportError (→ 422), never a leaked 500 (Orly)."""
    big = b"name\n" + b"a" * 200_000 + b"\n"
    with pytest.raises(ci.CsvImportError, match="malformed"):
        ci.parse_providers_csv(big)


def test_missing_required_column_rejected() -> None:
    with pytest.raises(ci.CsvImportError, match="name"):
        ci.parse_providers_csv(b"title,foo\nx,y\n")


def test_blank_name_row_is_kept_for_router_to_skip() -> None:
    """A blank-name row is structurally kept (name='') so the router reports it
    skipped-with-reason under partial-accept — the parser doesn't silently drop it."""
    rows = ci.parse_providers_csv(b"name,description\n,orphan\nReal,desc\n")
    assert rows[0].name == "" and rows[1].name == "Real"


def test_utf8_bom_tolerated() -> None:
    rows = ci.parse_providers_csv("﻿name\nAcme\n".encode())
    assert rows[0].name == "Acme"


def test_case_insensitive_headers() -> None:
    rows = ci.parse_providers_csv(b"Name,Region_Codes\nAcme,ca\n")
    assert rows[0].name == "Acme"
    assert rows[0].region_codes == ["ca"]
