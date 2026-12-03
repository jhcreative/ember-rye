"""EMAIL-00 F2a — the spine proof (ADR-0056). Vendored-instance context.

The test-double `RecordingProvider` drives the seam end to end with NO external call: it
proves the `EmailProvider` interface (AC-1), the contacts→mirror trigger + consent gate
(AC-2/AC-4), the bounded-retry/dead-letter state machine + per-attempt audit (AC-3), the
pending handoff (AC-6), failure honesty (AC-7), and the per-tenant creds custody +
domain-separated key derivation (AC-5).
"""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import AuditLog
from modules.email.backend import credentials, keystore, mirror, registry, router
from modules.email.backend.models import EmailConsent, EmailMirrorJob
from modules.email.backend.provider import (
    ProviderRefusedError,
    ProviderTransientError,
    SubscribeResult,
)
from modules.email.backend.testdouble import RecordingProvider

_TENANT = "tenant-A"


def _uniq_email() -> str:
    """A unique address per call. The Postgres truth-pass runs the whole suite against ONE
    persistent DB (unlike SQLite's fresh per-test in-memory engine), so a shared default
    email would cross-contaminate: one test's live hold would dedupe another's enqueue.
    Unique-per-test emails keep every test's data disjoint on both paths (ecom's
    unique-slug-per-test discipline)."""
    return f"u{uuid.uuid4().hex[:10]}@example.test"


def _consent_input(**over) -> mirror.ConsentInput:
    base = dict(
        tenant_id=_TENANT,
        contact_ref="contact-1",
        email=_uniq_email(),
        consent=True,
        consent_text="Yes, share my email with our newsletter provider to send me updates.",
        consent_version="v1",
        provider="noop",
        list_ref="  Newsletter  ",
        source_surface="newsletter-block",
        occurred_at=datetime(2026, 7, 24, tzinfo=UTC),
    )
    base.update(over)
    return mirror.ConsentInput(**base)


async def _count(session: AsyncSession, model, normalized_email: str) -> int:
    """Scoped row count — never a global count(all), which a persistent Postgres would
    contaminate with other tests' rows."""
    rows = await session.execute(
        select(model).where(model.normalized_email == normalized_email)
    )
    return len(rows.all())


async def _actions_for(session: AsyncSession, target_id) -> list[str]:
    rows = await session.execute(
        select(AuditLog.action).where(AuditLog.target_id == str(target_id))
    )
    return [r[0] for r in rows]


# ── enqueue: consent gate + trigger (AC-2/AC-4) ────────────────────────────────


async def test_enqueue_writes_consent_then_job(db_session) -> None:
    email = f"Norm{uuid.uuid4().hex[:8]}@Example.TEST"  # mixed case, unique
    res = await mirror.enqueue_mirror(db_session, _consent_input(email=email))
    await db_session.commit()

    consent = await db_session.get(EmailConsent, res.consent_id)
    job = await db_session.get(EmailMirrorJob, res.job_id)
    assert consent is not None and consent.consent is True
    assert consent.normalized_email == email.lower()         # normalized at the seam
    assert consent.list_ref == "newsletter"                  # trimmed + lowered
    assert job is not None and job.state == "pending"
    assert job.consent_id == consent.id                      # the DB consent invariant link
    assert job.pending_handoff is True                       # AC-6 structural
    assert job.max_attempts == mirror.MIRROR_MAX_ATTEMPTS
    assert job.idempotency_key and job.idempotency_key != email.lower()  # hashed
    assert res.deduped is False


async def test_no_consent_no_mirror(db_session) -> None:
    """AC-4 — enqueue refuses without consent=true; nothing is written."""
    email = _uniq_email()
    with pytest.raises(mirror.ConsentRequired):
        await mirror.enqueue_mirror(db_session, _consent_input(email=email, consent=False))
    await db_session.rollback()
    assert await _count(db_session, EmailConsent, email.lower()) == 0
    assert await _count(db_session, EmailMirrorJob, email.lower()) == 0


def _is_postgres(session: AsyncSession) -> bool:
    return getattr(getattr(session.bind, "dialect", None), "name", "") == "postgresql"


