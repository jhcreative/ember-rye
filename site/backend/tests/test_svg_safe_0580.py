"""BACKLOG-0580: an SVG's url() names nothing outside the document, in any attribute.

0544 closed animations that retarget href, src and handlers. A paint or effect attribute takes a
CSS value, and `url()` there fetches: `fill="url(https://…)"` statically, or an animation's `to`,
`from`, `values` or `by` assigning one at render time. A viewer's browser then calls a third party
from the site's own image. Orly's cases: the value is read as CSS reads it (escapes decoded, case
folded, whitespace and quotes inside the parentheses ignored), every `url(` in it must name a
same-document fragment, and the CSS functions that fetch without `url(` are refused outright.
"""

from __future__ import annotations

import pytest

from core.svg_safe import SvgError, sanitize_svg

_SVG = '<svg xmlns="http://www.w3.org/2000/svg">{}</svg>'
_GRAD = (
    '<defs><linearGradient id="grad"><stop offset="0" stop-color="red"/></linearGradient></defs>'
)


def _code(markup: str) -> str | None:
    try:
        sanitize_svg(_SVG.format(markup))
    except SvgError as exc:
        return exc.code
    return None


@pytest.mark.parametrize(
    "markup",
    [
        # static presentation attributes
        '<rect fill="url(https://evil.test/p)"/>',
        '<rect stroke="url(https://evil.test/p#g)"/>',
        '<rect filter="url(https://evil.test/f.svg#f)"/>',
        '<rect clip-path="url(//evil.test/c#c)"/>',
        '<rect mask="url(evil.svg#m)"/>',  # relative: fetched from the site, then wherever it says
        '<path marker-end="url(https://evil.test/m#m)"/>',
        '<rect cursor="url(https://evil.test/c.png), auto"/>',
        # spellings a CSS parser reads as url(
        '<rect fill="URL(https://evil.test/p)"/>',
        "<rect fill=\"url( 'https://evil.test/p' )\"/>",
        '<rect fill="url(&quot;https://evil.test/p&quot;)"/>',
        '<rect fill="\\75 rl(https://evil.test/p)"/>',
        '<rect fill="\\000055RL(https://evil.test/p)"/>',
        '<rect fill="u\\rl(https://evil.test/p)"/>',
        '<rect fill="url(#grad) url(https://evil.test/p)"/>',  # one good, one not
        # fetching without url(
        '<rect mask="image-set(&quot;https://evil.test/m.png&quot; 1x)"/>',
        '<rect mask="-webkit-image-set(&quot;https://evil.test/m.png&quot; 1x)"/>',
        '<rect mask="image(&quot;https://evil.test/m.png&quot;)"/>',
        '<rect mask="src(&quot;https://evil.test/m.png&quot;)"/>',
        # animations assigning one at render time
        '<rect><animate attributeName="fill" to="url(https://evil.test/p)"/></rect>',
        '<rect><animate attributeName="fill" from="url(https://evil.test/p)" to="red"/></rect>',
        '<rect><animate attributeName="fill" values="red;url(https://evil.test/p)"/></rect>',
        '<rect><animate attributeName="fill" by="url(https://evil.test/p)"/></rect>',
        '<rect><set attributeName="fill" to="url(https://evil.test/p)"/></rect>',
        '<rect><animate attributeName="filter" to="url(https://evil.test/f#f)"/></rect>',
    ],
)
def test_a_url_naming_anything_outside_the_document_is_refused(markup: str) -> None:
    assert _code(markup) == "SVG_UNSAFE"


@pytest.mark.parametrize(
    "markup",
    [
        f'{_GRAD}<rect fill="url(#grad)"/>',
        f"{_GRAD}<rect fill=\"url('#grad')\"/>",
        f'{_GRAD}<rect fill="url( &quot;#grad&quot; )"/>',
        f'{_GRAD}<rect fill="url(#grad) red"/>',
        f'{_GRAD}<rect clip-path="url(#grad)" mask="url(#grad)" filter="url(#grad)"/>',
        f'{_GRAD}<rect><animate attributeName="fill" values="url(#grad);red;url(#grad)"/></rect>',
        f'{_GRAD}<rect><set attributeName="fill" to="url(#grad)"/></rect>',
        '<rect fill="red" stroke="#1E2A38"/>',
    ],
)
def test_a_same_document_fragment_is_still_accepted(markup: str) -> None:
    assert _code(markup) is None
