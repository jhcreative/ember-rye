"""BACKLOG-0544: stored SVG carries no way to set a link target outward.

The invariant: an accepted SVG has no reference attribute (`href`, `xlink:href`, `src`)
that points anywhere but a same-document `#fragment`, and nothing that can SET one later.
Animation elements (`animate`, `set`) can assign an attribute at render time, so any that
targets a reference attribute is refused, whatever value it carries. And the scheme check
reads a value the way a browser's URL parser does, ignoring ASCII whitespace and controls,
so a scheme split by them is still the scheme.
"""

from __future__ import annotations

import pytest

from core.svg_safe import SvgError, sanitize_svg

_SVG = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">{}</svg>'

# Spellings of a script-scheme link target: case, and the whitespace and control
# characters a URL parser strips from a scheme.
_SCHEME_VARIANTS = [
    "javascript:void(0)",
    "JavaScript:void(0)",
    " javascript:void(0)",
    "java&#x09;script:void(0)",
    "java&#x0A;script:void(0)",
    "java&#x0D;script:void(0)",
    "&#x01;javascript:void(0)",
    "data:text/html,x",
    "vbscript:x",
    "https://example.test/x",
    "#ok",  # even a fragment: an animation never needs to retarget a link
]


def _refused(markup: str) -> bool:
    try:
        sanitize_svg(_SVG.format(markup))
    except SvgError as exc:
        return exc.code in {"SVG_UNSAFE", "SVG_MALFORMED"}  # an XML-illegal control is malformed
    return False


@pytest.mark.parametrize("target", ["href", "xlink:href", "HREF", " href ", "src"])
@pytest.mark.parametrize("element", ["animate", "set"])
@pytest.mark.parametrize("value", _SCHEME_VARIANTS)
def test_no_animation_may_set_a_reference_attribute(element: str, target: str, value: str) -> None:
    attr = "to" if element == "set" else "values"
    assert _refused(f'<a href="#a"><{element} attributeName="{target}" {attr}="{value}"/></a>')


@pytest.mark.parametrize("value", [v for v in _SCHEME_VARIANTS if not v.startswith("#")])
def test_no_reference_attribute_points_outward(value: str) -> None:
    assert _refused(f'<a href="{value}"><path d="M0 0"/></a>')
    assert _refused(f'<a xlink:href="{value}"><path d="M0 0"/></a>')


@pytest.mark.parametrize(
    "markup",
    [
        '<rect width="1" height="1" fill="java&#x09;script:x"/>',
        '<rect width="1"><animate attributeName="fill" values="java&#x0A;script:x"/></rect>',
    ],
)
def test_a_split_script_scheme_is_refused_in_any_attribute(markup: str) -> None:
    assert _refused(markup)


def test_an_ordinary_animation_is_still_accepted() -> None:
    out = sanitize_svg(
        _SVG.format(
            '<circle r="4"><animate attributeName="opacity" values="0;1" dur="1s"/></circle>'
        )
    )
    assert "animate" in out


# Cesar's review: the target check is on `attributeName` itself, on ANY element (a listed set of
# animation tags missed `animateColor`, and a future one would too), in any prefix, case or
# whitespace; and an `attributeName` naming an event handler is refused the same way.
@pytest.mark.parametrize(
    "element", ["animate", "set", "animateColor", "animateMotion", "animateTransform", "g"]
)
@pytest.mark.parametrize(
    "target", ["href", "xlink:href", "HREF", " href ", "Xlink:Href", "src", "SRC", "foo:src"]
)
def test_no_element_may_name_a_reference_attribute_as_its_target(element: str, target: str) -> None:
    assert _refused(f'<rect width="1"><{element} attributeName="{target}" to="#a"/></rect>')


@pytest.mark.parametrize("target", ["onclick", "ONLOAD", " onmouseover", "x:onfocus"])
@pytest.mark.parametrize("element", ["set", "animate", "animateColor"])
def test_no_element_may_name_an_event_handler_as_its_target(element: str, target: str) -> None:
    assert _refused(f'<rect width="1"><{element} attributeName="{target}" to="1"/></rect>')