async def test_concurrent_enqueue_degrades_to_dedupe_not_error(
    db_session, _session_factory
) -> None:
    """AC-3 / the TOCTOU fix — two truly concurrent identical signups must NOT both insert
    (no double-mirror) AND must NOT raise (the uncaught IntegrityError would roll back the
    caller's contacts write, losing the contact). Exactly one inserts, one dedupes, one
    consent row, one job — and NEITHER coroutine raises. Requires the partial-unique index,
    which is migration-only (absent under SQLite create_all), so SKIP off Postgres — runs
    in the instance truth-pass (TAILOR_TEST_DATABASE_URL), same split as ecom's."""
    if not _is_postgres(db_session):
        pytest.skip("concurrent-enqueue proof requires the Postgres partial-unique index")

    email = f"Race{uuid.uuid4().hex[:8]}@Example.test"
    norm = email.lower()
    ci = _consent_input(email=email, list_ref="news")

    async def signup() -> str:
        async with _session_factory() as s:  # a distinct session = a distinct txn
            res = await mirror.enqueue_mirror(s, ci)
            await s.commit()  # the consumer (contacts) commit
            return "deduped" if res.deduped else "inserted"

    results = await asyncio.gather(signup(), signup())
    assert sorted(results) == ["deduped", "inserted"]  # one winner, no error, no double

    assert await _count(db_session, EmailMirrorJob, norm) == 1  # no double-mirror
    assert await _count(db_session, EmailConsent, norm) == 1    # no orphaned consent row


async def test_enqueue_is_idempotent_while_live(db_session) -> None:
    """AC-3 — a second intent for the same (tenant, list_ref, email) dedupes to the live
    job; no second consent row, no second job."""
    email = f"Dup{uuid.uuid4().hex[:8]}@example.test"
    norm = email.lower()
    r1 = await mirror.enqueue_mirror(db_session, _consent_input(email=email))
    await db_session.commit()
    # the upper-cased address normalizes to the same value
    r2 = await mirror.enqueue_mirror(db_session, _consent_input(email=email.upper()))
    await db_session.commit()
    assert r2.deduped is True and r2.job_id == r1.job_id
    assert await _count(db_session, EmailMirrorJob, norm) == 1
    assert await _count(db_session, EmailConsent, norm) == 1


# ── the processor: state machine + audit + honesty (AC-3/AC-7) ─────────────────


async def _enqueue_and_load(db_session, **over) -> EmailMirrorJob:
    res = await mirror.enqueue_mirror(db_session, _consent_input(**over))
    await db_session.commit()
    return await db_session.get(EmailMirrorJob, res.job_id)


async def test_accepted_marks_sent_pending_and_hands_off_once(db_session) -> None:
    job = await _enqueue_and_load(db_session)
    provider = RecordingProvider()  # default: accepted
    await mirror.process_job(db_session, provider, job)

    await db_session.refresh(job)
    assert job.state == "sent"                 # "sent" == handed off PENDING, not "subscribed"
    assert job.provider_ref and job.provider_ref.startswith("noop-")
    assert job.last_result == "accepted"
    assert len(provider.calls) == 1            # AC-6 — handed off exactly once
    assert provider.calls[0].email == job.normalized_email
    actions = await _actions_for(db_session, job.id)
    assert "email.mirror.enqueued" in actions
    assert "email.mirror.attempt" in actions
    assert "email.mirror.sent" in actions


async def test_rejected_is_permanent_failure(db_session) -> None:
    job = await _enqueue_and_load(db_session)
    provider = RecordingProvider(script=[SubscribeResult(outcome="rejected", detail="bad-list")])
    await mirror.process_job(db_session, provider, job)
    await db_session.refresh(job)
    assert job.state == "failed" and job.attempts == 1
    assert "email.mirror.failed" in await _actions_for(db_session, job.id)


async def test_deferred_then_accepted(db_session) -> None:
    job = await _enqueue_and_load(db_session)
    provider = RecordingProvider(
        script=[SubscribeResult(outcome="deferred"), SubscribeResult(outcome="accepted")]
    )
    await mirror.process_job(db_session, provider, job)
    await db_session.refresh(job)
    assert job.state == "retrying" and job.next_attempt_at is not None

    await mirror.process_job(db_session, provider, job)
    await db_session.refresh(job)
    assert job.state == "sent" and job.attempts == 2


