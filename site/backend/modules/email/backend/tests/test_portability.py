"""PORT-03 / ADR-0053 — the email module's Path P export and import.

Two things are being pinned here, and the second one is Orly's:

1. Consent records travel, with their timestamps intact (AC-9, John's call 2026-08-06).
2. The ESP credential does NOT travel, ever (AC-3).

Runs vendored — module suites only execute from a scaffolded instance tree.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.modules import module_exporters, module_importers
from modules.email.backend import portability
from modules.email.backend.models import EmailConfig, EmailConsent, EmailCredential
from modules.email.backend.portability import (
    CONSENT_COLUMNS,
    export_module,
    import_module,
)

TENANT = "default"


# --- AC-3: the credential never leaves ---------------------------------------


def test_no_credential_column_is_exportable() -> None:
    """Asserted as an absence, over the module's whole column surface.

    The rule is not "the ciphertext would be useless on a rebuild" — it would be, since
    the key derives from the instance's JWT_SECRET. The rule is that credentials do not
    enter the export at all, so the artifact an admin downloads over HTTP (PORT-04) is
    never a key-bearing file whatever else changes about it later.
    """
    surface = json.dumps(
        {name: getattr(portability, name) for name in dir(portability) if name.endswith("_COLUMNS")}
    )
    for secret in ("ciphertext", "nonce", "fingerprint", "rotated_at", "slot"):
        assert secret not in surface, f"'{secret}' reached the email export surface"


@pytest.mark.asyncio
async def test_a_stored_credential_does_not_appear_in_the_export(
    db_session: AsyncSession,
) -> None:
    """The mechanical version of AC-3: put a credential in the database, export, grep.

    A column-list assertion proves the intent; this proves the outcome, which is the one
    Orly signs.
    """
    db_session.add(
        EmailCredential(
            tenant_id=TENANT,
            provider="kit",
            slot="primary",
            nonce=b"0123456789ab",
            ciphertext=b"SUPERSECRETCIPHERTEXTVALUE",
            fingerprint="fp-do-not-export",
        )
    )
    await db_session.commit()

    data = await export_module(db_session)
    serialised = json.dumps(data, default=str)
    assert "SUPERSECRETCIPHERTEXT" not in serialised
    assert "fp-do-not-export" not in serialised
    assert "credential" not in data


def test_the_mirror_queue_is_not_exportable() -> None:
    """Replaying a rebuilt site's old queue would re-fire handoffs that already happened."""
    surface = json.dumps(
        {name: getattr(portability, name) for name in dir(portability) if name.endswith("_COLUMNS")}
    )
    for leaked in ("idempotency_key", "next_attempt_at", "attempts", "pending_handoff"):
        assert leaked not in surface


# --- AC-9: consent is evidence, and evidence is dated ------------------------


def test_both_consent_timestamps_are_exported() -> None:
    """`occurred_at` is when they agreed; `created_at` is when we recorded it."""
    assert "occurred_at" in CONSENT_COLUMNS
    assert "created_at" in CONSENT_COLUMNS
    for column in ("consent", "consent_text", "consent_version", "email"):
        assert column in CONSENT_COLUMNS, f"{column} is part of the proof and must travel"


