"""PORT-04 — the admin export download (ADR-0053 amendment).

Every test here is one of Orly's conditions for lifting ADR-0053's CLI-only trigger. The
thing being defended is specific: the export contains every user's bcrypt hash, and the
change from `docker exec` to HTTP turns "needs host access" into "needs a session".
"""

from __future__ import annotations

import io
import tarfile
from collections.abc import Sequence
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password
from core.config import get_settings
from core.portability.sealed import MAGIC, SealedExportError, seal, unseal
from core.rate_limit import export_limiter
from models.audit_log import AuditLog
from models.pages import Page
from models.users import User
from tests.conftest import make_role_client

PASSPHRASE = "a-long-enough-passphrase"
ADMIN_PASSWORD = "PortFourTest1234!"


# --- the sealed container ----------------------------------------------------


def test_seal_round_trips() -> None:
    blob = seal(b"the whole site", PASSPHRASE)
    assert blob.startswith(MAGIC)
    assert unseal(blob, PASSPHRASE) == b"the whole site"


def test_the_plaintext_does_not_appear_in_the_sealed_blob() -> None:
    """The point of the exercise, asserted directly."""
    blob = seal(b"$2b$12$averyrecognisablebcrypthashvalue", PASSPHRASE)
    assert b"$2b$12$" not in blob
    assert b"bcrypt" not in blob


def test_a_blank_passphrase_is_refused_not_defaulted() -> None:
    """Fail-closed, the same posture backup.sh takes on a missing age recipient.

    The failure being prevented is an unencrypted archive nobody noticed was unencrypted.
    """
    with pytest.raises(SealedExportError):
        seal(b"anything", "")


def test_the_wrong_passphrase_fails() -> None:
    blob = seal(b"secret", PASSPHRASE)
    with pytest.raises(SealedExportError):
        unseal(blob, "not-the-passphrase")


def test_every_cryptographic_failure_gives_the_SAME_error() -> None:
    """No oracle. A message distinguishing "wrong passphrase" from "tampered" tells
    someone working through a stolen archive which of their guesses was closer.

    The invariant is about CRYPTOGRAPHIC failures specifically. "This is not a sealed
    Tailor export at all" is a format check on a file the caller can already see, tells an
    attacker nothing they did not bring with them, and is worth saying plainly — so it is
    deliberately outside this assertion rather than folded in for symmetry.
    """
    blob = seal(b"secret", PASSPHRASE)
    messages = set()

    with pytest.raises(SealedExportError) as caught:
        unseal(blob, "wrong-passphrase-entirely")
    messages.add(str(caught.value))

    with pytest.raises(SealedExportError) as caught:  # header tampered
        unseal(blob.replace(b'"n": 32768', b'"n": 00002'), PASSPHRASE)
    messages.add(str(caught.value))

    with pytest.raises(SealedExportError) as caught:  # ciphertext truncated
        unseal(blob[:-4], PASSPHRASE)
    messages.add(str(caught.value))

    assert len(messages) == 1, f"the cryptographic failure modes are distinguishable: {messages}"


def test_tampering_with_the_kdf_cost_breaks_the_tag() -> None:
    """The header is the AAD. An attacker who could rewrite n=32768 to n=2 would turn a
    strong passphrase into a weak one while the file still opened."""
    blob = seal(b"secret", PASSPHRASE)
    weakened = blob.replace(b'"n": 32768', b'"n": 00002')
    assert weakened != blob, "the test did not actually modify the header"
    with pytest.raises(SealedExportError):
        unseal(weakened, PASSPHRASE)


def test_two_seals_of_the_same_bytes_differ() -> None:
    """Fresh salt and fresh nonce per seal. Identical ciphertext would leak that two
    archives have identical contents, and GCM loses confidentiality on nonce reuse."""
    assert seal(b"same", PASSPHRASE) != seal(b"same", PASSPHRASE)


# --- the endpoint ------------------------------------------------------------


@pytest.fixture
async def admin_password(db_session: AsyncSession) -> str:
    """Set a known password on the bootstrap admin and hand back the plaintext.

    The bootstrap hash comes from `ADMIN_PASSWORD_HASH` in settings, so the plaintext is
    not knowable here — and re-authentication is the one thing these tests must exercise
    for real rather than forge. Setting it explicitly is the only honest way to hold both
    halves.
    """
    settings = get_settings()
    user = (
        await db_session.execute(
            select(User).where(User.email == settings.ADMIN_EMAIL.strip().lower())
        )
    ).scalar_one()
    user.password_hash = hash_password(ADMIN_PASSWORD)
    await db_session.commit()
    return ADMIN_PASSWORD


@pytest.mark.asyncio
async def test_anonymous_is_refused(anon_client: AsyncClient) -> None:
    response = await anon_client.post(
        "/api/portability/export", json={"password": "x", "passphrase": PASSPHRASE}
    )
    assert response.status_code in (401, 403)
    assert MAGIC not in response.content


@pytest.mark.asyncio
async def test_a_non_admin_is_refused(
    _override_get_session_dep: None, db_session: AsyncSession
) -> None:
    """AC-1. An editor may hold a great deal of content access and still not be entitled
    to carry the whole site out — including every other user's bcrypt hash."""
    editor = await make_role_client(db_session, "editor", "editor-port04@example.com")
    response = await editor.post(
        "/api/portability/export",
        json={"password": ADMIN_PASSWORD, "passphrase": PASSPHRASE},
    )
    assert response.status_code == 403
    assert MAGIC not in response.content, "bytes were emitted before the role gate"