async def test_transient_failures_retry_then_dead_letter(db_session) -> None:
    """AC-3 — bounded retry, then dead-letter + audit; never infinite."""
    job = await _enqueue_and_load(db_session)
    provider = RecordingProvider(
        script=[ProviderTransientError("timeout")] * mirror.MIRROR_MAX_ATTEMPTS
    )
    for _ in range(mirror.MIRROR_MAX_ATTEMPTS):
        await mirror.process_job(db_session, provider, job)
        await db_session.refresh(job)

    assert job.state == "dead_letter"
    assert job.attempts == mirror.MIRROR_MAX_ATTEMPTS
    assert job.last_error == "ProviderTransientError"  # class name only, no raw body
    actions = await _actions_for(db_session, job.id)
    assert "email.mirror.dead_letter" in actions
    # An audit row per attempt (AC-3): one 'attempt' row for each of the N tries.
    assert actions.count("email.mirror.attempt") == mirror.MIRROR_MAX_ATTEMPTS


async def test_process_is_noop_once_terminal(db_session) -> None:
    job = await _enqueue_and_load(db_session)
    provider = RecordingProvider()
    await mirror.process_job(db_session, provider, job)
    await db_session.refresh(job)
    assert job.state == "sent"
    await mirror.process_job(db_session, provider, job)  # re-invoke
    assert len(provider.calls) == 1  # terminal → no second handoff


# ── credentials custody (AC-5) ─────────────────────────────────────────────────


async def test_configured_gate_and_two_key_overlap() -> None:
    assert credentials.configured("noop") is True            # test-double needs no secret
    assert credentials.configured("kit") is False            # nothing resolved → nothing usable
    # A secondary alone is enough to be configured — that is what makes a rotation a swap.
    with credentials.resolved({"kit": ["sk-secondary"]}):
        assert credentials.configured("kit") is True
    with credentials.resolved({"kit": ["sk-primary", "sk-secondary"]}):
        assert credentials.active_keys("kit") == ["sk-primary", "sk-secondary"]


async def test_no_credential_material_surfaces_in_errors() -> None:
    """The E7-style tripwire — a credential value must never ride an error string."""
    with pytest.raises(credentials.EmailCredsNotConfigured) as exc:
        credentials.active_keys("kit")
    assert "sk-" not in str(exc.value)  # no key material interpolated
    # and an unknown provider is refused with fixed prose, no env echoed
    with pytest.raises(credentials.EmailCredsNotConfigured):
        credentials.active_keys("sendgrid")


async def test_derived_key_is_domain_separated() -> None:
    """AC-5 / F1 lesson — distinct labels give independent keys; the raw JWT_SECRET is
    never used as the key material directly."""
    from core.config import get_settings

    a = credentials.derive_subkey(b"email-mirror-idempotency-v1")
    b = credentials.derive_subkey(b"some-other-purpose-v1")
    assert a != b
    assert a == credentials.derive_subkey(b"email-mirror-idempotency-v1")  # stable
    assert a != get_settings().JWT_SECRET.encode()  # not the raw secret
    with pytest.raises(ValueError):
        credentials.derive_subkey(b"")


async def test_idempotency_key_is_case_stable() -> None:
    """The digest is stable across email casing / list_ref whitespace, so dedupe holds."""
    from modules.email.backend.provider import normalize_list_ref

    k1 = mirror.compute_idempotency_key(_TENANT, normalize_list_ref(" News "), "a@b.test")
    k2 = mirror.compute_idempotency_key(_TENANT, normalize_list_ref("news"), "a@b.test")
    assert k1 == k2


# ── email02 / ECOM-FRESH-M1a2 — merge fields reach the provider ────────────────────────
# F2a accepted `ConsentInput.attrs` at the seam and dropped it (`process_job` passed {}).
# These pin the round-trip now that the job carries a column and Kit consumes it.


async def test_merge_fields_round_trip_from_consent_input_to_the_provider(db_session) -> None:
    """The whole point: what a consumer hands the seam is what the provider is asked to send."""
    email = _uniq_email()
    provider = RecordingProvider(default=SubscribeResult(outcome="accepted", provider_ref="p1"))
    res = await mirror.enqueue_mirror(
        db_session,
        _consent_input(email=email, attrs={"first_name": "Ada", "source": "checkout"}),
    )
    job = await db_session.get(EmailMirrorJob, res.job_id)
    assert job is not None
    await mirror.process_job(db_session, provider, job)

    assert provider.calls[0].attrs == {"first_name": "Ada", "source": "checkout"}


