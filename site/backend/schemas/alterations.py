"""Request/response contracts for the Alterations Ledger (ALT-04).

The ledger is a RECORD, not a tool. There is no create, update or delete schema here and
that is deliberate (ALT-00 D5, John: *"I dont want to code in workbench I want to direct
team"*). Alterations are written by the mechanisms that apply them — the scaffold's build
record (ALT-01), and ALT-02's site layer when it lands — never by this surface.

`MANIFEST_SCHEMA_VERSION` exists from day one for the reason PORT-02's `modules_installed`
turned out to matter: it shipped into every export and was read by nothing for months, and it
is the ONLY reason a module upgrade later became decidable at all (ADR-0070). A version field
costs nothing now and cannot be added retroactively to artifacts already in the wild.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

MANIFEST_SCHEMA_VERSION = 1


class AlterationOut(BaseModel):
    """One row of the ledger, as the workbench renders it."""

    model_config = ConfigDict(from_attributes=True)

    key: str = Field(description="Stable identity; what verification matches on.")
    label: str = Field(description="What it is, in plain words.")
    scope: str = Field(description="build | site | page.")
    summary: str = Field(description="What it changes and where it shows.")
    authored_at: datetime = Field(
        description=(
            "When the alteration was MADE. Immutable, and preserved byte-exactly through "
            "export/import — a rebuilt instance reports the ORIGINAL authoring date."
        )
    )
    applied_at: datetime | None = Field(
        description=(
            "When THIS instance applied it. NULL means CARRIED BUT NOT APPLIED: the record "
            "arrived and this instance could not apply it (a typeface withdrawn from the "
            "vendored library is the realistic case). Import warns rather than refusing "
            "precisely because nothing is lost — ADR-0075 — and this is the field that "
            "makes that claim honest."
        )
    )
    fingerprint: str = Field(description="sha256 over the canonical, semantic payload.")
    origin: str = Field(description="What applied it — a story id, an operator, a rebuild.")


class ManifestEntry(BaseModel):
    """The three fields that TRAVEL, and the whole comparison artifact.

    Deliberately not `applied_at`, which is expected to differ between two instances, and not
    `label`/`summary`, which an operator may legitimately have reworded. A diff that flags
    expected differences is a diff nobody reads.
    """

    key: str
    authored_at: str = Field(description="Canonical UTC ISO-8601 with a trailing Z.")
    fingerprint: str


class AlterationManifest(BaseModel):
    """What one instance publishes for another to compare against."""

    schema_version: int = MANIFEST_SCHEMA_VERSION
    generated_at: str
    alterations: list[ManifestEntry]


class SiteLayer(BaseModel):
    """The site-wide authored CSS and JS, as the public renderer consumes it.

    Empty strings rather than null: "this site has no site layer" is the common case and a
    normal one, and a nullable would push every consumer into a branch for the ordinary
    state. Same distinction `pages.html/js/scss` draws.
    """

    css: str = Field(default="", description="Site-wide authored CSS. Public routes only.")
    js: str = Field(default="", description="Site-wide authored JS. Public routes only.")


class VerifyRequest(BaseModel):
    """The OTHER instance's manifest, posted here to compare.

    POST rather than GET because the body is too large for a query string. **It mutates
    nothing** — stated here because the docstring IS the OpenAPI schema, and a future reader
    who assumes a POST writes would be wrong about the one endpoint whose whole job is to
    report.
    """

    model_config = ConfigDict(extra="forbid")

    manifest: AlterationManifest


class VerifyChange(BaseModel):
    """A key present on both sides whose fingerprints disagree."""

    key: str
    expected: str = Field(description="The fingerprint the OTHER instance carries.")
    actual: str = Field(description="The fingerprint THIS instance carries.")


class VerifyResponse(BaseModel):
    """The verdict, and the evidence behind it.

    `verified` is true ONLY when `missing` and `changed` are both empty. `extra` alone does
    not fail: an alteration present here and absent there cannot have LOST anything, which is
    the same reasoning ADR-0070 used to report a module upgrade rather than refuse it. Two
    identically-shaped cases must not get opposite answers.
    """

    verified: bool
    compared_against: int = Field(
        description=(
            "How many entries the supplied manifest carried. Reported so a caller can never "
            "read a pass off an EMPTY comparison — 'nothing was missing, therefore verified' "
            "is the vacuous pass this endpoint exists to avoid."
        )
    )
    missing: list[str] = Field(description="In the other manifest, absent here. FAILS.")
    changed: list[VerifyChange] = Field(description="Present both sides, differing. FAILS.")
    extra: list[str] = Field(description="Here and not there. Reported, does not fail.")
    unapplied: list[str] = Field(
        description=(
            "Carried but not applied here (`applied_at` IS NULL). FAILS — the alteration "
            "arrived and this instance is not rendering it, which is exactly the state a "
            "cutover must not proceed on (ADR-0075: import warns, verify fails)."
        )
    )
    note: str = Field(
        default="",
        description="Why a verdict was reached, when the verdict needs one.",
    )
