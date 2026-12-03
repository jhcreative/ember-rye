"""EMAIL-F2f — encrypted-at-rest ESP credentials.

The point of this module is that a stored credential is inert without the environment, and that
a row cannot be moved. Those are the two things worth asserting; everything else is plumbing.
"""

from __future__ import annotations

import json

import pytest
from sqlalchemy import select

from modules.email.backend import credentials, keystore, mirror, router
from modules.email.backend.kit import KitProvider
from modules.email.backend.models import EmailCredential, EmailMirrorJob


def _session_factory_for(session):
    """A factory yielding the TEST session, so a background helper that opens its own session
    (as production requires) can be driven against the in-memory engine."""
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def _factory():
        yield session

    return _factory

_TENANT = "default"
_KEY = "sk-a-real-looking-provider-key-0001"


# ── the crypto contract ───────────────────────────────────────────────────────


def test_seal_roundtrips_under_the_same_row_identity() -> None:
    nonce, ct = keystore.seal(_KEY, tenant_id=_TENANT, provider="kit", slot="primary")
    assert (
        keystore.unseal(nonce, ct, tenant_id=_TENANT, provider="kit", slot="primary") == _KEY
    )


def test_the_ciphertext_is_not_the_key_and_the_nonce_never_repeats() -> None:
    """A fresh 96-bit nonce per seal. GCM loses confidentiality catastrophically on nonce reuse
    under one key, so this is not a style preference — sealing the same secret twice must give
    two different nonces and two different ciphertexts."""
    n1, c1 = keystore.seal(_KEY, tenant_id=_TENANT, provider="kit", slot="primary")
    n2, c2 = keystore.seal(_KEY, tenant_id=_TENANT, provider="kit", slot="primary")
    assert n1 != n2 and c1 != c2
    assert _KEY.encode() not in c1 and _KEY.encode() not in c2


@pytest.mark.parametrize(
    ("tenant", "provider", "slot"),
    [
        ("other-tenant", "kit", "primary"),
        (_TENANT, "mailchimp", "primary"),
        (_TENANT, "kit", "secondary"),
    ],
)
def test_a_ciphertext_cannot_be_moved_to_another_row(tenant, provider, slot) -> None:
    """THE control the AAD exists for. Someone with database WRITE access could otherwise copy
    one row's ciphertext into another provider's row and silently redirect a tenant's subscribers
    to a list they control — WITHOUT ever learning the key. Binding (tenant, provider, slot) into
    the authenticated data makes a moved ciphertext simply fail to decrypt."""
    nonce, ct = keystore.seal(_KEY, tenant_id=_TENANT, provider="kit", slot="primary")
    with pytest.raises(keystore.CredentialUnsealable):
        keystore.unseal(nonce, ct, tenant_id=tenant, provider=provider, slot=slot)


def test_a_tampered_ciphertext_is_refused_not_decrypted() -> None:
    """AEAD, not raw encryption: a flipped bit fails the tag rather than yielding attacker-chosen
    plaintext."""
    nonce, ct = keystore.seal(_KEY, tenant_id=_TENANT, provider="kit", slot="primary")
    tampered = bytes([ct[0] ^ 0x01]) + ct[1:]
    with pytest.raises(keystore.CredentialUnsealable):
        keystore.unseal(nonce, tampered, tenant_id=_TENANT, provider="kit", slot="primary")


def test_the_unseal_error_quotes_neither_the_key_nor_the_row() -> None:
    """The message reaches a log. It must carry only our own words."""
    nonce, ct = keystore.seal(_KEY, tenant_id=_TENANT, provider="kit", slot="primary")
    with pytest.raises(keystore.CredentialUnsealable) as caught:
        keystore.unseal(nonce, ct, tenant_id=_TENANT, provider="mailchimp", slot="primary")
    message = str(caught.value)
    assert _KEY not in message and ct.hex() not in message


