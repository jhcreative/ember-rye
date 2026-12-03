"""Path P for the email module (ADR-0053, PORT-03).

Small surface, one hard rule.

## What ports

    mod_email_config     which ESP, and which list. Configuration a human entered, and
                         re-entering it on every rebuild is exactly the "manual bridging"
                         ADR-0053 constraint 4 exists to avoid.

    mod_email_consent    the record that a subscriber gave permission (ADR-0056 §9,
                         double opt-in). Ported on Orly's recommendation, John's call
                         2026-08-06. A rebuilt site that mails a list whose consent proof
                         was left behind has lost its EVIDENCE, not its convenience.

                         `occurred_at` is the moment of consent and `created_at` the
                         moment it was recorded. Both are exported verbatim and both must
                         arrive unchanged: consent stamped at import time is not evidence
                         of anything, and a record that quietly re-dates itself is worse
                         than a missing one because it looks authoritative.

## What NEVER ports

    mod_email_credential   The ESP key. Encrypted at rest against a key derived from the
                           instance's JWT_SECRET (EMAIL-F2f), so on a rebuilt instance it
                           would import as undecryptable bytes — but "it would not work
                           anyway" is not the reason it is excluded. The rule is that
                           CREDENTIALS DO NOT ENTER THE EXPORT, so that the artifact an
                           admin downloads over HTTP (PORT-04) is never a key-bearing
                           file, whatever else changes about it later.

                           An operator re-enters the ESP key on the rebuild, through the
                           editor, in the order reference-sites.md documents:
                           credential → provider → list.

    mod_email_mirror_job   Queue state — in-flight handoffs to the ESP, with attempt
                           counts and next-attempt times. Ephemeral by design, and
                           replaying a rebuilt site's old queue would re-fire handoffs
                           that already happened.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.canonical import canon_row, decanon_row, sort_rows

from .models import EmailConfig, EmailConsent

CONFIG_COLUMNS = [
    "id",
    "tenant_id",
    "provider",
    "default_list_ref",
    # EMAIL-F3: the checkout destination travels like the signup one. An export written before
    # this column existed simply lacks the key, and `decanon_row` lands it NULL — which is the
    # "use the signup form" state, so an older bundle imports with today's behaviour intact.
    "checkout_list_ref",
    "updated_at",
]

# No `nonce`, no `ciphertext`, no `fingerprint` — those are EmailCredential's columns and
# this module has no business naming them. Listed as an explicit absence because the
# export builds from hand-written column lists precisely so that carrying a new column is
# a decision rather than an automatic disclosure.
CONSENT_COLUMNS = [
    "id",
    "tenant_id",
    "contact_ref",
    "email",
    "normalized_email",
    "consent",
    "consent_text",
    "consent_version",
    "provider",
    "list_ref",
    "source_surface",
    # The two timestamps that make this evidence rather than a row.
    "occurred_at",
    "created_at",
]


async def export_module(session: AsyncSession) -> dict[str, Any]:
    """Canonical, JSON-safe export of the email module's portable rows."""
    configs = (await session.execute(select(EmailConfig))).scalars().all()
    consents = (await session.execute(select(EmailConsent))).scalars().all()

    return {
        "config": sort_rows([canon_row(c, CONFIG_COLUMNS) for c in configs]),
        "consent": sort_rows([canon_row(c, CONSENT_COLUMNS) for c in consents]),
    }


async def clear_module(session: AsyncSession) -> None:
    """Empty this module's tables so the import RECREATES rather than appends (PORT-06).

    The stakes here are not row counts. `mod_email_consent` is proof-of-consent: a
    `--replace` into a live site previously kept the existing consent rows and added the
    export's copies, leaving two records of the same person's single decision with the same
    timestamp. Duplicated evidence is worse than missing evidence, because it still looks
    like evidence — and the round trip already asserts by name that consent must come back
    carrying its ORIGINAL timestamp (ADR-0056 §9, Orly's BP-6 review).

    Order is `import_module`'s FK order reversed: consent rows before the config they
    reference.
    """
    for model in (EmailConsent, EmailConfig):
        await session.execute(delete(model))
    await session.flush()


async def import_module(session: AsyncSession, data: dict[str, Any]) -> None:
    """Write the email half back. Runs inside core's import transaction."""
    for key, model in (("config", EmailConfig), ("consent", EmailConsent)):
        for row in data.get(key) or []:
            session.add(model(**decanon_row(row, model)))
        await session.flush()
