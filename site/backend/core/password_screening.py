"""Known-compromised-password screening (BACKLOG-0001, NIST SP 800-63B §5.1.1.2).

Security-critical (with core/auth.py, core/password_reset.py). Pedagogical
comments per the standard: what it does, why, and what it defends against.

WHY THIS MODULE EXISTS: the codebase enforces an 8-character floor and cites
NIST SP 800-63B for it. That standard drops composition rules (upper/lower/
digit/symbol) *because* it assumes the verifier screens the proposed secret
against a corpus of known-breached passwords — the screening is what does the
work the composition rules used to pretend to do. Taking the floor without the
screening and citing the standard for it made the citation promise more than
the code delivered. The breached password the tests use (`_BREACHED` in
tests/test_password_screening.py) passes every rule enforced before this module
existed, and appears in essentially every public breach corpus.

WHAT IT DEFENDS AGAINST: credential stuffing — the highest-volume attack
against this shape of application. An attacker does not guess; they replay
username/password pairs already leaked elsewhere. Rate limiting does not stop
it (the attacker only needs one attempt per account) and a slow KDF does not
stop it (they are not cracking a hash, they already have the plaintext). The
only defense that works is refusing to let the credential BE one of the leaked
ones. `core/auth.py`'s own hash_password docstring names the gap precisely:
bcrypt makes offline brute force infeasible "against any password that isn't
on a top-1000 list". This module is the part that handles the list.

THE PRIVACY PROPERTY — k-ANONYMITY (Orly's call, 2026-08-06): we never send
the password, and never send a full hash of it. We SHA-1 the candidate, send
the first FIVE hex characters of the digest, and receive every known-breached
suffix sharing that prefix — several hundred to a few thousand of them. The
comparison happens here, in this process. The remote end learns that somebody
somewhere considered a password in a bucket of ~2^35 possibilities; it cannot
learn which, cannot identify the account, and cannot reconstruct the secret.
SHA-1 is correct here and is NOT being used as a security primitive — it is
the corpus's index. Its collision weakness is irrelevant to a prefix lookup,
and there is no alternative: the digest algorithm is fixed by the corpus.

We also send `Add-Padding: true`, which makes the response a fixed-ish size.
Without it the RESPONSE LENGTH itself is a side channel — an observer on the
wire could narrow the bucket by how many suffixes came back. Padded entries
arrive with an occurrence count of ZERO and must be discarded, which is why
`_suffix_is_breached` parses the count instead of matching the suffix alone.
Matching on the suffix alone would let a padding entry produce a FALSE
BREACH and lock a user out of a perfectly good password.

FAIL OPEN, LOUDLY. If the corpus cannot be reached — network down, timeout,
5xx, malformed body — the password is allowed and the failure is logged at
WARNING. This is deliberate and it is the right call for this product: a
client locked out of their own site because a third-party service was down is
a worse outcome, and a more likely one, than a weak password. Screening is a
defense-in-depth control layered on a credential that is already bcrypt-hashed,
rate-limited, and reachable only through a single-use emailed token. It is not
load-bearing on its own, so it must never be the reason a reset fails.
"""

from __future__ import annotations

import hashlib
import logging
from enum import Enum

import httpx

from core.config import get_settings

logger = logging.getLogger(__name__)

# The corpus indexes by SHA-1 and splits the digest 5 + 35. Both halves are
# fixed by the API, not by us — see the k-anonymity note in the module docstring.
_PREFIX_LEN = 5

_USER_AGENT = "tailor-password-screening"


class ScreenOutcome(Enum):
    """The three honest answers to "is this password known-breached?"

    UNAVAILABLE is a distinct value on purpose (PQ-5). Collapsing it into CLEAN
    would make an outage indistinguishable from a pass, and the caller would
    report a check it never actually performed — the precise failure the team's
    "a green result whose precondition was absent is not a result" rule names.
    """

    CLEAN = "clean"
    BREACHED = "breached"
    UNAVAILABLE = "unavailable"


def _digest_parts(plaintext: str) -> tuple[str, str]:
    """SHA-1 the candidate and split it into (prefix, suffix), both uppercase.

    Only `prefix` ever leaves this process. `suffix` is what we compare
    locally against the returned bucket.
    """
    # Why the sha1 line below carries S324: ruff flags sha1 as an insecure hash, and it is
    # right about that in general — but SHA-1 is not being used as a security primitive
    # here. It is the breach corpus's INDEX, fixed by the corpus and not chosen by us; there
    # is no alternative digest that would let us query it. Collision resistance is
    # irrelevant to a prefix lookup, and nothing about the result is trusted as
    # proof of anything. The password's actual protection is bcrypt (core/auth.py).
    digest = hashlib.sha1(plaintext.encode("utf-8")).hexdigest().upper()  # noqa: S324 — corpus index
    return digest[:_PREFIX_LEN], digest[_PREFIX_LEN:]


def _suffix_is_breached(body: str, suffix: str) -> bool:
    """Scan a range response for `suffix` with a NON-ZERO occurrence count.

    Body shape is one `SUFFIX:COUNT` per line. The count filter is load-bearing,
    not cosmetic: `Add-Padding: true` injects synthetic entries whose count is 0
    precisely so the response size reveals nothing. Treating those as hits would
    reject passwords that were never breached at all.
    """
    for line in body.splitlines():
        candidate, _, count = line.strip().partition(":")
        if candidate.upper() != suffix:
            continue
        try:
            occurrences = int(count)
        except ValueError:
            # A malformed count on a line that otherwise matches. Refusing to
            # guess: treat it as no evidence rather than inventing a breach.
            return False
        return occurrences > 0
    return False


async def screen_password(plaintext: str) -> ScreenOutcome:
    """Check `plaintext` against the known-breached corpus. Never raises.

    Returns BREACHED only on positive evidence. Every failure mode — disabled by
    config, network error, timeout, non-200, unreadable body — returns
    UNAVAILABLE, which callers treat as "allow, and log" (see module docstring).
    """
    settings = get_settings()
    if not settings.PASSWORD_SCREENING_ENABLED:
        return ScreenOutcome.UNAVAILABLE

    prefix, suffix = _digest_parts(plaintext)
    url = f"{settings.PASSWORD_SCREENING_URL.rstrip('/')}/{prefix}"

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(settings.PASSWORD_SCREENING_TIMEOUT_SECONDS),
            # follow_redirects=False: the host is a fixed, operator-configured
            # constant and never user input, so there is no SSRF surface here to
            # re-guard per hop (unlike core/integrations/rss.py, where the URL
            # comes from a feed record). A redirect from this endpoint is
            # unexpected; treat it as unavailable rather than chase it.
            follow_redirects=False,
            headers={"User-Agent": _USER_AGENT, "Add-Padding": "true"},
        ) as client:
            response = await client.get(url)
    except httpx.HTTPError as exc:
        # Bare `httpx.HTTPError` covers timeout, connect, read and protocol
        # errors — every way the call can fail without an answer.
        logger.warning("password screening unavailable (request failed): %s", exc)
        return ScreenOutcome.UNAVAILABLE

    if response.status_code != 200:
        logger.warning("password screening unavailable (HTTP %s from corpus)", response.status_code)
        return ScreenOutcome.UNAVAILABLE

    try:
        body = response.text
    except UnicodeDecodeError as exc:
        logger.warning("password screening unavailable (undecodable body): %s", exc)
        return ScreenOutcome.UNAVAILABLE

    return ScreenOutcome.BREACHED if _suffix_is_breached(body, suffix) else ScreenOutcome.CLEAN