async def test_absent_merge_fields_are_an_empty_map_never_none(db_session) -> None:
    """The push path must not branch on None — a consumer that sends no merge fields yields
    `{}`, which is also what every job written before email02 reads as."""
    res = await mirror.enqueue_mirror(db_session, _consent_input(email=_uniq_email()))
    job = await db_session.get(EmailMirrorJob, res.job_id)
    assert job is not None
    assert job.attrs == {}


async def test_a_caller_mutating_its_own_map_cannot_change_what_we_push(db_session) -> None:
    """`attrs=dict(...)` copies at enqueue. Without it, a consumer reusing one dict across
    signups could retroactively rewrite an already-queued job's payload."""
    attrs = {"first_name": "Ada"}
    res = await mirror.enqueue_mirror(db_session, _consent_input(email=_uniq_email(), attrs=attrs))
    attrs["first_name"] = "Mallory"
    job = await db_session.get(EmailMirrorJob, res.job_id)
    assert job is not None
    assert job.attrs == {"first_name": "Ada"}


# ── ECOM-FRESH-M1b — the site setting + the public signup route ─────────────────────────
# The signup route is the module's FIRST unauthenticated surface, so these assert the ADR-0056 §8
# controls actually hold rather than being documented.


async def _install_kit_key(db_session, secret: str = "sk-configured") -> None:  # noqa: S107 — a fake key for the test database
    """Give the site a Kit credential the only way there is one: stored in the database
    (2026-07-31). Every config-route test needs this first, because activating a provider with
    no key is a 409."""
    await keystore.store_key(
        db_session, tenant_id="default", provider="kit", slot="primary", secret=secret
    )
    await db_session.commit()


async def _configure_kit(editor_client, db_session, list_ref: str = "9741938") -> None:
    """Put the site in the fully-configured state the signup route requires.

    Since EMAIL-F2d a destination is the PAIR (provider + list): a list alone is refused, because
    an id with no provider to resolve it against cannot route a signup anywhere. The credential
    has to exist first too — activating an ESP with no key is a 409 — and since 2026-07-31 the
    only place a key can come from is the database. Consumes the `editor_client` context, so a
    test needing more editor calls opens its own.
    """
    await keystore.store_key(
        db_session, tenant_id="default", provider="kit", slot="primary", secret="sk-configured"
    )
    await db_session.commit()
    async with editor_client as ed:
        res = await ed.put(
            "/api/modules/email/config",
            json={"provider": "kit", "default_list_ref": list_ref},
        )
    assert res.status_code == 200, res.text


async def test_config_round_trips_the_provider_and_its_list(editor_client, db_session) -> None:
    await _install_kit_key(db_session)
    async with editor_client as ed:
        empty = (await ed.get("/api/modules/email/config")).json()
        assert empty["provider"] is None and empty["default_list_ref"] is None

        body = (
            await ed.put(
                "/api/modules/email/config",
                json={"provider": "kit", "default_list_ref": "9741938"},
            )
        ).json()
        assert body["provider"] == "kit" and body["default_list_ref"] == "9741938"

        stored = (await ed.get("/api/modules/email/config")).json()
        assert stored["provider"] == "kit" and stored["default_list_ref"] == "9741938"


async def test_config_refuses_half_a_destination(editor_client) -> None:
    """EMAIL-F2d / PQ-21 — an incomplete pairing never persists.

    A list with no provider is an id with nothing to resolve it against, and a provider this
    deploy has no key for cannot be activated without breaking the site's signup form at the
    moment of saving. Both are refused at the edge rather than stored to fail later.
    """
    async with editor_client as ed:
        list_only = await ed.put(
            "/api/modules/email/config", json={"default_list_ref": "9741938"}
        )
        assert list_only.status_code == 422

        uncredentialed = await ed.put("/api/modules/email/config", json={"provider": "kit"})
        assert uncredentialed.status_code == 409

        unknown = await ed.put("/api/modules/email/config", json={"provider": "sendgrid"})
        assert unknown.status_code == 422

        # Nothing above was stored — a refusal must not half-write.
        assert (await ed.get("/api/modules/email/config")).json()["provider"] is None


async def test_config_refuses_a_list_of_the_wrong_shape(editor_client, db_session) -> None:
    """A cross-provider paste is caught at the edge (EMAIL-F2d). Kit's ids are numeric, so a
    non-numeric one is refused while it is still a correctable mistake — not at the first real
    subscriber's signup, where it would surface as a permanent rejection of a consented
    address."""
    await _install_kit_key(db_session)
    async with editor_client as ed:
        res = await ed.put(
            "/api/modules/email/config",
            json={"provider": "kit", "default_list_ref": "a1b2c3d4e5"},
        )
        assert res.status_code == 422
        assert (await ed.get("/api/modules/email/config")).json()["default_list_ref"] is None


