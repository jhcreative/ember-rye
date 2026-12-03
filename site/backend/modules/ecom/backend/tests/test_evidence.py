"""Payment-script evidence — the record (ECOM-FRESH-M6a, PCI DSS v4 6.4.3 / 11.6.1).

Vendored-instance context, same as the rest of this package.

WHAT THIS FILE IS DEFENDING. AC-M5.07 built the detection and recorded nothing, so asked for
a year of monitoring evidence we could produce log lines that exist only when something went
wrong and only until rotation. The tests that matter most here are the ones nobody would
write from the happy path:

  `test_an_authorised_origin_is_recorded_too` — the change that makes silence mean something.
  `test_the_distinct_origin_cap_holds_and_the_overflow_is_visible` — Orly's D5, an anonymous
      endpoint that now inserts.
  `test_the_export_claims_no_compliance_and_states_its_gaps` — the difference between evidence
      and an attestation, which is the difference between helping a client and misleading one.

The card-payment tests live in `test_payment.py`; the audit-trail tests in `test_audit.py`.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend import evidence
from modules.ecom.backend.models_evidence import (
    EcomScriptException,
    EcomScriptExceptionNote,
    EcomScriptObservation,
)

REPORT = "/api/modules/ecom/payments/script-report"
SUMMARY = "/api/modules/ecom/payments/evidence/summary"
INVENTORY = "/api/modules/ecom/payments/evidence/inventory"
OBSERVATIONS = "/api/modules/ecom/payments/evidence/observations"
EXCEPTIONS = "/api/modules/ecom/payments/evidence/exceptions"
EXPORT = "/api/modules/ecom/payments/evidence/export"

# What the sandbox adapter actually declares as its script-src origin.
DECLARED = "https://jstest.authorize.net"
ROGUE = "https://evil.example.com"


@pytest.fixture
def inline_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """A complete in-page credential set. Fake values — never a real key in a repo."""
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "authnet")
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "test-login")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "test-transaction-key")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", "0123456789ABCDEF")
    monkeypatch.setenv("AUTHNET_PUBLIC_CLIENT_KEY", "public-client-key")


async def _report(client: AsyncClient, *origins: str) -> None:
    res = await client.post(REPORT, json={"origins": list(origins)})
    assert res.status_code == 204, res.text


async def _observations(db_session: AsyncSession) -> list[EcomScriptObservation]:
    return list((await db_session.execute(select(EcomScriptObservation))).scalars().all())


async def _exceptions(db_session: AsyncSession) -> list[EcomScriptException]:
    return list((await db_session.execute(select(EcomScriptException))).scalars().all())


# --- recording ----------------------------------------------------------------


async def test_an_authorised_origin_is_recorded_too(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """AC-M6a.01 — the whole reason this story exists.

    Recording only the exceptions leaves an empty result ambiguous between "nothing changed",
    "no traffic" and "someone suppressed the reporter". An assessor finds that faster than
    anything else. A recorded authorised observation is what makes silence mean something.
    """
    await _report(anon_client, DECLARED)

    rows = await _observations(db_session)
    assert len(rows) == 1
    assert rows[0].origin == DECLARED
    assert rows[0].authorized is True
    # No exception: it was authorised.
    assert await _exceptions(db_session) == []


async def test_a_repeat_sighting_counts_and_does_not_insert(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """AC-M6a.02 — a busy shop must not fill its disk proving nothing changed.

    This endpoint is on the buy flow. A row per payment step would be a self-inflicted load
    problem on exactly the page that must not get slower.
    """
    for _ in range(5):
        await _report(anon_client, DECLARED)

    rows = await _observations(db_session)
    assert len(rows) == 1, "five page views, one row"
    assert rows[0].observations == 5


async def test_one_report_of_a_repeated_origin_counts_once(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """A page loading four scripts from one CDN is ONE observation of that origin.

    Counting them separately would inflate the evidence with a number describing our page's
    structure rather than anything an assessor asked about.
    """
    await _report(anon_client, DECLARED, DECLARED, DECLARED)

    rows = await _observations(db_session)
    assert len(rows) == 1
    assert rows[0].observations == 1


async def test_the_grain_is_one_row_per_origin_per_day(db_session: AsyncSession) -> None:
    """Orly's D1 — a single last-seen row cannot answer "was the check running in March?".

    A busy May would overwrite a silent March, and that is the question being asked.
    """
    day_one = datetime(2026, 3, 1, 12, 0, tzinfo=UTC)
    await evidence.record_report(
        db_session, tenant="default", authorised=[DECLARED], unauthorised=[], now=day_one
    )
    await evidence.record_report(
        db_session,
        tenant="default",
        authorised=[DECLARED],
        unauthorised=[],
        now=day_one + timedelta(days=1),
    )
    await db_session.commit()

    rows = await _observations(db_session)
    assert len({r.observed_on for r in rows}) == 2
    assert all(r.observations == 1 for r in rows)


async def test_the_server_grades_the_report_not_the_client(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """AC-M6a.03 — a page tampered with badly enough to lie about its own allowlist would
    otherwise be trusted to grade itself.

    The client sends only what it OBSERVED. There is no field in which it can assert that
    something is fine, and this proves the rogue origin is flagged even when it arrives
    alongside legitimate ones.
    """
    await _report(anon_client, DECLARED, ROGUE)

    rows = {r.origin: r for r in await _observations(db_session)}
    assert rows[DECLARED].authorized is True
    assert rows[ROGUE].authorized is False

    exceptions = await _exceptions(db_session)
    assert [e.origin for e in exceptions] == [ROGUE]
    assert exceptions[0].state == "open"


async def test_our_own_origin_is_matched_by_host_not_by_scheme(
    anon_client: AsyncClient, db_session: AsyncSession, inline_keys: None
) -> None:
    """Caddy terminates TLS, so the app sees http:// where the browser reports https://.

    Comparing full origins flagged the site's own scripts on EVERY legitimate checkout — a
    control that cries wolf every time teaches whoever reads it to stop looking. Found live
    2026-08-02, and this is the regression test that release never had.
    """
    # The test client's base_url is `http://test`, so the browser-equivalent report is the
    # https form of that same host — which is precisely the mismatch this guards.
    await _report(anon_client, "https://test")

    rows = await _observations(db_session)
    assert len(rows) == 1
    assert rows[0].authorized is True, "the site's own origin is not an exception"
    assert await _exceptions(db_session) == []


# --- Orly's D5: an anonymous endpoint that now writes -------------------------


async def test_the_distinct_origin_cap_holds_and_the_overflow_is_visible(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    editor_client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Orly's D5 — the decision the story did not have.

    This endpoint is anonymous and now inserts. Nothing bounds how many DISTINCT origins a
    caller invents, so 64 novel origins per request, repeated, is unbounded growth in a table
    on a 4 GB VPS reached from the public internet with no credential.

    AND THE CAP IS NOT SILENT (AC-M6a.10). A cap that quietly drops detail produces a report
    reading "we saw 3 problems" when the truth is "we stopped counting" — which is exactly the
    lie-by-omission the honest-systems rule forbids.
    """
    monkeypatch.setattr(evidence, "MAX_DISTINCT_EXCEPTIONS", 3)

    await _report(anon_client, *[f"https://rogue{i}.example.com" for i in range(10)])

    assert len(await _exceptions(db_session)) == 3, "the cap holds"

    res = await editor_client.get(SUMMARY)
    assert res.status_code == 200, res.text
    assert res.json()["overflow_count"] == 7, "and the seven we refused are counted, not lost"


