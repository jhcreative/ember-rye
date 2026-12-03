"""Encrypted-at-rest custody for ESP credentials entered in the editor (EMAIL-F2f).

Security-critical; per the pedagogical-comments standard every control names its threat.

WHAT CHANGED AND WHY. Until F2f an ESP key could only arrive as an environment variable set at
deploy. That is the safest possible posture — a stolen database contained no key material at all
— but it means changing a key is an ssh, a hand-edit of `.env`, and a container recreate, and
that variables added to `.env.template` after a site was built never reach it (the live `.env` is
generated once and nothing reconciles it). This module lets the key be set from the editor
instead, and pays for that with encryption at rest.

THE RESIDUAL RISK, STATED PLAINLY (Orly, BP-6):

  * A DATABASE-ONLY compromise — an exposed Postgres, a dumped volume, a SQL-injection read —
    newly yields ciphertext. It is useless without the key-encryption key, which is derived from
    `JWT_SECRET` and lives only in the environment. Defense in depth is preserved: an attacker
    needs BOTH the database and the environment, which is strictly more than before.
  * BACKUPS ARE UNCHANGED. The DR archive already contains `.env` (age-encrypted), so ESP keys
    have always been in backups. Storing ciphertext in the database that is in the same archive
    does not widen that.
  * AN EDITOR-ROLE COMPROMISE can now replace a key. That is not a new capability class — an
    editor could already repoint signups by changing the provider and list — but it is now a
    quieter way to do the same thing, which is why every write is audited.

THE CONTROLS:

  * AES-256-GCM (AEAD). The ciphertext is authenticated, so a tampered row fails to decrypt
    rather than yielding attacker-chosen bytes.
  * THE KEK IS DERIVED, NEVER STORED. `derive_subkey` HMACs `JWT_SECRET` under a LABEL, so this
    key is independent of every other subsystem's (the F1 `client_hint` lesson) and there is no
    second root secret to custody. Rotating `JWT_SECRET` invalidates stored credentials — which
    is correct, and is why `configured()` treats an undecryptable row as NOT configured rather
    than as an error.
  * THE ADDITIONAL AUTHENTICATED DATA BINDS THE CIPHERTEXT TO ITS ROW: (tenant, provider, slot).
    Without it, someone with database WRITE access could copy one row's ciphertext into another
    provider's row and silently redirect a tenant's subscribers to a list they control, without
    ever knowing the key. With it, a moved ciphertext simply fails to decrypt.
  * A FRESH 96-bit NONCE PER SEAL. GCM catastrophically loses confidentiality on nonce reuse
    under the same key, so it is `os.urandom` per encryption and stored beside the ciphertext —
    never derived from the row, never a counter.
"""

from __future__ import annotations

import hashlib
import os
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.log_scrub import register_secret

from .credentials import derive_subkey
from .models import EmailCredential

# Versioned so the derivation can roll without colliding with the old one. A different label is
# a different key: existing rows would fail to decrypt and read as "not configured", which is the
# honest outcome for a scheme change (and the reason the version is in the label at all).
_KEK_LABEL = b"email-credential-encryption-v1"

# GCM's standard nonce size. 12 bytes is the size the construction is defined for; anything else
# goes through an extra derivation with no benefit.
_NONCE_BYTES = 12


class CredentialUnsealable(RuntimeError):
    """A stored credential could not be decrypted — a tampered row, a ciphertext moved between
    rows, or a rotated `JWT_SECRET`. Fixed prose: it must never quote the row or the key."""


def _kek() -> bytes:
    """The 32-byte key-encryption key. Derived on every call rather than cached: it is cheap
    (one HMAC), and a module-level cache is one more place a live key can be read out of."""
    return derive_subkey(_KEK_LABEL)


def _aad(tenant_id: str, provider: str, slot: str) -> bytes:
    """The row's identity, authenticated alongside the ciphertext. Separator is `|`, which none
    of the three components can contain (a tenant id and a provider name are allowlisted tokens,
    and slot is one of two constants) — so the encoding is unambiguous and cannot be confused by
    a crafted tenant id."""
    return f"{tenant_id}|{provider}|{slot}".encode()


def seal(secret: str, *, tenant_id: str, provider: str, slot: str) -> tuple[bytes, bytes]:
    """Encrypt `secret` for exactly this (tenant, provider, slot). Returns (nonce, ciphertext)."""
    if not secret:
        raise ValueError("refusing to seal an empty secret")
    register_secret(secret)  # BACKLOG-0242: an ESP key lives in the DB, never in the env
    nonce = os.urandom(_NONCE_BYTES)
    ciphertext = AESGCM(_kek()).encrypt(nonce, secret.encode(), _aad(tenant_id, provider, slot))
    return nonce, ciphertext


def unseal(nonce: bytes, ciphertext: bytes, *, tenant_id: str, provider: str, slot: str) -> str:
    """Decrypt a stored credential, verifying it belongs to this row.

    Raises `CredentialUnsealable` — with fixed prose — on a bad tag, which covers tampering, a
    ciphertext moved between rows, and a rotated `JWT_SECRET` alike. The caller cannot tell those
    apart, and deliberately so: distinguishing them would leak whether a given ciphertext is
    valid somewhere else.
    """
    try:
        secret = AESGCM(_kek()).decrypt(nonce, ciphertext, _aad(tenant_id, provider, slot)).decode()
    except (InvalidTag, ValueError) as exc:
        raise CredentialUnsealable(
            "a stored email credential could not be decrypted for this site"
        ) from exc
    register_secret(secret)  # BACKLOG-0242: from here on no log line can carry it
    return secret