def test_the_fingerprint_is_not_the_key_and_distinguishes_two() -> None:
    """It is shown in the editor as `key_id`, so it must be useless to an attacker and still
    useful to an operator telling two keys apart across a rotation."""
    fp = keystore.fingerprint(_KEY)
    assert _KEY not in fp and len(fp) == 12
    assert fp != keystore.fingerprint(_KEY + "x")
    assert fp == keystore.fingerprint(_KEY)  # stable


def test_the_key_encryption_key_is_domain_separated() -> None:
    """The F1 `client_hint` lesson: never key with raw JWT_SECRET. A different label must yield
    an independent key, so this subsystem's key can never coincide with another's."""
    ours = credentials.derive_subkey(b"email-credential-encryption-v1")
    assert ours != credentials.derive_subkey(b"some-other-subsystem-v1")
    assert len(ours) == 32


def test_an_empty_secret_is_refused() -> None:
    with pytest.raises(ValueError):
        keystore.seal("", tenant_id=_TENANT, provider="kit", slot="primary")


# ── the stored layer + precedence ─────────────────────────────────────────────


async def test_store_load_and_clear(db_session) -> None:
    fp = await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary", secret=_KEY
    )
    await db_session.commit()
    assert fp == keystore.fingerprint(_KEY)
    assert await keystore.load_keys(db_session, tenant_id=_TENANT, provider="kit") == [_KEY]

    assert await keystore.clear_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary"
    )
    await db_session.commit()
    assert await keystore.load_keys(db_session, tenant_id=_TENANT, provider="kit") == []


async def test_slots_load_primary_first_for_rotation(db_session) -> None:
    """Two-key overlap (AC-5) behaves identically whether the keys came from the environment or
    the editor — same order, same meaning, so a rotation is the same operation either way."""
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="secondary", secret="sk-new-key"
    )
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary", secret="sk-old-key"
    )
    await db_session.commit()
    assert await keystore.load_keys(db_session, tenant_id=_TENANT, provider="kit") == [
        "sk-old-key",
        "sk-new-key",
    ]


async def test_an_undecryptable_row_reads_as_absent_not_as_an_error(db_session) -> None:
    """A rotated JWT_SECRET invalidates every stored credential. The honest consequence is "this
    site has no key" — which the editor already knows how to show — not a 500 on every signup."""
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary", secret=_KEY
    )
    await db_session.commit()
    row = (
        await db_session.execute(select(EmailCredential))
    ).scalar_one()
    row.ciphertext = bytes([row.ciphertext[0] ^ 0xFF]) + row.ciphertext[1:]
    await db_session.commit()

    assert await keystore.load_keys(db_session, tenant_id=_TENANT, provider="kit") == []


async def test_the_database_is_the_only_store(db_session) -> None:
    """One store, one answer (John, 2026-07-31). A key reaches an adapter ONLY by being loaded
    from the database and published through the resolution seam — there is no environment path
    left to shadow it, and nothing to reconcile between two sources."""
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary", secret="sk-from-the-editor"
    )
    await db_session.commit()
    stored = await keystore.load_all(db_session, tenant_id=_TENANT, providers=["kit"])
    with credentials.resolved(stored):
        assert credentials.active_keys("kit") == ["sk-from-the-editor"]
        assert credentials.configured("kit") is True


async def test_outside_a_resolution_there_is_no_key_at_all(db_session) -> None:
    """UNSET IS THE SAFE DEFAULT. Code that reaches an adapter without going through the
    registry finds nothing and fails closed — it cannot quietly pick a key up from somewhere
    else, because there is nowhere else."""
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary", secret=_KEY
    )
    await db_session.commit()

    assert credentials.configured("kit") is False
    with pytest.raises(credentials.EmailCredsNotConfigured):
        credentials.active_keys("kit")


async def test_a_stored_key_makes_the_surface_report_connected(
    editor_client, db_session
) -> None:
    """The bug the live run caught: the key stored and verified fine, and `/config` still said
    "not connected" because the projection only ever consulted the environment. The config
    surface and the mirror path must answer from the SAME precedence rule, or the editor shows
    one thing while signups do another."""
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary", secret=_KEY
    )
    await db_session.commit()

    async with editor_client as ed:
        await ed.put("/api/modules/email/config", json={"provider": "kit"})
        body = (await ed.get("/api/modules/email/config")).json()
        assert body["configured"] is True
        assert body["key_id"] == keystore.fingerprint(_KEY)
        assert _KEY not in (await ed.get("/api/modules/email/providers")).text