async def test_provider_and_list_can_be_set_in_one_write(editor_client, db_session) -> None:
    """Switching provider drops the STORED list, but never one supplied in the same request —
    that list was chosen FOR the new provider. Without this, "switch and pick" would be
    impossible in a single write and the UI would have to round-trip twice."""
    await _install_kit_key(db_session)
    async with editor_client as ed:
        await ed.put(
            "/api/modules/email/config",
            json={"provider": "kit", "default_list_ref": "9741938"},
        )
        # Clear the provider (which drops the stored list), then set both again at once.
        await ed.put("/api/modules/email/config", json={"provider": ""})
        body = (
            await ed.put(
                "/api/modules/email/config",
                json={"provider": "kit", "default_list_ref": "5550000"},
            )
        ).json()
        assert body["provider"] == "kit" and body["default_list_ref"] == "5550000"


async def test_switching_provider_clears_the_list(editor_client, db_session) -> None:
    """A Kit form id is not an address at Mailchimp — it is a DIFFERENT id that may well be
    valid there. So the list never survives a provider change; the owner re-picks."""
    await _install_kit_key(db_session)
    async with editor_client as ed:
        await ed.put(
            "/api/modules/email/config",
            json={"provider": "kit", "default_list_ref": "9741938"},
        )
        cleared = (await ed.put("/api/modules/email/config", json={"provider": ""})).json()
        assert cleared["provider"] is None
        assert cleared["default_list_ref"] is None


async def test_config_write_leaves_absent_fields_alone(editor_client, db_session) -> None:
    """ABSENT means "unchanged", empty string means "clear" (EMAIL-F2d).

    The distinction is data-loss prevention, not style: the M1b client PUTs only
    `default_list_ref`, so if absent collapsed to "clear" it would silently un-select the
    site's provider every time someone changed the list.
    """
    await _install_kit_key(db_session)
    async with editor_client as ed:
        await ed.put(
            "/api/modules/email/config",
            json={"provider": "kit", "default_list_ref": "9741938"},
        )
        body = (
            await ed.put("/api/modules/email/config", json={"default_list_ref": "5550000"})
        ).json()
        assert body["provider"] == "kit"  # not wiped by its own absence
        assert body["default_list_ref"] == "5550000"


async def test_checkout_list_round_trips_and_partial_writes_are_inert(
    editor_client, db_session
) -> None:
    """EMAIL-F3 AC-F3.3 — the second destination follows the same absent/empty rule as the
    first, IN BOTH DIRECTIONS. The Site tab PUTs one field at a time; a PUT of the signup list
    must never touch the checkout list and vice versa — one field over from the M1b bug."""
    await _install_kit_key(db_session)
    async with editor_client as ed:
        body = (
            await ed.put(
                "/api/modules/email/config",
                json={"provider": "kit", "default_list_ref": "9741938"},
            )
        ).json()
        assert body["checkout_list_ref"] is None  # unset until the owner sets it
        body = (
            await ed.put("/api/modules/email/config", json={"checkout_list_ref": " 5550000 "})
        ).json()
        assert body["default_list_ref"] == "9741938"  # untouched by a checkout-only write
        assert body["checkout_list_ref"] == "5550000"  # normalized
        body = (
            await ed.put("/api/modules/email/config", json={"default_list_ref": "1112223"})
        ).json()
        assert body["checkout_list_ref"] == "5550000"  # untouched by a signup-only write
        assert body["default_list_ref"] == "1112223"
        stored = (await ed.get("/api/modules/email/config")).json()
        assert stored["checkout_list_ref"] == "5550000"
        body = (await ed.put("/api/modules/email/config", json={"checkout_list_ref": ""})).json()
        assert body["checkout_list_ref"] is None  # empty clears
        assert body["default_list_ref"] == "1112223"


