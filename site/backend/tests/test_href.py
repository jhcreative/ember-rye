r"""Direct unit tests for the shared public-href edge rule (`core/href.py`).

`core.href.safe_href` is THE security primitive every public href passes through
(gallery item link, inline run link, media embed). It deserves its own direct
coverage, not only the schema-level exercises in test_blocks.py.

AC map (BLOCKS-08):
  - AC-3 : https-only allow-list preserved — accept https://, /…, #…; refuse
           http://, //host, javascript:, data:, and any unenumerated scheme.
  - AC-4 : the DISGUISED protocol-relative off-site bypass is closed — a value that
           looks site-relative (leading `/`) but normalises to `//host` in the
           browser (`/\host`, `/<tab>/host`, `/<newline>/host`) is REFUSED. This is
           Orly's 2026-06-26 Low; the shared helper is the one source of truth so the
           client mirror cannot drift.
"""

from __future__ import annotations

import pytest

from core.href import safe_href

# --- AC-3: the accepted allow-list (unchanged) -----------------------------------


@pytest.mark.parametrize(
    "ok", ["https://example.com/p", "https://x", "/", "/services/web", "#section", "#"]
)
def test_safe_href_accepts_allowlist(ok: str) -> None:
    assert safe_href(ok) == ok


def test_safe_href_trims_accepted_value() -> None:
    assert safe_href("  https://ok/p  ") == "https://ok/p"


@pytest.mark.parametrize("blank", [None, "", "   "])
def test_safe_href_blank_is_no_link(blank: str | None) -> None:
    # An absent/blank link is a legitimate "no link", never an error.
    assert safe_href(blank) is None


# --- AC-3: the refused set (https-only preserved) --------------------------------


@pytest.mark.parametrize(
    "bad",
    [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "http://example.com",
        "//evil.example",
        "ftp://x",
        "mailto:a@b.co",
    ],
)
def test_safe_href_refuses_unsafe(bad: str) -> None:
    with pytest.raises(ValueError):
        safe_href(bad)


# --- AC-4: the disguised protocol-relative off-site bypass (Orly Low) ------------


@pytest.mark.parametrize(
    "bad",
    [
        "/\\host",          # backslash → browser maps to `/` → `//host` off-site
        "/\\\\host",        # `/\\host` → second char still `\` → off-site class
        "/\t/host",         # tab is URL-stripped → `//host` off-site
        "/\n/host",         # newline stripped → `//host` off-site
        "/\r/host",         # CR stripped → `//host` off-site
    ],
)
def test_safe_href_refuses_disguised_protocol_relative_AC4(bad: str) -> None:
    with pytest.raises(ValueError):
        safe_href(bad)


def test_safe_href_disguised_message_matches_protocol_relative() -> None:
    # Reuses the protocol-relative message (one verbatim string per failure class)
    # so the client mirror speaks the same language — no client/server drift.
    with pytest.raises(ValueError, match="protocol-relative"):
        safe_href("/\\host")


@pytest.mark.parametrize(
    "ok",
    [
        "/path/with/slashes",   # internal `/` after the first segment is fine
        "/a\\b",                # backslash AFTER the first char is just a path char
        "/services",            # ordinary site-relative
    ],
)
def test_safe_href_disguise_probe_does_not_overreach(ok: str) -> None:
    # The probe only fires when the SECOND significant char is `/`/`\` — a backslash
    # deeper in the path is a legitimate (if odd) same-origin path, not off-site.
    assert safe_href(ok) == ok
