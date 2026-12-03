"""Smoke test for /api/health — AC-04.08.

Boots the FastAPI app via httpx.ASGITransport (no real network), asserts
200 + the documented JSON shape. The four required env vars are set on the
test process at import time so core/config.Settings() does not fail-fast
during the test.
"""

from __future__ import annotations

import os

# Required settings must be present BEFORE main is imported, because
# main.py calls get_settings() at module load (AC-04.04 fail-fast contract).
os.environ.setdefault(
    "DATABASE_URL",
    "sqlite+aiosqlite:///:memory:",
)
os.environ.setdefault("JWT_SECRET", "test-secret-at-least-32-characters-long-x")
os.environ.setdefault("ADMIN_EMAIL", "admin@example.test")
os.environ.setdefault(
    "ADMIN_PASSWORD_HASH",
    "$2b$12$" + "placeholder" * 5,
)
os.environ.setdefault("COMMIT_SHA", "test-sha")

from collections.abc import Callable, Iterator

import httpx
import pytest

from main import app


@pytest.mark.asyncio
async def test_health_returns_ok_with_expected_shape() -> None:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get("/api/health")

    assert response.status_code == 200
    body = response.json()
    # Pinned EXACTLY, not as a subset: this endpoint is unauthenticated and publicly
    # reachable, so a field arriving by accident is a disclosure, not a convenience.
    # `version_source` joined the contract with BACKLOG-0121 — a reader has to know whether the
    # version came from the immutable image or from an operator's `.env` label, because the
    # second kind is what reported a release this box was not running for three days.
    # `label_drift` is CONDITIONAL and correctly absent here: its presence is the signal, so it
    # must not appear when there is nothing to report.
    assert set(body.keys()) == {"status", "version", "commit_sha", "version_source"}
    assert body["status"] == "ok"
    # COMMIT_SHA is set at the top of this module and remains an honoured fallback,
    # so an operator who exports it by hand still gets their value.
    assert body["commit_sha"] == "test-sha"
    assert isinstance(body["version"], str) and body["version"]


# BACKLOG-0087 — the endpoint answered `0.1.0` / `unknown` on an instance whose real
# release and sha sat in its own environment. These pin BOTH halves: that the real
# values are read, and that a genuinely absent one says so instead of defaulting to
# something that reads like an answer.
#
# Testing the resolvers directly rather than through the app is deliberate: `main` is
# imported once per test session with env fixed at import time (the fail-fast contract
# above), so a table of environments cannot be exercised through the endpoint.


def test_version_and_sha_come_from_the_env_the_scaffold_actually_writes() -> None:
    from main import resolve_instance_commit_sha, resolve_instance_version

    # The names measured in a live instance's backend container.
    env = {"PUBLIC_TAILOR_VERSION": "0.9.18", "INSTANCE_REPO_SHA": "9aa8292489e1"}
    assert resolve_instance_version(env) == "0.9.18"
    assert resolve_instance_commit_sha(env) == "9aa8292489e1"


def test_absent_values_report_unset_rather_than_a_plausible_default() -> None:
    from main import resolve_instance_commit_sha, resolve_instance_version

    # The regression this ticket exists for: `0.1.0` is the backend PACKAGE version and
    # was reported as the release on every instance ever built. A wrong number that looks
    # right is worse than a blank, because it gets written down.
    assert resolve_instance_version({}) == "unset"
    assert resolve_instance_commit_sha({}) == "unset"
    assert resolve_instance_version({"PUBLIC_TAILOR_VERSION": ""}) == "unset"


def test_commit_sha_prefers_the_instance_repo_sha_over_the_hand_set_fallback() -> None:
    from main import resolve_instance_commit_sha

    env = {"INSTANCE_REPO_SHA": "from-scaffold", "COMMIT_SHA": "hand-set"}
    assert resolve_instance_commit_sha(env) == "from-scaffold"
    assert resolve_instance_commit_sha({"COMMIT_SHA": "hand-set"}) == "hand-set"


# ── BACKLOG-0121 — health reports the ARTIFACT, and names a disagreement ──────


def test_the_image_stamp_wins_over_the_hand_maintained_label() -> None:
    """The 2026-09-05 production case, reproduced exactly.

    johnhiemstra.com was running the jh-com-944 images — the digests its own `.env` pinned —
    and `/api/health` answered 0.9.43, because both strings it reported came from `.env` and
    neither had been updated when the images were.
    """
    from main import resolve_instance_commit_sha, resolve_instance_version

    env = {
        "TAILOR_BUILD_VERSION": "0.9.44",
        "TAILOR_BUILD_SHA": "0f0a41e",
        "PUBLIC_TAILOR_VERSION": "0.9.43",
        "INSTANCE_REPO_SHA": "d5b1e60",
    }
    assert resolve_instance_version(env) == "0.9.44"
    assert resolve_instance_commit_sha(env) == "0f0a41e"


def test_an_unstamped_image_still_answers_from_the_env_rather_than_unset() -> None:
    """Every instance deployed before this change has no stamp. It must not regress to
    `unset` — a label is worse than the artifact and better than nothing, and the report says
    which it is."""
    from main import resolve_instance_version, version_report

    env = {"PUBLIC_TAILOR_VERSION": "0.9.43", "INSTANCE_REPO_SHA": "d5b1e60"}
    assert resolve_instance_version(env) == "0.9.43"
    assert version_report(env)["version_source"] == "env"


def test_version_source_names_where_the_answer_came_from() -> None:
    from main import version_report

    assert version_report({"TAILOR_BUILD_VERSION": "0.9.44"})["version_source"] == "image"
    assert version_report({"PUBLIC_TAILOR_VERSION": "0.9.43"})["version_source"] == "env"
    assert version_report({})["version_source"] == "unset"


