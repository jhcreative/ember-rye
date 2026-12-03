"""BACKLOG-0431 — the Signup block's optional owner notice, at the schema edge.

The sending lives with the route, in the email module (modules/email/backend/tests/
test_signup_owner_notice.py). These hold what core owns: the flag is optional, an unticked box is
the same as never set, and a block that does not use it stores the bytes a 1.1.0 box reads (T-1).
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import PageBlock, SignupBlock

_ADAPTER: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


def _signup(**over: object) -> dict[str, object]:
    return {"type": "signup", "title": "Get the catalog", **over}


def _dumped(**over: object) -> dict[str, object]:
    dumped = _ADAPTER.dump_python(_ADAPTER.validate_python(_signup(**over)), mode="json")
    assert isinstance(dumped, dict)
    return dumped


def test_absent_is_no_notice_and_is_not_stored() -> None:
    assert SignupBlock.model_validate(_signup()).notify_owner is None
    assert "notify_owner" not in _dumped()


@pytest.mark.parametrize("unticked", [None, False])
def test_an_unticked_box_stores_nothing(unticked: object) -> None:
    assert "notify_owner" not in _dumped(notify_owner=unticked)


def test_a_ticked_box_is_stored_true() -> None:
    assert _dumped(notify_owner=True)["notify_owner"] is True


@pytest.mark.parametrize("bad", ["maybe", 2, {"to": "x@example.test"}])
def test_a_value_that_is_not_a_tick_is_refused(bad: object) -> None:
    with pytest.raises(ValidationError):
        SignupBlock.model_validate(_signup(notify_owner=bad))
