"""The shop's words: the platform defaults a merchant may replace, and their caps.

Each default is what every shop shows until its owner writes its own; the owner's text lives in
`mod_ecom_config`, and NULL there means "this default". They live here, not in `schemas.py`,
because that file sits at its BACKLOG-0233 ceiling and these are words, not shapes.
"""

from __future__ import annotations

from typing import Annotated

from pydantic import BeforeValidator, Field

#: The module's NEUTRAL paid-ending line (BACKLOG-0180). It is shown BEFORE the send runs, so it
#: says the receipt is going, never that it went (0335). No brand noun. A merchant replaces it
#: in `mod_ecom_config.paid_line`; Rockstar's own words live in Rockstar's row.
PAID_LINE_DEFAULT = (
    "We're emailing your receipt now. If you joined our list at checkout, a second email asks you "
    "to confirm — click through and you are on it."
)

PAID_LINE_MAX = 400

#: The gift card box's placeholder (BACKLOG-0370; John's words, 2026-10-05). A merchant replaces it
#: in `mod_ecom_config.gift_placeholder` from Shipping & Tax. One line, so 80 characters: what fits
#: the box it describes at the drawer's width.
GIFT_PLACEHOLDER_DEFAULT = "Add text for hand written note"

GIFT_PLACEHOLDER_MAX = 80


def _one_line(value: object) -> object:
    """The placeholder as one clean line, BEFORE its length is judged (0369's cold review, N2).

    Control characters go (a NUL would make Postgres raise: a 500 on an editor route); any run of
    whitespace, a pasted newline included, becomes one space; blank becomes None, which stores NULL
    and reads as the default. Non-strings pass through for the type check to refuse.
    """
    if not isinstance(value, str):
        return value
    kept = "".join(ch for ch in value if ch.isprintable() or ch.isspace())
    return " ".join(kept.split()) or None


#: The write type for `gift_placeholder`: cleaned first, then held to 80.
#: The cap sits on the `str` arm alone: on the whole union it would be applied to None and raise.
GiftPlaceholderIn = Annotated[
    Annotated[str, Field(max_length=GIFT_PLACEHOLDER_MAX)] | None, BeforeValidator(_one_line)
]