@pytest.mark.asyncio
async def test_a_live_session_is_not_enough_without_the_password(
    admin_client: AsyncClient, admin_password: str
) -> None:
    """AC-2. The whole difference between a hijacked tab and an authorised human."""
    response = await admin_client.post(
        "/api/portability/export",
        json={"password": "not-the-real-password", "passphrase": PASSPHRASE},
    )
    assert response.status_code == 401
    assert MAGIC not in response.content


@pytest.mark.asyncio
async def test_a_short_passphrase_is_rejected(
    admin_client: AsyncClient, admin_password: str
) -> None:
    response = await admin_client.post(
        "/api/portability/export",
        json={"password": admin_password, "passphrase": "short"},
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_an_admin_gets_a_sealed_archive_that_opens_and_unpacks(
    admin_client: AsyncClient, admin_password: str, db_session: AsyncSession
) -> None:
    """AC-4 / AC-8. One export format, two triggers — and the images are in it."""
    db_session.add(Page(slug="about-port04", title="About", status="published", blocks=[]))
    await db_session.commit()

    response = await admin_client.post(
        "/api/portability/export",
        json={"password": admin_password, "passphrase": PASSPHRASE},
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert "attachment;" in response.headers["content-disposition"]
    assert response.headers["x-tailor-media-missing"] == "0"

    opened = unseal(response.content, PASSPHRASE)
    with tarfile.open(fileobj=io.BytesIO(opened), mode="r:gz") as archive:
        names = archive.getnames()
    assert "./export.json" in names, f"no export.json in the archive: {names[:10]}"
    assert any("media" in n for n in names), "the media directory did not travel"


@pytest.mark.asyncio
async def test_the_download_is_not_readable_without_the_passphrase(
    admin_client: AsyncClient, admin_password: str
) -> None:
    """AC-3. What lands in a Downloads folder is not a plaintext hash dump."""
    response = await admin_client.post(
        "/api/portability/export",
        json={"password": admin_password, "passphrase": PASSPHRASE},
    )
    assert response.status_code == 200
    assert b"$2b$" not in response.content, "a bcrypt hash is readable in the download"
    with pytest.raises(SealedExportError):
        unseal(response.content, "a-completely-different-passphrase")


@pytest.mark.asyncio
async def test_every_attempt_is_audited(
    admin_client: AsyncClient, admin_password: str, db_session: AsyncSession
) -> None:
    """AC-6. Taking the highest-value artifact this system produces — or failing to —
    must never be invisible."""
    await admin_client.post(
        "/api/portability/export",
        json={"password": "wrong", "passphrase": PASSPHRASE},
    )
    await admin_client.post(
        "/api/portability/export",
        json={"password": admin_password, "passphrase": PASSPHRASE},
    )

    actions = (
        await db_session.execute(
            select(AuditLog.action).where(AuditLog.action.like("portability.%"))
        )
    ).scalars().all()
    assert "portability.export_denied" in actions, "a failed re-auth was not audited"
    assert "portability.export" in actions, "a successful export was not audited"


@pytest.mark.asyncio
async def test_the_audit_detail_carries_no_secret(
    admin_client: AsyncClient, admin_password: str, db_session: AsyncSession
) -> None:
    """Data-minimised (AC-SEC03.B3): what happened and how big, never what is in it."""
    await admin_client.post(
        "/api/portability/export",
        json={"password": admin_password, "passphrase": PASSPHRASE},
    )
    # The element type is stated: under SQLAlchemy 2.1's stubs a JSON column's .scalars() is
    # Sequence[Never] (BACKLOG-0255), which would accept any use unchecked.
    rows: Sequence[dict[str, Any] | None] = (
        await db_session.execute(
            select(AuditLog.detail).where(AuditLog.action == "portability.export")
        )
    ).scalars().all()
    assert rows, "the successful export was not audited at all"
    serialised = str(rows)
    assert PASSPHRASE not in serialised
    assert admin_password not in serialised


@pytest.mark.asyncio
async def test_the_endpoint_is_strictly_rate_limited(
    admin_client: AsyncClient, admin_password: str
) -> None:
    """AC-5. Three per five minutes, not the 120/min general ceiling — this route reads
    every media byte in the site per call and hands back its most valuable artifact."""
    codes = []
    for _ in range(export_limiter._max_requests + 1):  # budget is the assertion
        response = await admin_client.post(
            "/api/portability/export",
            json={"password": admin_password, "passphrase": PASSPHRASE},
        )
        codes.append(response.status_code)
    assert 429 in codes, f"the limiter never engaged: {codes}"


@pytest.mark.asyncio
async def test_export_filename_is_ascii_for_a_non_latin_title(
    admin_client: AsyncClient, admin_password: str, db_session: AsyncSession
) -> None:
    """Orly L-5 (fixed with BACKLOG-0265 S5): `'日'.isalnum()` is True, and Starlette cannot
    latin-1-encode it into Content-Disposition, so this title used to make the export a 500."""
    from models.site_settings import SiteSettings

    db_session.add(SiteSettings(id=1, site_title="日本茶 Café"))
    await db_session.commit()
    response = await admin_client.post(
        "/api/portability/export",
        json={"password": admin_password, "passphrase": PASSPHRASE},
    )
    assert response.status_code == 200, response.text
    assert 'filename="caf-export.tar.gz.tailor"' in response.headers["content-disposition"]
