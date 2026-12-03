"""Pydantic schemas for /api/users* (ADR-0027).

RTS-2: schemas defined before route bodies. Every field carries an `examples`
entry so the generated OpenAPI doc renders something meaningful (DOD-2, DOD-6).

Scope: list + create + delete. There is no `UserUpdate` yet — editing an
existing account's name/role/email is not part of this round (a named
follow-up, same as the original ADR-0026 scope boundary pattern).
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

# The three roles creatable through this endpoint. Deliberately excludes
# 'agency' (bootstrap-only, core/bootstrap.py, never via the API) — see
# routers/users.py's create_user for the additional 'admin'-requires-agency-
# caller check, which this Literal alone cannot express.
CreatableRole = Literal["admin", "editor", "author"]


class UserCreate(BaseModel):
    """Body of POST /api/users — agency/admin provisions a new account (ADR-0027).

    No `password` field: a created account starts with `password_hash=NULL`
    (`status='inactive'`) and activates itself the first time its owner
    completes the EXISTING self-serve password-reset flow. No invite email is
    sent by this endpoint — the caller (an agency/admin operator) is expected
    to tell the new person directly, out of band, to use "Forgot password."
    """

    first_name: str = Field(
        ...,
        min_length=1,
        max_length=100,
        description="New account holder's first name.",
        examples=["Jamie"],
    )
    last_name: str = Field(
        ...,
        min_length=1,
        max_length=100,
        description="New account holder's last name.",
        examples=["Rivera"],
    )
    email: str = Field(
        ...,
        min_length=1,
        max_length=254,
        description="Login email. Must not already belong to an account (EMAIL_TAKEN).",
        examples=["jamie@example.com"],
    )
    role: CreatableRole = Field(
        ...,
        description=(
            "'admin' | 'editor' | 'author'. Requesting 'admin' is rejected "
            "(FORBIDDEN) unless the caller is 'agency' — an 'admin' caller may "
            "create 'editor'/'author' only, never another 'admin'."
        ),
        examples=["editor"],
    )


class UserRead(BaseModel):
    """A roster row — GET /api/users list item, and POST /api/users's response.

    Never carries `password_hash` — there is no field for it here, not a
    field that happens to be omitted at serialization time. The shape itself
    makes the leak impossible, not just unlikely.
    """

    id: UUID = Field(..., description="Stable account identifier.")
    first_name: str | None = Field(
        None, description="Null for the bootstrap agency account (seeded from .env, no name)."
    )
    last_name: str | None = Field(None, description="Same nullability as first_name.")
    email: str = Field(..., examples=["jamie@example.com"])
    role: Literal["agency", "admin", "editor", "author"] = Field(
        ..., description="The full role set — unlike UserCreate, 'agency' can appear here."
    )
    status: Literal["inactive", "active"] = Field(
        ...,
        description=(
            "'inactive' means provisioned but no password set yet — the "
            "account activates itself on its first successful password reset."
        ),
    )
    created_at: datetime = Field(..., examples=["2026-07-01T16:00:00Z"])
    reset_email_failed: bool = Field(
        False,
        description=(
            "True only when this account is still 'inactive' AND a password-reset "
            "email to it has been logged as failed (core.email.EmailSendError, "
            "BACKLOG-0094 item 3). Without this an account stuck on a failed send "
            "looks identical to one that simply hasn't been activated yet. Always "
            "False once the account is 'active', even if a send failed earlier."
        ),
    )
