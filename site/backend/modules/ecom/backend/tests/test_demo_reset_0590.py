"""The demo resets itself in-process, with no account on the box (BACKLOG-0590).

`python -m modules.ecom.backend.demo_reset [--apply] [--today YYYY-MM-DD]` runs inside the backend
container: the season's roll rule (season_roll.py, shared with roll_events.py) and the purge
(`purge_demo_data`, shared with `POST /demo/purge`), behind the same demo-shop gate. No HTTP, no
session, no credential. It prints counts and dates only, and audits as actor `cli`.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from models import AuditLog, Page
from modules.ecom.backend import demo_reset, season_roll
from modules.ecom.backend.models import EcomRecognition, EcomTransaction, SellableExt
from modules.ecom.backend.tests import test_demo_purge_0576 as purge_tests
from modules.ecom.backend.tests import test_esp_on_settle_0337 as settle_tests
from modules.email.backend.models import EmailConsent, EmailMirrorJob

inline_keys = settle_tests.inline_keys
pushes = settle_tests.pushes
NIGHTS = ("2026-12-04T19:30:00-05:00", "2026-12-31T21:00:00-05:00")


async def _season(db: AsyncSession) -> list[uuid.UUID]:
    ids = []
    for i, start in enumerate(NIGHTS):
        page = Page(slug=f"night-{i}-{uuid.uuid4().hex[:6]}", title="A night", status="published")
        db.add(page)
        await db.flush()
        at = datetime.fromisoformat(start).astimezone(UTC)  # the instant, as Postgres stores it
        db.add(
            SellableExt(
                page_id=page.id,
                sellable_kind="event",
                price_cents=3500,
                currency="USD",
                capacity=40,
                starts_at=at,
                ends_at=at + timedelta(hours=3),
                event_state="NY",
            )
        )
        ids.append(page.id)
    await db.commit()
    return ids


async def _starts(db: AsyncSession, ids: list[uuid.UUID]) -> list[datetime]:
    rows = (await db.execute(select(SellableExt).where(SellableExt.page_id.in_(ids)))).scalars()
    out = []
    for r in rows:
        assert r.starts_at is not None
        s = r.starts_at if r.starts_at.tzinfo else r.starts_at.replace(tzinfo=UTC)
        out.append(s)
    return sorted(out)


async def _purges(db: AsyncSession) -> int:
    stmt = select(func.count()).select_from(AuditLog).where(AuditLog.action == "ecom.demo_purge")
    return int((await db.execute(stmt)).scalar_one())


async def _count(db: AsyncSession, model: Any) -> int:
    return int((await db.execute(select(func.count()).select_from(model))).scalar_one())


def test_the_rule_is_the_one_the_seed_and_the_roll_use() -> None:
    """One copy (0590 #2): the CLI imports season_roll; the showcase tools load the same file."""
    assert demo_reset.roll_years is season_roll.roll_years
    assert season_roll.roll_years(NIGHTS, date(2027, 1, 2)) == 1
    assert season_roll.roll_years(NIGHTS, date(2026, 12, 31)) == 0
    assert season_roll.roll_years(NIGHTS, date(2029, 1, 1)) == 3


async def test_a_reset_rolls_the_season_purges_everything_and_prints_only_counts_and_dates(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    purge_tests._deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    shop = await purge_tests._shop(db_session, "sandbox")
    await purge_tests._order(anon_client, shop, "buyer@example.test", "checkout-sandbox-v2")
    db_session.add(
        EcomRecognition(
            token_hash=uuid.uuid4().hex,
            tenant_id="default",
            expires_at=datetime.now(UTC) + timedelta(days=30),
        )
    )
    await db_session.commit()
    ids = await _season(db_session)

    code = await demo_reset.run(db_session, apply=True, today=date(2027, 1, 2))
    assert code == 0
    # One year on (the wall clock is checked in the club's zone below).
    assert [s.year for s in await _starts(db_session, ids)] == [2027, 2028]
    for model in (EcomTransaction, EmailConsent, EmailMirrorJob, EcomRecognition):
        assert await _count(db_session, model) == 0, model.__name__
    audit = (
        await db_session.execute(select(AuditLog).where(AuditLog.action == "ecom.demo_purge"))
    ).scalar_one()
    assert audit.actor == "cli"
    assert audit.detail is not None and audit.detail["orders"] == 1
    out = capsys.readouterr().out
    assert "@" not in out, out
    assert "purged" in out and "1 order(s)" in out


async def test_the_reset_keeps_the_wall_clock_in_the_club_zone(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    purge_tests._deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    await purge_tests._shop(db_session, "sandbox")
    ids = await _season(db_session)
    assert await demo_reset.run(db_session, apply=True, today=date(2027, 1, 2)) == 0
    from zoneinfo import ZoneInfo

    local = [s.astimezone(ZoneInfo("America/New_York")) for s in await _starts(db_session, ids)]
    assert [(s.year, s.month, s.day, s.hour, s.minute) for s in local] == [
        (2027, 12, 4, 19, 30),
        (2027, 12, 31, 21, 0),
    ]


async def test_a_dry_run_writes_nothing(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    purge_tests._deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    shop = await purge_tests._shop(db_session, "sandbox")
    await purge_tests._order(anon_client, shop, "buyer@example.test", "checkout-sandbox-v2")
    ids = await _season(db_session)
    before = await _starts(db_session, ids)

    assert await demo_reset.run(db_session, apply=False, today=date(2027, 1, 2)) == 0
    assert await _starts(db_session, ids) == before
    assert await _count(db_session, EcomTransaction) == 1
    assert await _purges(db_session) == 0
    out = capsys.readouterr().out
    assert "dry run" in out and "@" not in out


@pytest.mark.parametrize(
    ("sandbox_list", "provider", "authnet_env"),
    [
        (False, "kit", "sandbox"),
        (True, "kit", "sandbox"),
        (True, "sandbox", "production"),
        (True, "sandbox", ""),
    ],
)
async def test_a_shop_that_is_not_a_demo_is_refused_and_keeps_everything(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    sandbox_list: bool,
    provider: str,
    authnet_env: str,
) -> None:
    purge_tests._deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    shop = await purge_tests._shop(db_session, provider)
    version = "checkout-sandbox-v2" if provider == "sandbox" else "checkout-v2"
    await purge_tests._order(anon_client, shop, "real@example.test", version)
    ids = await _season(db_session)
    before = await _starts(db_session, ids)
    purge_tests._deploy(monkeypatch, sandbox_list=sandbox_list, authnet_env=authnet_env)

    assert await demo_reset.run(db_session, apply=True, today=date(2027, 1, 2)) != 0
    assert await _count(db_session, EcomTransaction) == 1
    assert await _starts(db_session, ids) == before
    assert await _purges(db_session) == 0


def test_the_arguments() -> None:
    assert demo_reset.parse_args([]) == (False, None)
    assert demo_reset.parse_args(["--apply", "--today", "2027-01-02"]) == (True, date(2027, 1, 2))
    with pytest.raises(SystemExit):
        demo_reset.parse_args(["--today", "tomorrow"])