async def test_an_origin_already_tracked_is_never_refused_by_the_cap(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The cap protects against NEW rows, and must not blind us to the ones we already have.

    Refusing to update a known exception once the cap is reached would stop its `last_seen_at`
    moving — so the one origin an operator is actively investigating would look like it had
    gone away.
    """
    monkeypatch.setattr(evidence, "MAX_DISTINCT_EXCEPTIONS", 1)
    await _report(anon_client, ROGUE)
    first = (await _exceptions(db_session))[0].last_seen_at

    await _report(anon_client, ROGUE, "https://another.example.com")
    await db_session.commit()

    rows = await _exceptions(db_session)
    assert len(rows) == 1
    assert rows[0].origin == ROGUE
    assert rows[0].last_seen_at >= first


# --- dispositions (Orly's D2) -------------------------------------------------


async def _one_exception(anon_client: AsyncClient, db_session: AsyncSession) -> EcomScriptException:
    await _report(anon_client, ROGUE)
    db_session.expire_all()
    return (await _exceptions(db_session))[0]


async def test_resolved_authorised_needs_the_origin_in_the_allowlist(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """Orly's D2 — otherwise the state becomes a way to wave an origin through.

    An operator marks it fine, the allowlist never learns about it, and the inventory printed
    for the assessor quietly stops describing the page. If it belongs, the fix is the
    allowlist; the disposition follows.
    """
    exc = await _one_exception(anon_client, db_session)

    res = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}",
        json={"state": "resolved_authorised", "note": "looks fine to me"},
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "ORIGIN_NOT_DECLARED"


async def test_a_disposition_always_needs_a_note(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """ "What did you do about this one?" is the question. A bare state change is not an answer."""
    exc = await _one_exception(anon_client, db_session)

    res = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}", json={"state": "investigating", "note": "   "}
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "NOTE_REQUIRED"


async def test_accepted_risk_needs_a_review_date(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """Orly's D2 — there is no permanent acceptance.

    An accepted risk with no review date is how a finding becomes invisible.
    """
    exc = await _one_exception(anon_client, db_session)

    refused = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}", json={"state": "accepted_risk", "note": "known tag"}
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "REVIEW_DATE_REQUIRED"

    ok = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}",
        json={
            "state": "accepted_risk",
            "note": "known marketing tag, owner notified",
            "review_date": "2026-11-01",
        },
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["review_date"] == "2026-11-01"


async def test_resolved_removed_reopens_when_the_origin_comes_back(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """Orly's D2 — a resolved exception that stays resolved while the script returns is worse
    than no state at all, because it reads as handled while the thing it described is live.

    The reopen is attributed to `system`, not to whoever last touched the row: putting words
    in an operator's mouth inside an evidence table is its own kind of dishonesty.
    """
    exc = await _one_exception(anon_client, db_session)
    resolved = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}",
        json={"state": "resolved_removed", "note": "tag removed from the template"},
    )
    assert resolved.status_code == 200, resolved.text

    await _report(anon_client, ROGUE)

    db_session.expire_all()
    row = (await _exceptions(db_session))[0]
    assert row.state == "open", "it came back, so it is open again"
    assert row.reopened_count == 1

    notes = (
        (
            await db_session.execute(
                select(EcomScriptExceptionNote).where(
                    EcomScriptExceptionNote.exception_id == row.id
                )
            )
        )
        .scalars()
        .all()
    )
    authors = {n.author for n in notes}
    assert "system" in authors


async def test_the_notes_are_append_only_and_carry_the_operator(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """An operator who can delete an inconvenient exception has a report that says what the
    operator wants it to say. So there is no delete route and no edit route — asserted
    structurally, because "we did not build one" rots into "someone built one".
    """
    from modules.ecom.backend.router import router
    from tests._routes import api_routes

    # BACKLOG-0233: walk THROUGH included routers — a flat scan of `router.routes` sees only the
    # wrappers and this assertion would pass having checked nothing. So also assert the walk
    # reached the routes it is meant to police.
    paths = {
        (route.path, method)
        for route in api_routes(router.routes)
        for method in route.methods or ()
        if "evidence" in route.path
    }
    assert paths, "the walk found no evidence route"
    assert not any(method == "DELETE" for _path, method in paths)
    assert not any(method == "PUT" and "notes" in path for path, method in paths), (
        "notes append; they are never replaced"
    )

    exc = await _one_exception(anon_client, db_session)
    first = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}", json={"state": "investigating", "note": "looking into it"}
    )
    assert first.status_code == 200, first.text
    second = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}",
        json={"state": "resolved_removed", "note": "removed at the source"},
    )
    assert second.status_code == 200, second.text

    notes = second.json()["notes"]
    assert len(notes) == 2, "the first note survives the second decision"
    assert notes[0]["state_from"] == "open" and notes[0]["state_to"] == "investigating"
    assert notes[0]["author"].endswith("@test.example")


# --- the inventory and the empty state ---------------------------------------


async def test_the_inventory_names_every_origin_and_why(
    editor_client: AsyncClient, inline_keys: None
) -> None:
    """AC-M6a.04 — a justification traceable to the adapter, not typed by a person.

    Hand-written justifications rot: the adapter changes its CDN, the sentence does not, and
    the inventory becomes a description of what somebody once believed.
    """
    res = await editor_client.get(INVENTORY)
    assert res.status_code == 200, res.text

    rows = {r["origin"]: r["justification"] for r in res.json()}
    assert DECLARED in rows
    assert "authnet" in rows[DECLARED]
    assert all(r.strip() for r in rows.values()), "no origin is listed without a reason"


async def test_a_shop_that_has_never_run_the_check_says_so(
    editor_client: AsyncClient, inline_keys: None
) -> None:
    """AC-M6a.09 — an empty table with a tidy header reads as a clean bill of health.

    A shop with no traffic reaches no payment step, so the check has not run. That is not the
    same as "no change was detected", and the surface must be able to tell them apart.
    """
    res = await editor_client.get(SUMMARY)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["has_ever_run"] is False
    assert body["last_observation_on"] is None
    assert body["retention_days"] == evidence.DEFAULT_RETENTION_DAYS


# --- retention ----------------------------------------------------------------


async def test_retention_removes_old_observations_and_never_exceptions(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-M6a.07 and Orly's D1, and the asymmetry is the point.

    An observation is a count. An exception carrying a disposition is the record of what we
    did about a problem — purging that on a timer destroys the answer to the only question an
    assessor asks about it.
    """
    monkeypatch.setenv("ECOM_EVIDENCE_RETENTION_DAYS", "30")
    now = datetime(2026, 8, 3, 12, 0, tzinfo=UTC)

    await evidence.record_report(
        db_session,
        tenant="default",
        authorised=[DECLARED],
        unauthorised=[ROGUE],
        now=now - timedelta(days=400),
    )
    await evidence.record_report(
        db_session, tenant="default", authorised=[DECLARED], unauthorised=[], now=now
    )
    await db_session.commit()
    assert len(await _observations(db_session)) == 3

    removed = await evidence.sweep_retention(db_session, tenant="default", now=now)
    await db_session.commit()

    assert removed == 2
    remaining = await _observations(db_session)
    assert [r.observed_on for r in remaining] == [now.date()]
    assert len(await _exceptions(db_session)) == 1, "the exception is never purged"


def test_a_broken_retention_setting_falls_back_rather_than_deleting_everything(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A zero or negative window means "delete everything on every sweep".

    That is a misconfiguration which destroys evidence silently, so it is refused rather than
    honoured — the failure mode of a typo here is unrecoverable.
    """
    for bad in ("0", "-5", "not-a-number", ""):
        monkeypatch.setenv("ECOM_EVIDENCE_RETENTION_DAYS", bad)
        assert evidence.retention_days() == evidence.DEFAULT_RETENTION_DAYS

    monkeypatch.setenv("ECOM_EVIDENCE_RETENTION_DAYS", "90")
    assert evidence.retention_days() == 90


# --- the export (Orly's D3) ---------------------------------------------------


async def test_the_export_reproduces_its_digest(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """AC-M6a.06 — a re-run over the same range reproduces the same digest.

    That is only true if the body reads no clock and sorts everything, which is why
    `build_export_body` takes the timestamp as an argument rather than calling `now()`.
    """
    await _report(anon_client, DECLARED, ROGUE)

    first = await editor_client.post(EXPORT, params={"start": "2026-01-01", "end": "2030-01-01"})
    second = await editor_client.post(EXPORT, params={"start": "2026-01-01", "end": "2030-01-01"})
    assert first.status_code == 200, first.text

    assert first.json()["digest"] == second.json()["digest"]
    # And the digest genuinely covers the emitted body, so a recipient can re-hash it.
    document = first.json()["document"]
    body = document.split(evidence._DIGEST_SEPARATOR + "\n", 1)[1]
    assert evidence.digest_of(body) == first.json()["digest"]


async def test_the_export_claims_no_compliance_and_states_its_gaps(
    anon_client: AsyncClient, editor_client: AsyncClient, inline_keys: None
) -> None:
    """AC-M6a.08 and Orly's D4 — the difference between evidence and an attestation.

    A document titled as payment-page monitoring evidence that silently covers half of 11.6.1
    misleads the person relying on it, and that person is the client signing something. The
    most expensive kind of fake status is the kind that makes someone stop doing a thing they
    still have to do.
    """
    await _report(anon_client, DECLARED)
    res = await editor_client.post(EXPORT)
    assert res.status_code == 200, res.text
    document = res.json()["document"]

    assert "EVIDENCE, not an attestation" in document
    assert "HTTP response header monitoring is NOT covered" in document
    assert "can suppress its own report" in document, "T-P2's residual is stated, not hidden"

    # A naive substring scan cannot work here: the disclaimer itself has to say the words in
    # order to deny them. So the rule is checked the way it actually reads — EVERY sentence
    # that mentions compliance must be a negative one. That catches an affirmative claim
    # added later without failing on the denial that has to exist.
    sentences = [s.strip() for s in document.replace("\n", " ").split(".") if s.strip()]
    claims = [s for s in sentences if "complian" in s.lower() or "saq" in s.lower()]
    assert claims, "the document must address compliance in order to disclaim it"
    for sentence in claims:
        lowered = sentence.lower()
        assert "not" in lowered or "acquirer" in lowered or "merchant's own" in lowered, (
            f"an unqualified compliance claim reached the export: {sentence!r}"
        )


async def test_an_export_with_no_observations_does_not_read_as_healthy(
    editor_client: AsyncClient, inline_keys: None
) -> None:
    """AC-M6a.09, in the document rather than the UI.

    "No observations" must say what it means — the check has not run — because an empty
    section under a tidy heading is read as a clean result by everyone who is not looking for
    the difference.
    """
    res = await editor_client.post(EXPORT)
    assert res.status_code == 200, res.text
    assert "NOT that no change was detected" in res.json()["document"]


async def test_a_disposition_records_WHO_made_it(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """A disposition is a named person's judgement, and the name is the point.

    THIS IS A REGRESSION TEST. The first build routed this through SEC-05's `_audit_payment`
    helper, which hardcodes `actor=None` because a BUYER has no session. Correct there and
    wrong here: the row came back with an empty actor, so the audit trail recorded that
    somebody had waved an exception through and not who. The unit tests all passed; only the
    instance truth-pass showed it (2026-08-03).
    """
    from models import AuditLog

    exc = await _one_exception(anon_client, db_session)
    res = await editor_client.patch(
        f"{EXCEPTIONS}/{exc.id}", json={"state": "investigating", "note": "chasing it"}
    )
    assert res.status_code == 200, res.text

    row = (
        (
            await db_session.execute(
                select(AuditLog).where(AuditLog.action == "payment.script_exception_dispositioned")
            )
        )
        .scalars()
        .one()
    )
    assert row.actor and row.actor.endswith("@test.example"), "the operator must be named"
    assert row.target_type == "script_exception", "an exception is not a transaction"
    assert (row.detail or {})["state_from"] == "open"
    assert (row.detail or {})["state_to"] == "investigating"


async def test_the_export_is_recorded_in_the_audit_trail(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    editor_client: AsyncClient,
    inline_keys: None,
) -> None:
    """Orly's D3 — the digest goes somewhere the person who generated it cannot edit.

    That is the entire value of having one: "this is the file your system produced" becomes a
    checkable claim rather than an assurance.
    """
    from models import AuditLog

    await _report(anon_client, DECLARED)
    res = await editor_client.post(EXPORT)
    assert res.status_code == 200, res.text

    rows = (
        (
            await db_session.execute(
                select(AuditLog).where(AuditLog.action == "payment.evidence_exported")
            )
        )
        .scalars()
        .all()
    )
    assert len(rows) == 1
    assert (rows[0].detail or {})["digest"] == res.json()["digest"]
    assert rows[0].actor and rows[0].actor.endswith("@test.example")


# --- who may read this --------------------------------------------------------


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", SUMMARY),
        ("GET", INVENTORY),
        ("GET", OBSERVATIONS),
        ("GET", EXCEPTIONS),
        ("POST", EXPORT),
    ],
)
async def test_the_evidence_surface_is_editor_gated(
    anon_client: AsyncClient, inline_keys: None, method: str, path: str
) -> None:
    """AC-M6a.11 — a map of what executes where money is taken, plus a list of the things we
    have not yet explained. That is reconnaissance for anybody else.
    """
    res = await anon_client.request(method, path)
    assert res.status_code in (401, 403), f"{method} {path} was reachable anonymously"


async def test_the_report_endpoint_stays_anonymous(
    anon_client: AsyncClient, inline_keys: None
) -> None:
    """And this one must NOT be gated.

    It is called from the buyer's payment step, which has no session. Gating it would silently
    disable the entire control on the only page it exists to watch — a failure that would look
    exactly like "no unauthorised scripts found".
    """
    res = await anon_client.post(REPORT, json={"origins": [DECLARED]})
    assert res.status_code == 204


async def test_a_recording_failure_never_breaks_the_payment_step(
    anon_client: AsyncClient, inline_keys: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same asymmetry SEC-05 rests on, applied here.

    This runs at the payment step. A recording outage must cost evidence, not the sale — a 500
    from the evidence table would stop buyers checking out, which is a far larger incident than
    a gap in a monitoring record.
    """

    async def _explode(*args: object, **kwargs: object) -> None:
        raise RuntimeError("the evidence table is gone")

    monkeypatch.setattr(evidence, "record_report", _explode)

    res = await anon_client.post(REPORT, json={"origins": [DECLARED, ROGUE]})
    assert res.status_code == 204
