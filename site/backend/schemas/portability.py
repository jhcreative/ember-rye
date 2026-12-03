"""Request/response contracts for the admin export download (PORT-04, ADR-0053)."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class ExportRequest(BaseModel):
    """What an admin must supply to carry a whole site out of the building.

    Two secrets, doing two different jobs, and neither substitutes for the other.

    `password` RE-AUTHENTICATES: a live session is not sufficient authority to take an
    artifact that contains every user's bcrypt hash and the entire order record. A
    hijacked or borrowed tab must not be able to do this silently.

    `passphrase` SEALS the archive that comes back. It is never stored, never compared
    against anything, and never leaves the request — it exists only to derive the key the
    file is encrypted under, so what lands in a Downloads folder is not a plaintext hash
    dump (ADR-0053 amendment, Orly's conditions).
    """

    model_config = ConfigDict(extra="forbid")

    password: str = Field(
        ...,
        min_length=1,
        description="The caller's own account password, re-entered at download time.",
    )
    passphrase: str = Field(
        ...,
        min_length=12,
        description=(
            "Passphrase the downloaded archive is encrypted under. Minimum 12 characters "
            "— this is the ONLY thing protecting the file once it leaves the server, and "
            "it is guessed offline at attacker-chosen speed. Never stored."
        ),
    )
