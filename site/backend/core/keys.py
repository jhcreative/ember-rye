"""Agent API key generation, hashing, and validation.

This module is the second of the three security-critical files (auth.py,
keys.py, policy.py). API keys are how AI agents authenticate to /api/* —
agents do not have JWT cookies, they have a 32-byte random secret passed
in the X-API-Key header. The validation path runs on every agent request,
so its CPU cost is a system-wide concern (T-D2).

----- Algorithm choice, fixed by ADR-0001 -----

API key hashing → SHA-256 + secrets.compare_digest. NOT bcrypt.
    Why SHA-256 (a fast hash) is correct here, even though it would be wrong
    for passwords:
      - The input is a 32-byte cryptographically-random key produced by
        secrets.token_urlsafe(32). The keyspace is 2^256. Brute force is not
        a threat — there is no input space small enough to enumerate.
      - bcrypt's slowness costs ~50-100ms per validation. At any meaningful
        request rate, that adds up to a self-inflicted DoS amplification
        surface (T-D2). Every authenticated agent request would burn a
        bcrypt-call worth of CPU on our box.
      - SHA-256 verifies in microseconds — three to four orders of magnitude
        cheaper at no security cost given the high-entropy input.

    Why secrets.compare_digest (constant-time compare):
      - A naive `==` on bytes returns at the first differing byte. That
        difference is measurable as a timing side-channel — an attacker
        can iteratively learn the correct prefix of a stored hash byte by
        byte. T-I5 captures this class of attack.
      - secrets.compare_digest takes constant time regardless of where the
        mismatch occurs. The standard library guarantees the property; we
        do not roll our own.

    Why 32-byte token_urlsafe entropy:
      - secrets.token_urlsafe(32) yields 256 bits of entropy in a URL-safe
        base64 string. That puts the keyspace beyond any conceivable brute
        force, online or offline, today and for the foreseeable future.
      - URL-safe encoding lets the key be passed in headers and copied into
        config files without escaping concerns.

NEVER use bcrypt for API keys. NEVER swap secrets.compare_digest for `==`.
NEVER reduce the entropy below 32 bytes. These three are the contract.

S1-04 ships these as STUBS. Comments fix the WHY now; implementation is S2.
"""

from __future__ import annotations

# Module-level constants — pinned by ADR-0001.
API_KEY_BYTES = 32  # 256 bits of entropy. Do not reduce.
API_KEY_PREFIX_LEN = 6  # First 6 chars logged for forensics (T-I2 / T-S2 detection).


def generate_api_key() -> tuple[str, str, str]:
    """Mint a new agent API key.

    Returns: (raw_key, key_hash, key_prefix).
      - raw_key: shown to the operator exactly once at issuance, never stored.
      - key_hash: SHA-256 hex digest, stored in api_keys.key_hash.
      - key_prefix: first 6 chars of raw_key, stored in api_keys.key_prefix
        for forensic correlation in logs (so a leaked-key trail can be
        traced back to which key issued the requests).

    Why this exists / what threat it preserves: T-S2 (stolen API key). The
    "shown once, hashed at rest" pattern means a database breach does NOT
    yield usable keys — only hashes. Combined with revocation and
    last_used_at tracking, key compromise is detectable and recoverable.

    What would break if removed/weakened: storing raw keys turns a DB leak
    into instant compromise of every agent integration. Reusing keys, or
    encoding them with insufficient entropy, makes guessing tractable.

    Non-obvious constraints: the raw key must be returned to the caller in
    the same response as the issuance API call. There is no "show me the
    key again" endpoint — the operator who issued it is the only one who
    ever sees it. If they lose it, they revoke and re-issue.
    """
    raise NotImplementedError("Implemented in S2.")


def hash_api_key(raw_key: str) -> str:
    """SHA-256 hash of an API key for at-rest storage.

    Why this exists / what threat it preserves: T-S2 — the api_keys table
    stores hashes, never plaintext. A read-only DB compromise yields nothing
    an attacker can replay against /api/*.

    What would break if removed/weakened: bcrypt here is the T-D2
    amplification trap — see module docstring. A fast non-cryptographic hash
    (e.g., a CRC) would be vulnerable to collision attacks. SHA-256 is the
    sweet spot: cryptographic, fast, no third-party dependency.

    Non-obvious constraints: SHA-256 over the raw key string (UTF-8 bytes),
    hex-encoded for storage. The same encoding must be used on both
    generation and verification — this is what the constant-time compare
    operates on.
    """
    raise NotImplementedError("Implemented in S2.")


def verify_api_key(raw_key: str, stored_hash: str) -> bool:
    """Constant-time comparison of a presented key against the stored hash.

    What this does: hash_api_key(raw_key), then compare to stored_hash with
    secrets.compare_digest. Return True if and only if equal.

    Why this exists / what threat it preserves:
      - T-S2 (stolen API key) — this is the validation gate. If it lies,
        attackers get in.
      - T-I5-class timing-side-channel — secrets.compare_digest takes
        constant time regardless of where the bytes differ, so an attacker
        cannot learn the hash byte-by-byte through repeated probes.

    What would break if removed/weakened:
      - Using `==` on the digests is THE classic mistake — it leaks the
        position of the first differing byte through timing. An attacker
        with the ability to issue many requests and measure response time
        can recover the hash one byte at a time.
      - Skipping the hash and comparing raw keys directly would mean the DB
        had to store plaintext keys (or the hash had to happen out-of-band),
        either of which collapses the T-S2 defense.

    Non-obvious constraints: secrets.compare_digest requires both inputs to
    be the same type (str-vs-str or bytes-vs-bytes). Mixing types raises
    TypeError, which is the right behavior — we want a hard error, not a
    silent False that masks a bug. The caller passes strings; we keep it
    that way end to end.
    """
    raise NotImplementedError("Implemented in S2.")
