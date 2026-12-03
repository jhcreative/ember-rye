"""PR #240 S-2 — the reset link is attribute-escaped in the HTML email.

The link's base is operator configuration (APP_BASE_URL, else ORIGIN — `public_base_url`), and
a `"` in a base's PATH passes the base-URL check. Unescaped, it would close the `href` and let
the rest of the value become markup in the email. Configuration is not an outside party, but
two sources now feed this attribute, so the template stops trusting either of them.
"""

from __future__ import annotations

from emails.password_reset import render_html, render_text


def test_the_href_is_escaped() -> None:
    link = 'https://x.example/a"><script>alert(1)</script>/reset-password?token=t&v=1'
    html = render_html(link)
    assert '"><script>' not in html
    assert (
        'href="https://x.example/a&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;'
        '/reset-password?token=t&amp;v=1"' in html
    )


def test_an_ordinary_link_round_trips_and_text_is_untouched() -> None:
    link = "https://example.com/reset-password?token=abc"
    assert f'href="{link}"' in render_html(link)
    assert link in render_text(link)