def fingerprint(secret: str) -> str:
    """A short, NON-SECRET label for a key, so the editor can show which one is installed and
    tell two apart across a rotation.

    A truncated SHA-256 of a high-entropy provider key: not reversible, and not brute-forceable
    the way a hash of a low-entropy secret (a password) would be. This is what `key_id` shows —
    it is never the key, and it is safe to log.
    """
    return hashlib.sha256(secret.encode()).hexdigest()[:12]


# ── The stored-credential layer ───────────────────────────────────────────────
#
# Kept in this file rather than a sibling because every function here either seals or unseals:
# splitting them would put the crypto and its only callers a file apart, and make it easy to add
# a sixth accessor that forgets the AAD. Everything below takes an explicit session — resolution
# happens where a session already exists (the registry), never inside an adapter.

_SLOTS = ("primary", "secondary")


async def load_keys(session: AsyncSession, *, tenant_id: str, provider: str) -> list[str]:
    """The stored keys for a provider, primary first — the same order and meaning as the
    environment pair, so two-key rotation behaves identically whichever source is in use.

    A row that will NOT DECRYPT IS SKIPPED, not raised. `JWT_SECRET` rotation invalidates every
    stored credential, and the honest consequence of that is "this site has no key" — which the
    editor already knows how to show — rather than a 500 on every signup. Skipping also means a
    tampered row degrades to the same state instead of taking the path down.
    """
    rows = (
        await session.execute(
            select(EmailCredential).where(
                EmailCredential.tenant_id == tenant_id,
                EmailCredential.provider == provider,
            )
        )
    ).scalars().all()
    by_slot = {row.slot: row for row in rows}
    keys: list[str] = []
    for slot in _SLOTS:
        row = by_slot.get(slot)
        if row is None:
            continue
        try:
            keys.append(
                unseal(
                    row.nonce, row.ciphertext, tenant_id=tenant_id, provider=provider, slot=slot
                )
            )
        except CredentialUnsealable:
            continue
    return keys


async def load_all(
    session: AsyncSession, *, tenant_id: str, providers: Iterable[str]
) -> dict[str, list[str]]:
    """Every provider's stored keys in one go, for publishing through `credentials.resolved`.
    Providers with nothing stored are omitted entirely, so the environment fallback still
    applies to them — the override map means "use these", never "there are none"."""
    out: dict[str, list[str]] = {}
    for provider in providers:
        keys = await load_keys(session, tenant_id=tenant_id, provider=provider)
        if keys:
            out[provider] = keys
    return out


async def store_key(
    session: AsyncSession, *, tenant_id: str, provider: str, slot: str, secret: str
) -> str:
    """Seal `secret` into (tenant, provider, slot), replacing whatever was there. Returns the
    non-secret fingerprint. Does NOT commit — the caller owns the transaction, because a write
    here is verified against the live provider before it is allowed to stand."""
    if slot not in _SLOTS:
        raise ValueError(f"unknown credential slot {slot!r}")
    nonce, ciphertext = seal(secret, tenant_id=tenant_id, provider=provider, slot=slot)
    row = (
        await session.execute(
            select(EmailCredential).where(
                EmailCredential.tenant_id == tenant_id,
                EmailCredential.provider == provider,
                EmailCredential.slot == slot,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        row = EmailCredential(
            id=uuid.uuid4(), tenant_id=tenant_id, provider=provider, slot=slot,
            nonce=nonce, ciphertext=ciphertext, fingerprint=fingerprint(secret),
            rotated_at=datetime.now(UTC),
        )
        session.add(row)
    else:
        row.nonce, row.ciphertext = nonce, ciphertext
        row.fingerprint = fingerprint(secret)
        row.rotated_at = datetime.now(UTC)
    await session.flush()
    return row.fingerprint


async def clear_key(
    session: AsyncSession, *, tenant_id: str, provider: str, slot: str
) -> bool:
    """Remove a stored credential. True if one was there. The environment value (if any) becomes
    the active key again, which is the documented fallback rather than a surprise."""
    row = (
        await session.execute(
            select(EmailCredential).where(
                EmailCredential.tenant_id == tenant_id,
                EmailCredential.provider == provider,
                EmailCredential.slot == slot,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        return False
    await session.delete(row)
    await session.flush()
    return True


async def describe(
    session: AsyncSession, *, tenant_id: str, provider: str
) -> dict[str, dict[str, object]]:
    """What the editor may see: per slot, the fingerprint and when it was set. NO ciphertext, no
    nonce, and nothing derived from the key beyond the fingerprint (ADR-0056 §7)."""
    rows = (
        await session.execute(
            select(EmailCredential).where(
                EmailCredential.tenant_id == tenant_id,
                EmailCredential.provider == provider,
            )
        )
    ).scalars().all()
    return {
        row.slot: {"fingerprint": row.fingerprint, "rotated_at": row.rotated_at.isoformat()}
        for row in rows
    }