def test_a_disagreement_is_REPORTED_rather_than_silently_resolved() -> None:
    """The ticket's own requirement: "if the two disagree, health must say so rather than pick
    one". Picking one silently is what produced three days of a wrong answer."""
    from main import version_report

    report = version_report(
        {
            "TAILOR_BUILD_VERSION": "0.9.44",
            "TAILOR_BUILD_SHA": "0f0a41e",
            "PUBLIC_TAILOR_VERSION": "0.9.43",
            "INSTANCE_REPO_SHA": "d5b1e60",
        }
    )
    assert "label_drift" in report
    # BOTH values are named: a reader needs to know which box they are on AND what they were
    # being told before, because the old number is what is in their notes.
    assert "0.9.44" in report["label_drift"]["version"]
    assert "0.9.43" in report["label_drift"]["version"]
    assert "0f0a41e" in report["label_drift"]["commit_sha"]
    assert "d5b1e60" in report["label_drift"]["commit_sha"]


def test_no_drift_key_when_they_agree_so_its_presence_is_the_signal() -> None:
    """Absent on the healthy path, so nobody has to compare two fields to notice a problem."""
    from main import version_report

    agree = version_report(
        {
            "TAILOR_BUILD_VERSION": "0.9.44",
            "TAILOR_BUILD_SHA": "0f0a41e",
            "PUBLIC_TAILOR_VERSION": "0.9.44",
            "INSTANCE_REPO_SHA": "0f0a41e",
        }
    )
    assert "label_drift" not in agree
    # And absent when there is nothing to compare against — an unstamped image is not drift.
    assert "label_drift" not in version_report({"PUBLIC_TAILOR_VERSION": "0.9.43"})


def test_status_is_unaffected_by_a_label_disagreement() -> None:
    """`/api/health` is a LIVENESS probe that compose and Caddy gate on, and its docstring
    promises it stays green through a DB maintenance window. A label disagreement is a reason
    to tell whoever is reading, never a reason to fail a container out of rotation."""
    from main import version_report

    report = version_report({"TAILOR_BUILD_VERSION": "0.9.44", "PUBLIC_TAILOR_VERSION": "0.9.43"})
    assert "status" not in report  # the endpoint owns status; this reports version only
    assert "label_drift" in report


# ── BACKLOG-0167 — module-contributed fields, the seam itself ─────────────────
#
# The shape test above pins the key set EXACTLY, so a no-module instance is already proven
# byte-identical (AC-0167.4): nothing registers in this process, nothing is merged. What
# remains to prove is the seam's two ways of lying, tested through the endpoint because the
# registry is process-global and a registered provider is what the handler actually reads.


@pytest.fixture
def _clean_health_registry() -> Iterator[None]:
    """A registered field must not leak into the exact-shape test; restore the registry."""
    from core import health

    before = dict(health._PROVIDERS)
    yield
    health._PROVIDERS.clear()
    health._PROVIDERS.update(before)


@pytest.mark.asyncio
async def test_a_contributed_field_appears_only_when_its_provider_has_a_value(
    _clean_health_registry: None,
) -> None:
    """AC-0167.3's rule at the seam: `None` means ABSENT — not null, not a default."""
    from core.health import register_health_field

    answer: list[str | None] = [None]
    register_health_field("gateway_mode", lambda: answer[0])

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        body = (await client.get("/api/health")).json()
        assert "gateway_mode" not in body

        answer[0] = "sandbox"
        body = (await client.get("/api/health")).json()
        assert body["gateway_mode"] == "sandbox"
        # Core's own keys are untouched by a contribution.
        assert body["status"] == "ok" and body["commit_sha"] == "test-sha"


def test_every_key_version_report_can_emit_is_reserved() -> None:
    """`_RESERVED` is a hand-written list of core's keys (Cesar, DOD-3 on v0.9.78): the next
    key `version_report` grows would not be reserved and a module could shadow it with no
    signal. Computed over an environment that triggers the CONDITIONAL key too, so the
    optional half of the contract is covered, not just the always-present half."""
    from core.health import _RESERVED
    from main import version_report

    drift_env = {
        "TAILOR_BUILD_VERSION": "0.9.44",
        "TAILOR_BUILD_SHA": "0f0a41e",
        "PUBLIC_TAILOR_VERSION": "0.9.43",
        "INSTANCE_REPO_SHA": "d5b1e60",
    }
    emitted = set(version_report(drift_env)) | set(version_report({})) | {"status"}
    assert "label_drift" in emitted, "the fixture no longer triggers the conditional key"
    assert emitted <= _RESERVED, f"unreserved core keys: {sorted(emitted - _RESERVED)}"


def test_a_second_provider_under_an_existing_key_is_refused(
    _clean_health_registry: None,
) -> None:
    """Two modules contributing one key would otherwise race at import, last one wins."""
    from core.health import register_health_field

    first: Callable[[], str | None] = lambda: "a"  # noqa: E731 — a one-line provider stub
    register_health_field("gateway_mode", first)
    register_health_field("gateway_mode", first)  # the same provider again: a no-op
    with pytest.raises(ValueError, match="already contributed"):
        register_health_field("gateway_mode", lambda: "b")


def test_a_module_cannot_shadow_a_core_health_key() -> None:
    """A collision is a build defect and fails at import — never a request-time overwrite."""
    from core.health import register_health_field

    for key in ("status", "version", "commit_sha", "version_source", "label_drift"):
        with pytest.raises(ValueError, match="core's"):
            register_health_field(key, lambda: "x")