async def test_checkout_list_is_provider_relative(editor_client, db_session) -> None:
    """EMAIL-F3 AC-F3.4 + R3 — the checkout ref is cleared by a provider change exactly like the
    signup ref (a Kit form id is not a Mailchimp audience), and it is shape-checked against the
    chosen provider at the edge, so a cross-provider paste is a 422 now rather than a permanent
    rejection of a buyer's consented address at mirror time."""
    await _install_kit_key(db_session)
    async with editor_client as ed:
        await ed.put(
            "/api/modules/email/config",
            json={"provider": "kit", "default_list_ref": "9741938", "checkout_list_ref": "5550000"},
        )
        res = await ed.put("/api/modules/email/config", json={"checkout_list_ref": "not-a-kit-id"})
        assert res.status_code == 422
        assert (await ed.get("/api/modules/email/config")).json()["checkout_list_ref"] == "5550000"
        cleared = (await ed.put("/api/modules/email/config", json={"provider": ""})).json()
        assert cleared["provider"] is None
        assert cleared["default_list_ref"] is None
        assert cleared["checkout_list_ref"] is None
        # Half a destination, either half: a checkout ref with no provider is refused too.
        res = await ed.put("/api/modules/email/config", json={"checkout_list_ref": "5550000"})
        assert res.status_code == 422


async def test_providers_route_lists_selectable_esps_without_credentials(
    editor_client, db_session
) -> None:
    """The picker's source (EMAIL-F2d). Names, labels and booleans — never key material (§7),
    and never the `noop` test double, which has no spec and so cannot be offered as a choice."""
    await _install_kit_key(db_session, secret="kit_supersecret_value")
    async with editor_client as ed:
        body = (await ed.get("/api/modules/email/providers")).json()

    names = [p["name"] for p in body]
    assert "kit" in names and "noop" not in names
    kit = next(p for p in body if p["name"] == "kit")
    assert kit["display_name"] == "Kit" and kit["target_noun"] == "form"
    assert kit["configured"] is True
    assert kit["key_id"] == keystore.fingerprint("kit_supersecret_value")
    # Kit pins `state: inactive` on every create, so AC-6 holds structurally for it.
    assert kit["pins_pending_handoff"] is True
    assert "kit_supersecret_value" not in json.dumps(body)


async def test_config_never_returns_credential_material(
    editor_client, anon_client, db_session
) -> None:
    """ADR-0056 §7 — a boolean and a non-secret label, never the key."""
    await _install_kit_key(db_session, secret="kit_supersecret_value")
    async with editor_client as ed:
        # `configured` is about the ACTIVE provider, so the site must have one selected —
        # before that there is nothing for the flag to be true about.
        await ed.put("/api/modules/email/config", json={"provider": "kit"})
        body = (await ed.get("/api/modules/email/config")).json()
    assert body["configured"] is True
    assert body["key_id"] == keystore.fingerprint("kit_supersecret_value")
    assert "kit_supersecret_value" not in json.dumps(body)


async def test_config_routes_refuse_an_anonymous_caller(anon_client) -> None:
    async with anon_client as anon:
        assert (await anon.get("/api/modules/email/config")).status_code in (401, 403)
        assert (await anon.get("/api/modules/email/lists")).status_code in (401, 403)
        res = await anon.put("/api/modules/email/config", json={"default_list_ref": "1"})
        assert res.status_code in (401, 403)


async def test_signup_refuses_when_no_list_is_configured(anon_client) -> None:
    """A signup that silently goes nowhere is the dishonest failure this primitive exists to
    avoid — so an unconfigured site refuses instead of accepting the address."""
    async with anon_client as anon:
        res = await anon.post("/api/modules/email/signup", json={"email": "a@example.test"})
    assert res.status_code == 409


async def test_signup_records_consent_then_enqueues(
    editor_client, anon_client, db_session
) -> None:
    """The spine's invariant through the public route: consent row first, then the job."""
    await _configure_kit(editor_client, db_session)
    email = _uniq_email()
    async with anon_client as anon:
        res = await anon.post("/api/modules/email/signup", json={"email": email})
    assert res.status_code == 202
    # 202, not 201: consent is recorded but the subscriber is NOT subscribed until they confirm.
    assert "confirm" in res.json()["message"].lower()
    assert await _count(db_session, EmailConsent, email.lower()) == 1
    assert await _count(db_session, EmailMirrorJob, email.lower()) == 1


async def test_signup_response_is_enumeration_safe(editor_client, anon_client, db_session) -> None:
    """ADR-0056 §8: identical response whether or not we already knew the address, so the endpoint
    cannot be used to discover who is on the list."""
    await _configure_kit(editor_client, db_session)
    email = _uniq_email()
    async with anon_client as anon:
        first = await anon.post("/api/modules/email/signup", json={"email": email})
        second = await anon.post("/api/modules/email/signup", json={"email": email})
    assert first.status_code == second.status_code == 202
    assert first.json() == second.json()


