"""Passphrase-sealed export archives (PORT-04, ADR-0053 amendment).

An export carries users' `password_hash` by design (ADR-0053 constraint 4 — no manual
bridging), every hash at or below the caller's tier (BACKLOG-0540: an admin's export leaves
the agency's out). Behind `docker exec` that needs host access. Behind an HTTP endpoint a
hijacked admin session becomes a complete offline password-cracking corpus, so the file
that lands in a Downloads folder must not be a plaintext hash dump. The admin supplies a
passphrase at download time and the archive is sealed to it.

## Why not `age`, which the story and `backup.sh` both name

`backup.sh` runs on a deploy box, in a shell, where `age` is the right tool and installing
a binary is free. This runs *inside the backend container*, which has **no `age`** — the
image installs no system packages at all (`Dockerfile`), and adding one to shell out to a
subprocess from a request handler buys nothing here. `cryptography>=42` is already a
dependency, and AES-256-GCM under a KDF is already how this product encrypts secrets at
rest (EMAIL-F2f / ADR-0059 `keystore.py`). So the same primitives, in-process:

    scrypt(passphrase, salt) -> 32-byte key  ->  AES-256-GCM(archive)

The guarantee the story asked for is unchanged — the artifact is unreadable without the
passphrase and the passphrase never leaves the request. What changes is the container
format, so the operator gets a decryptor: `tools/portability/decrypt-export.py`. An
archive nobody can open is the same defect as an export nobody can import.

## The format, and why it is shaped this way

    line 1   b"TAILOR-SEALED-EXPORT-v1\\n"      magic + format version
    line 2   JSON header + b"\\n"                kdf params, salt, nonce — all public
    rest     AES-256-GCM ciphertext

**The header is the AAD.** It carries the KDF cost parameters, and an attacker who could
rewrite them to `n=2` would turn a strong passphrase into a weak one while the file still
decrypted. Binding it as associated data means any edit to the header fails the GCM tag
instead. Nothing in the header is secret — salt and nonce are public by construction — the
point is that they are *authentic*.

**The params are written down rather than assumed.** A future change to scrypt's cost must
not make today's archives unreadable, which is exactly what a hardcoded constant in the
decryptor would cause. The reader takes them from the file.

**A fresh 96-bit nonce per seal**, from `os.urandom`, never derived, never a counter — GCM
loses confidentiality catastrophically on nonce reuse (the same rule `keystore.py` states).
Here every seal also has a fresh salt, so the key differs per archive too.
"""

from __future__ import annotations

import json
import os
from base64 import b64decode, b64encode
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

MAGIC = b"TAILOR-SEALED-EXPORT-v1\n"

_SALT_BYTES = 16
_NONCE_BYTES = 12  # GCM is defined for 96 bits; anything else is a different construction
_KEY_BYTES = 32  # AES-256

# ~100ms and ~32MB per attempt on ordinary hardware. The cost is the whole defence for a
# human-chosen passphrase: it is what makes an offline guessing run against a stolen
# archive expensive rather than instant.
_SCRYPT_N = 2**15
_SCRYPT_R = 8
_SCRYPT_P = 1


class SealedExportError(Exception):
    """Raised when an archive cannot be opened. Deliberately says nothing about why."""


def _derive(passphrase: str, salt: bytes, *, n: int, r: int, p: int) -> bytes:
    return Scrypt(salt=salt, length=_KEY_BYTES, n=n, r=r, p=p).derive(passphrase.encode())


def seal(data: bytes, passphrase: str) -> bytes:
    """Seal `data` under `passphrase`. A blank passphrase is refused, never defaulted.

    Fail-closed on a missing passphrase is the same posture `backup.sh` takes on a missing
    `age` recipient: the failure mode being prevented is an unencrypted archive that
    nobody noticed was unencrypted.
    """
    if not passphrase:
        raise SealedExportError("a passphrase is required — refusing to write an unsealed export")

    salt = os.urandom(_SALT_BYTES)
    nonce = os.urandom(_NONCE_BYTES)
    header: dict[str, Any] = {
        "kdf": "scrypt",
        "n": _SCRYPT_N,
        "r": _SCRYPT_R,
        "p": _SCRYPT_P,
        "salt": b64encode(salt).decode(),
        "nonce": b64encode(nonce).decode(),
        "cipher": "AES-256-GCM",
    }
    header_bytes = json.dumps(header, sort_keys=True).encode() + b"\n"
    key = _derive(passphrase, salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P)
    # The header is the AAD: rewriting the KDF cost downward must break the tag, not
    # silently weaken the file.
    ciphertext = AESGCM(key).encrypt(nonce, data, header_bytes)
    return MAGIC + header_bytes + ciphertext


def unseal(blob: bytes, passphrase: str) -> bytes:
    """Open a sealed archive. Raises `SealedExportError` on any failure.

    One error for every failure — wrong passphrase, truncated file, tampered header. A
    message that distinguished them would tell someone holding a stolen archive which of
    their guesses was closer, which is exactly the signal an offline attack wants.
    """
    if not blob.startswith(MAGIC):
        raise SealedExportError("not a sealed Tailor export")
    rest = blob[len(MAGIC) :]

    newline = rest.find(b"\n")
    if newline < 0:
        raise SealedExportError("sealed export is truncated")
    header_bytes = rest[: newline + 1]
    ciphertext = rest[newline + 1 :]

    try:
        header = json.loads(header_bytes)
        salt = b64decode(header["salt"])
        nonce = b64decode(header["nonce"])
        # Read from the file, never assumed: an archive sealed under different costs must
        # still open after those costs change.
        key = _derive(passphrase, salt, n=header["n"], r=header["r"], p=header["p"])
        return AESGCM(key).decrypt(nonce, ciphertext, header_bytes)
    except (InvalidTag, KeyError, ValueError, TypeError) as exc:
        raise SealedExportError("could not open the sealed export") from exc
