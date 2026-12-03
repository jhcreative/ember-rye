"""The SANDBOX email list (John, 2026-12-01): explicit, local, and honest.

What it must never be: a default, a fallback when Kit is missing, or a silent 200. What it must
be: chosen only by a deploy that sets EMAIL_LIST_PROVIDER=sandbox, recorded on this site (the
mirror job row, marked "sandbox"), and free of any network call.
"""

from __future__ import annotations

import socket
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import core.config
from modules.email.backend import credentials, mirror, registry, specs
from modules.email.backend.models import EmailMirrorJob
from modules.email.backend.sandbox import SANDBOX_LIST, SANDBOX_REF

CONFIG = "/api/modules/email/config"


@pytest.fixture
def sandbox_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """This deploy sets EMAIL_LIST_PROVIDER=sandbox (read at call time, so a patch is enough)."""
    on = core.config.get_settings().model_copy(update={"EMAIL_LIST_PROVIDER": "sandbox"})
    monkeypatch.setattr(core.config, "get_settings", lambda: on)


@pytest.fixture
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """Any socket opened during the test fails it: the sandbox must call nothing."""

    def _refuse(*_a: object, **_k: object) -> None:
        raise AssertionError("the sandbox opened a network socket")

    monkeypatch.setattr(socket, "socket", _refuse)
    monkeypatch.setattr(socket, "create_connection", _refuse)


def test_off_unless_the_deploy_asks() -> None:
    """Never a default: without the setting the name is unknown and offered nowhere."""
    assert core.config.get_settings().EMAIL_LIST_PROVIDER == ""
    assert not specs.has_spec("sandbox")
    assert "sandbox" not in {s.name for s in specs.selectable_providers()}
    assert not credentials.configured("sandbox")


async def test_the_config_refuses_sandbox_when_the_deploy_has_not_enabled_it(
    editor_client,
) -> None:
    async with editor_client as ed:
        res = await ed.put(CONFIG, json={"provider": "sandbox", "default_list_ref": SANDBOX_LIST})
        assert res.status_code == 422
        assert (await ed.get(CONFIG)).json()["provider"] is None


async def test_enabled_it_is_selectable_with_no_credential(editor_client, sandbox_on) -> None:
    """Enabled, the site still chooses it explicitly; no key is needed, one list exists."""
    assert specs.has_spec("sandbox") and credentials.configured("sandbox")
    async with editor_client as ed:
        wrong = await ed.put(CONFIG, json={"provider": "sandbox", "default_list_ref": "9741938"})
        assert wrong.status_code == 422
        res = await ed.put(CONFIG, json={"provider": "sandbox", "default_list_ref": SANDBOX_LIST})
        assert res.status_code == 200, res.text
        stored = (await ed.get(CONFIG)).json()
        assert stored["provider"] == "sandbox" and stored["default_list_ref"] == SANDBOX_LIST


async def test_a_signup_is_recorded_here_and_nothing_goes_out(
    db_session: AsyncSession, sandbox_on, no_network
) -> None:
    email = f"u{uuid.uuid4().hex[:10]}@example.test"
    result = await mirror.enqueue_mirror(
        db_session,
        mirror.ConsentInput(
            tenant_id="default",
            contact_ref="contact-1",
            email=email,
            consent=True,
            consent_text="Yes, add me to the list.",
            consent_version="v1",
            provider="sandbox",
            list_ref=SANDBOX_LIST,
            source_surface="checkout",
            occurred_at=datetime(2026, 12, 1, tzinfo=UTC),
        ),
    )
    await db_session.commit()
    job = (
        await db_session.execute(select(EmailMirrorJob).where(EmailMirrorJob.id == result.job_id))
    ).scalar_one()
    done = await registry.run_job(db_session, job)
    # Recorded on this site, by the same row a real ESP's handoff writes, and labelled.
    assert done.provider == "sandbox" and done.list_ref == SANDBOX_LIST
    assert done.state == "sent", done.state
    assert done.last_result == "accepted" and done.provider_ref == SANDBOX_REF


async def test_a_sandbox_job_fails_honestly_once_the_deploy_turns_it_off(
    db_session: AsyncSession,
) -> None:
    """A job left from a sandbox deploy does not 'succeed' on one that no longer enables it."""
    job = EmailMirrorJob(
        consent_id=uuid.uuid4(),
        tenant_id="default",
        provider="sandbox",
        list_ref=SANDBOX_LIST,
        normalized_email="x@example.test",
        idempotency_key=uuid.uuid4().hex,
        max_attempts=3,
    )
    with pytest.raises(registry.UnknownProvider):
        await registry.run_job(db_session, job)


async def test_a_sandbox_signup_consents_to_and_reports_what_happens(
    editor_client, anon_client, db_session: AsyncSession, sandbox_on, no_network
) -> None:
    """BACKLOG-0548: on a sandbox list nothing goes to a provider and no email is sent, so the
    consent recorded is not "share my email with our provider" and the reply is not "check your
    inbox". Both say what the sandbox does; a real list keeps its own words (test_email_spine)."""
    from modules.email.backend.models import EmailConsent
    from modules.email.backend.router import (
        SANDBOX_CONSENT_TEXT,
        SANDBOX_CONSENT_VERSION,
        SANDBOX_SIGNUP_MESSAGE,
    )

    async with editor_client as ed:
        res = await ed.put(CONFIG, json={"provider": "sandbox", "default_list_ref": SANDBOX_LIST})
        assert res.status_code == 200, res.text
    email = f"u{uuid.uuid4().hex[:10]}@example.test"
    async with anon_client as anon:
        res = await anon.post("/api/modules/email/signup", json={"email": email})
    assert res.status_code == 202, res.text
    assert res.json()["message"] == SANDBOX_SIGNUP_MESSAGE
    assert "inbox" not in res.json()["message"] and "no email is sent" in res.json()["message"]
    consent = (
        await db_session.execute(select(EmailConsent).where(EmailConsent.email == email.lower()))
    ).scalar_one()
    assert consent.consent_text == SANDBOX_CONSENT_TEXT
    assert consent.consent_version == SANDBOX_CONSENT_VERSION == "signup-sandbox-v2"
    assert "provider" not in consent.consent_text
    # BACKLOG-0576 #4: the words say how long the address is kept.
    assert "deleted when the demo resets" in consent.consent_text