async def test_signup_is_rate_limited(editor_client, anon_client, db_session) -> None:
    """An unauthenticated write that spends the tenant's OWN ESP quota must be clamped, or a flood
    is a quota-drain on the site owner's key."""
    await _configure_kit(editor_client, db_session)
    async with anon_client as anon:
        codes = [
            (
                await anon.post("/api/modules/email/signup", json={"email": _uniq_email()})
            ).status_code
            for _ in range(7)
        ]
    assert 429 in codes, f"expected the limiter to clamp; got {codes}"


async def test_signup_rejects_a_malformed_address_at_the_edge(
    editor_client, anon_client, db_session
) -> None:
    await _configure_kit(editor_client, db_session)
    async with anon_client as anon:
        res = await anon.post("/api/modules/email/signup", json={"email": "not-an-address"})
    assert res.status_code == 422


# ── the signup route actually DELIVERS (the shipped silent-loss bug) ───────────
#
# Every test above proved the route RECORDS a signup: the consent row lands, the job lands,
# the response is enumeration-safe. Not one of them asked whether the address ever reached
# the provider — and it did not. `registry.run_job` had zero callers, so a signup sat
# `pending` with `attempts = 0` forever while the visitor was told "check your inbox".
#
# The lesson is about the SHAPE of the coverage, not the count: the spine tests drove
# `process_job` directly, the adapter tests drove the adapter directly, and the route tests
# stopped at the database. Three green suites, and the seam between them was never crossed.
# These tests cross it.


async def test_signup_actually_pushes_to_the_provider(
    editor_client, anon_client, monkeypatch, db_session
) -> None:
    """The route must TRIGGER delivery, not merely record the intent (ADR-0056 §4)."""
    delivered: list[uuid.UUID] = []

    async def _capture(job_id):
        delivered.append(job_id)

    monkeypatch.setattr(router, "deliver_mirror_job", _capture)
    await _configure_kit(editor_client, db_session)

    email = _uniq_email()
    async with anon_client as anon:
        res = await anon.post("/api/modules/email/signup", json={"email": email})
    assert res.status_code == 202

    assert delivered, (
        "the signup was recorded but never scheduled for delivery — this is the shipped bug: "
        "a durable promise the ESP never hears about"
    )
    job = (
        await db_session.execute(
            select(EmailMirrorJob).where(EmailMirrorJob.normalized_email == email.lower())
        )
    ).scalar_one()
    assert delivered == [job.id]


async def test_a_deduped_signup_is_not_pushed_twice(
    editor_client, anon_client, monkeypatch, db_session
) -> None:
    """A second submission while one is still in flight dedupes to the SAME job, so it must not
    schedule a second outbound call — that would spend the tenant's quota twice for one
    subscriber (ADR-0056 §8)."""
    delivered: list[uuid.UUID] = []

    async def _capture(job_id):
        delivered.append(job_id)

    monkeypatch.setattr(router, "deliver_mirror_job", _capture)
    await _configure_kit(editor_client, db_session)

    email = _uniq_email()
    async with anon_client as anon:
        first = await anon.post("/api/modules/email/signup", json={"email": email})
        second = await anon.post("/api/modules/email/signup", json={"email": email})
    assert first.status_code == second.status_code == 202
    assert len(delivered) == 1, f"one subscriber, one push — got {len(delivered)}"


async def test_delivery_runs_the_job_through_the_seam(
    db_session, _session_factory, monkeypatch
) -> None:
    """`deliver_mirror_job` takes a job from `pending` to a terminal state through the registry.

    It opens its OWN session (Cesar's DOD-3 contract) — which is exactly why it takes an ID and
    not a job object, and why the test has to point the module's factory at the test engine
    rather than hand it a session. That indirection IS the contract under test."""
    monkeypatch.setattr(router, "async_session_factory", _session_factory)
    res = await mirror.enqueue_mirror(
        db_session, _consent_input(email=_uniq_email(), provider="noop")
    )
    await db_session.commit()

    await router.deliver_mirror_job(res.job_id)

    job = await db_session.get(EmailMirrorJob, res.job_id)
    await db_session.refresh(job)
    assert job.state == "sent", f"expected the job to be delivered, got {job.state!r}"
    assert job.attempts == 1


