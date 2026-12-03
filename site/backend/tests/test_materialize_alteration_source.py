"""Materializing a site-layer alteration's authored source back to disk (ADR-0089).

  AC-MAT.1  `source.<kind>_text` present → written to `styles_dir/<basename>`, verbatim
  AC-MAT.2  no `source` key, or `source` not a dict → no-op, nothing written
  AC-MAT.3  `source` present but no `_text` key (pre-ADR-0089 payload, or a plain `.css`
            source with nothing distinct to carry) → no-op, not an error
  AC-MAT.4  both css and js present → both written, in that order
  AC-MAT.5  `needs_source_materialize` (the importer's own check) agrees with AC-MAT.1/3
            on the same shapes, so the CLI note and the actual write never disagree
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from core.materialize_alteration_source import materialize
from core.portability.importer import needs_source_materialize


def _export(*alteration_rows: dict[str, Any]) -> dict[str, Any]:
    return {"alterations": list(alteration_rows)}


def _site_row(payload: dict[str, Any]) -> dict[str, Any]:
    return {"scope": "site", "payload": payload}


def test_writes_css_text_to_basename(tmp_path: Path) -> None:
    payload = {
        "css": ".a{color:red}",
        "source": {"css": "site-typography.scss", "css_text": "// authored\n.a{color:red}"},
    }
    written = materialize(payload, tmp_path)
    assert written == [tmp_path / "site-typography.scss"]
    assert (tmp_path / "site-typography.scss").read_text() == "// authored\n.a{color:red}"


def test_writes_both_css_and_js(tmp_path: Path) -> None:
    payload = {
        "css": ".a{}",
        "js": "console.log(1)",
        "source": {
            "css": "site.scss",
            "css_text": "// css",
            "js": "site.js",
            "js_text": "// js",
        },
    }
    written = materialize(payload, tmp_path)
    assert written == [tmp_path / "site.scss", tmp_path / "site.js"]
    assert (tmp_path / "site.scss").read_text() == "// css"
    assert (tmp_path / "site.js").read_text() == "// js"


def test_no_source_key_is_a_noop(tmp_path: Path) -> None:
    assert materialize({"css": ".a{}"}, tmp_path) == []
    assert list(tmp_path.iterdir()) == []


def test_source_not_a_dict_is_a_noop(tmp_path: Path) -> None:
    assert materialize({"css": ".a{}", "source": "not-a-dict"}, tmp_path) == []


def test_basename_without_text_is_a_noop(tmp_path: Path) -> None:
    """Pre-ADR-0089 payload: `source.css` (basename) with no `css_text` sibling."""
    payload = {"css": ".a{}", "source": {"css": "site.scss"}}
    assert materialize(payload, tmp_path) == []
    assert list(tmp_path.iterdir()) == []


def test_creates_parent_directory(tmp_path: Path) -> None:
    styles_dir = tmp_path / "frontend" / "app" / "styles"
    payload = {"css": ".a{}", "source": {"css": "site.scss", "css_text": "// x"}}
    written = materialize(payload, styles_dir)
    assert written == [styles_dir / "site.scss"]
    assert (styles_dir / "site.scss").read_text() == "// x"


def test_needs_source_materialize_true_for_text_payload() -> None:
    export = _export(_site_row({"css": ".a{}", "source": {"css": "s.scss", "css_text": "x"}}))
    assert needs_source_materialize(export) is True


def test_needs_source_materialize_false_for_basename_only_payload() -> None:
    export = _export(_site_row({"css": ".a{}", "source": {"css": "s.scss"}}))
    assert needs_source_materialize(export) is False


def test_needs_source_materialize_false_for_no_alterations() -> None:
    assert needs_source_materialize({"alterations": []}) is False
    assert needs_source_materialize({}) is False


def test_needs_source_materialize_ignores_non_site_scope() -> None:
    export = _export(
        {"scope": "build", "payload": {"source": {"css": "s.scss", "css_text": "x"}}}
    )
    assert needs_source_materialize(export) is False


def test_needs_source_materialize_tolerant_of_null_payload() -> None:
    """A row with `payload: null` must not raise — AC-MAT.5 covers agreement, not just truth."""
    export = _export({"scope": "site", "payload": None})
    assert needs_source_materialize(export) is False
