"""BACKLOG-0429 — the Signup block's optional per-block destination list, at the schema edge.

The routing and the refusal of a client-supplied list live with the route, in the email module
(modules/email/backend/tests/test_signup_block_destination.py). These hold what core owns: the
field is optional, blank means the site's list, a non-id is refused before the database, and a
block that does not use it stores the bytes a 1.1.0 box reads (T-1).
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import MAX_SIGNUP_LIST_REF_LEN, PageBlock, SignupBlock

_ADAPTER: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


def _signup(**over: object) -> dict[str, object]:
    return {"type": "signup", "title": "Get the catalog", **over}


def test_absent_list_is_the_site_list_and_is_not_stored() -> None:
    block = SignupBlock.model_validate(_signup())
    assert block.list_ref is None
    assert "list_ref" not in block.model_dump(mode="json")


@pytest.mark.parametrize("blank", [None, "", "   "])
def test_blank_list_means_the_site_list(blank: object) -> None:
    """An emptied editor field (or an explicit null) is the same as never set: not stored."""
    dumped = _ADAPTER.dump_python(_ADAPTER.validate_python(_signup(list_ref=blank)), mode="json")
    assert "list_ref" not in dumped


@pytest.mark.parametrize("ref", ["8123456", "a1b2c3d4e5", "list_01-x"])
def test_a_provider_id_is_kept_trimmed(ref: str) -> None:
    dumped = _ADAPTER.dump_python(
        _ADAPTER.validate_python(_signup(list_ref=f"  {ref} ")), mode="json"
    )
    assert dumped["list_ref"] == ref


@pytest.mark.parametrize(
    "bad",
    [
        "812 3456",  # whitespace inside
        "https://app.kit.com/forms/8123456",  # a URL, not an id
        "<script>",
        "x" * (MAX_SIGNUP_LIST_REF_LEN + 1),
        8123456,  # a number is not a string id
    ],
)
def test_a_value_that_is_not_an_id_is_refused(bad: object) -> None:
    with pytest.raises(ValidationError):
        SignupBlock.model_validate(_signup(list_ref=bad))