async def test_delivery_never_raises_into_the_request(monkeypatch) -> None:
    """The visitor has already been answered, so a delivery failure must be logged and dropped,
    never allowed to take down the worker or resurface as an error."""

    async def _boom(*a, **k):
        raise RuntimeError("provider exploded")

    monkeypatch.setattr(registry, "run_job", _boom)
    await router.deliver_mirror_job(uuid.uuid4())  # must not raise


# ── the credential route: write-only, verified, audited (EMAIL-F2f) ────────────


async def test_credential_route_is_write_only(editor_client, monkeypatch) -> None:
    """A key goes IN and never comes OUT. There is no GET, and the write's own response is the
    ordinary config projection — a boolean and a non-secret fingerprint (ADR-0056 §7)."""
    monkeypatch.setenv("EMAIL_KIT_API_KEY", "sk-env")
    secret = "sk-entered-in-the-editor-9f2c"

    async def _accept(provider, **kw):
        return []

    monkeypatch.setattr(registry, "fetch_list_targets", _accept)
    async with editor_client as ed:
        res = await ed.put(
            "/api/modules/email/credential", json={"provider": "kit", "key": secret}
        )
        assert res.status_code == 200
        assert secret not in json.dumps(res.json())
        # And nothing else hands it back either.
        for path in ("/config", "/providers"):
            assert secret not in (await ed.get(f"/api/modules/email{path}")).text


async def test_a_key_the_provider_rejects_is_not_stored(
    editor_client, db_session, monkeypatch
) -> None:
    """VERIFY BEFORE IT STANDS. A typo'd key stored happily would surface only as a permanent
    rejection of a real subscriber's consented address at the next signup — the same class of
    silent failure that made signups vanish before the delivery fix."""

    async def _refuse(provider, **kw):
        raise ProviderRefusedError("nope")

    monkeypatch.setattr(registry, "fetch_list_targets", _refuse)
    async with editor_client as ed:
        res = await ed.put(
            "/api/modules/email/credential", json={"provider": "kit", "key": "sk-typo"}
        )
        assert res.status_code == 422
    # Rolled back — the refused key must not be sitting in the table.
    assert await keystore.load_keys(db_session, tenant_id="default", provider="kit") == []


async def test_credential_routes_refuse_an_anonymous_caller(anon_client) -> None:
    async with anon_client as anon:
        res = await anon.put(
            "/api/modules/email/credential", json={"provider": "kit", "key": "sk-x"}
        )
        assert res.status_code in (401, 403)


async def test_clearing_a_credential_leaves_the_provider_unconfigured(
    editor_client, db_session
) -> None:
    """Clearing is an explicit un-set, and since the database is the ONLY store (2026-07-31)
    there is nothing behind it: the provider becomes unconfigured and signups refuse honestly.
    That is the whole point of one store — no hidden second value to fall back onto."""
    await keystore.store_key(
        db_session, tenant_id="default", provider="kit", slot="primary", secret="sk-editor"
    )
    await db_session.commit()

    async with editor_client as ed:
        res = await ed.put(
            "/api/modules/email/credential", json={"provider": "kit", "key": ""}
        )
        assert res.status_code == 200
    assert await keystore.load_keys(db_session, tenant_id="default", provider="kit") == []
    with credentials.resolved({}):
        assert credentials.configured("kit") is False


def test_merge_fields_are_bounded_at_the_seam() -> None:
    """BACKLOG-0130 — `attrs` is outbound payload to a third party, so the seam bounds it.

    Truncate and drop rather than refuse: a consented signup must never be lost over a merge
    field, which is the same posture the Kit adapter takes toward unknown keys.
    """
    from modules.email.backend.mirror import (
        MAX_ATTR_KEYS,
        MAX_ATTR_VALUE_LEN,
        sanitize_attrs,
    )

    assert sanitize_attrs({"name": "  Heather  "}) == {"name": "Heather"}
    assert sanitize_attrs({"name": "x" * 5000})["name"] == "x" * MAX_ATTR_VALUE_LEN
    assert len(sanitize_attrs({f"k{i}": "v" for i in range(100)})) == MAX_ATTR_KEYS
    assert sanitize_attrs({"blank": "   ", "": "v"}) == {}
    assert sanitize_attrs({}) == {}

    source = {"name": "Heather"}
    copied = sanitize_attrs(source)
    source["name"] = "changed"
    assert copied == {"name": "Heather"}  # a caller mutating its map cannot change the push