@pytest.mark.asyncio
async def test_consent_round_trips_with_its_original_timestamp(
    db_session: AsyncSession,
) -> None:
    """AC-9. Consent stamped at import time is not evidence of anything.

    This is the assertion that would fail if the import were ever rewritten to let the
    column default fire — which is exactly how a re-dating bug arrives, and exactly what
    the round trip caught on `pages.updated_at` (PORT-02, first run).
    """
    consent_id = uuid.uuid4()
    agreed_at = datetime(2026, 3, 14, 9, 30, tzinfo=UTC)
    db_session.add(
        EmailConsent(
            id=consent_id,
            tenant_id=TENANT,
            contact_ref=str(uuid.uuid4()),
            email="subscriber@example.com",
            normalized_email="subscriber@example.com",
            consent=True,
            consent_text="I agree to receive the newsletter.",
            consent_version="v1",
            provider="kit",
            list_ref="9741938",
            source_surface="signup_block",
            occurred_at=agreed_at,
        )
    )
    await db_session.commit()

    exported = await export_module(db_session)
    row = next(c for c in exported["consent"] if c["id"] == str(consent_id))
    assert row["occurred_at"] == "2026-03-14T09:30:00Z"

    # Wipe and import it back, as a rebuild would.
    await db_session.execute(EmailConsent.__table__.delete())
    await db_session.commit()
    await import_module(db_session, exported)
    await db_session.commit()

    landed = (
        await db_session.execute(select(EmailConsent).where(EmailConsent.id == consent_id))
    ).scalar_one_or_none()
    assert landed is not None, "the consent record did not import"
    assert landed.consent_text == "I agree to receive the newsletter."

    # Compared in CANONICAL form, not as raw datetimes. The test database is SQLite and
    # hands back a NAIVE datetime; Postgres hands back an aware one. `.astimezone(UTC)` on
    # the naive value would silently read it as LOCAL time and shift it by the runner's
    # offset — a test that fails in one timezone and passes in another, asserting nothing
    # about the code. `canon()` is the thing that defines equality across both stores, so
    # it is what the assertion should use.
    reexported = await export_module(db_session)
    landed_row = next(c for c in reexported["consent"] if c["id"] == str(consent_id))
    assert landed_row["occurred_at"] == "2026-03-14T09:30:00Z", "consent was re-dated on import"
    assert landed_row == row, "the consent record did not survive the round trip unchanged"


# --- the seam ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_seam_no_longer_reports_email_as_absent(db_session: AsyncSession) -> None:
    exporters = module_exporters()
    if "email" not in exporters:
        pytest.skip("email is not installed in this instance")
    data = await exporters["email"](db_session)
    assert data.get("__exporter__") != "absent"
    assert "consent" in data and "config" in data


@pytest.mark.asyncio
async def test_email_now_has_an_importer_in_the_seam() -> None:
    importers = module_importers()
    if "email" not in importers:
        pytest.skip("email is not installed in this instance")
    assert callable(importers["email"])


@pytest.mark.asyncio
async def test_config_ports_so_the_esp_wiring_is_not_re_entered(
    db_session: AsyncSession,
) -> None:
    """Which ESP and which list is configuration a human entered — it should not be
    re-derived on every rebuild. The KEY is re-entered; the wiring is not."""
    db_session.add(EmailConfig(tenant_id=TENANT, provider="kit", default_list_ref="9741938"))
    await db_session.commit()

    data = await export_module(db_session)
    assert any(
        c["provider"] == "kit" and c["default_list_ref"] == "9741938" for c in data["config"]
    )


@pytest.mark.asyncio
async def test_checkout_list_round_trips_and_an_older_bundle_lands_null(
    db_session: AsyncSession,
) -> None:
    """EMAIL-F3 AC-F3.5 / R5. The checkout destination is configuration a human entered and
    travels like the signup one — the rebuild routine's "all settings intact" depends on it.
    And every export on disk today predates the column: such a bundle must import cleanly and
    land NULL, which is the "use the signup form" state, not an error and not a guess."""
    db_session.add(
        EmailConfig(
            tenant_id=TENANT,
            provider="kit",
            default_list_ref="9741938",
            checkout_list_ref="5550000",
        )
    )
    await db_session.commit()

    exported = await export_module(db_session)
    row = next(c for c in exported["config"])
    assert row["checkout_list_ref"] == "5550000"
    assert "ciphertext" not in row and "nonce" not in row  # still no credential columns

    await db_session.execute(delete(EmailConfig))
    await db_session.commit()
    await import_module(db_session, exported)
    await db_session.commit()
    landed = (await db_session.execute(select(EmailConfig))).scalar_one()
    assert landed.default_list_ref == "9741938" and landed.checkout_list_ref == "5550000"

    # An export written by a Tailor before email06 — the key is simply absent.
    older = {"config": [{k: v for k, v in row.items() if k != "checkout_list_ref"}], "consent": []}
    await db_session.execute(delete(EmailConfig))
    await db_session.commit()
    await import_module(db_session, older)
    await db_session.commit()
    landed = (await db_session.execute(select(EmailConfig))).scalar_one()
    assert landed.default_list_ref == "9741938"
    assert landed.checkout_list_ref is None, "an older bundle must land the fallback state"