async def test_the_surface_names_which_slot_each_key_is_in(editor_client, db_session) -> None:
    """Orly F-3/F-4. Mid-rotation an operator is comparing fingerprints to decide whether
    promotion worked, so a single collapsed `key_id` that silently belongs to whichever slot
    happened to exist is misleading exactly when it matters most."""
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="secondary", secret="sk-the-new-one"
    )
    await db_session.commit()

    async with editor_client as ed:
        await ed.put("/api/modules/email/config", json={"provider": "kit"})
        body = (await ed.get("/api/modules/email/config")).json()

    assert body["configured"] is True
    assert body["key_slots"] == [
        {
            "slot": "secondary",
            "fingerprint": keystore.fingerprint("sk-the-new-one"),
            "rotated_at": body["key_slots"][0]["rotated_at"],
        }
    ]
    assert "sk-the-new-one" not in json.dumps(body)


async def test_both_slots_are_live_at_once_so_a_rotation_is_not_a_gap(db_session) -> None:
    """The point of the two-slot model, now reachable from the editor: the new key goes into
    secondary while primary keeps working, and BOTH are tried until the operator promotes."""
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="primary", secret="sk-old"
    )
    await keystore.store_key(
        db_session, tenant_id=_TENANT, provider="kit", slot="secondary", secret="sk-new"
    )
    await db_session.commit()
    stored = await keystore.load_all(db_session, tenant_id=_TENANT, providers=["kit"])
    with credentials.resolved(stored):
        assert credentials.active_keys("kit") == ["sk-old", "sk-new"]


# ── credential absence is honest, and recoverable (re-review finding R-1) ──────


async def test_a_signup_with_no_credential_is_recorded_not_dropped(db_session) -> None:
    """The regression the env removal made reachable.

    Before this, a push with no credential raised past the audit write, the session rolled back,
    and the job sat `pending` with attempts=0, NO recorded error and no retry — identical on
    inspection to a job that had never been tried, while the visitor had been told "check your
    inbox". That is the silent loss the whole primitive exists to prevent."""
    res = await mirror.enqueue_mirror(
        db_session,
        mirror.ConsentInput(
            tenant_id=_TENANT,
            contact_ref="c@example.test",
            email="c@example.test",
            consent=True,
            consent_text="yes",
            consent_version="v1",
            provider="kit",
            list_ref="9741938",
            source_surface="signup-block",
        ),
    )
    await db_session.commit()
    job = await db_session.get(EmailMirrorJob, res.job_id)

    with credentials.resolved({}):  # no key for kit
        await mirror.process_job(db_session, KitProvider(), job)

    await db_session.refresh(job)
    assert job.last_result == "not_configured", "the failure must be recorded, not swallowed"
    assert job.state == "pending", "and the job must stay LIVE so a key can still rescue it"
    assert job.attempts == 0, "a configuration problem must not burn the retry budget"


async def test_installing_a_key_flushes_what_was_waiting(db_session, monkeypatch) -> None:
    """Installing a credential is the EVENT that re-drives the queue — no sweeper (ADR-0056 §4).
    Without it, every signup taken before the key arrived would sit live forever."""
    res = await mirror.enqueue_mirror(
        db_session,
        mirror.ConsentInput(
            tenant_id=_TENANT,
            contact_ref="d@example.test",
            email="d@example.test",
            consent=True,
            consent_text="yes",
            consent_version="v1",
            provider="kit",
            list_ref="9741938",
            source_surface="signup-block",
        ),
    )
    await db_session.commit()

    delivered: list = []

    async def _capture(job_id):
        delivered.append(job_id)

    monkeypatch.setattr(router, "async_session_factory", _session_factory_for(db_session))
    monkeypatch.setattr(router, "deliver_mirror_job", _capture)
    await router.flush_pending_for("kit")
    assert delivered == [res.job_id]
