"""The demo resets itself, in-process: `python -m modules.ecom.backend.demo_reset` (BACKLOG-0590).

WHY IT EXISTS. `tools/showcase/roll_events.py --apply` rolls the demo season and purges what its
visitors typed (0576) over HTTP, as an admin, so a daily run on the box needed an admin account
and its password on the box (`demo-reset@`, `roll.env`, a 90-day rotation). Both are database
work the backend already does. Run inside the backend container, through the app's own session:

    docker compose exec -T backend python -m modules.ecom.backend.demo_reset          # the plan
    docker compose exec -T backend python -m modules.ecom.backend.demo_reset --apply  # do it
    ... --today 2027-01-02                                                            # rehearse

No HTTP request, no session, no credential, so nothing on the box to rotate or leak.

WHAT IT DOES, in order:
  1. Refuses (exit 2, nothing read further, nothing written) unless the shop is a demo: the
     same `is_demo_shop` the HTTP route asks (the sandbox list on the deploy and the site, and
     `AUTHNET_ENV=sandbox`).
  2. Rolls every event in the shop forward by `season_roll.roll_years`, the rule the seed and
     roll_events.py use, read in the site's own clock (`site_settings.site_timezone`, else
     America/New_York, the club's). On a demo shop every event is the season. Dates moved by
     hand move with the rest (PP-11). Only starts_at and ends_at change.
  3. Purges through `purge_demo_data`, the function behind `POST /demo/purge`, and writes one
     `ecom.demo_purge` audit row with actor `cli`.
Without `--apply` it prints the plan and the counts a purge would delete, and writes nothing.

IT PRINTS COUNTS AND DATES ONLY: never an address, an order's contents, a slug or a token.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import UTC, date, datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from models import SiteSettings
from modules.email.backend.models import EmailConsent

from .models import EcomRecognition, EcomTransaction, SellableExt
from .routes._common import _TENANT
from .routes.demo_purge import SANDBOX, audit_detail, is_demo_shop, purge_demo_data
from .season_roll import roll_years, shift

#: The club's zone when the site states none: the demo's events are New York nights.
_FALLBACK_ZONE = "America/New_York"
NOT_A_DEMO = 2

__all__ = ["main", "parse_args", "roll_years", "run"]


def parse_args(argv: list[str]) -> tuple[bool, date | None]:
    parser = argparse.ArgumentParser(
        prog="python -m modules.ecom.backend.demo_reset",
        description="Roll the demo season forward and purge what its visitors typed.",
    )
    parser.add_argument("--apply", action="store_true", help="write; without it, print the plan")
    parser.add_argument("--today", type=date.fromisoformat, help="YYYY-MM-DD, for a rehearsal")
    args = parser.parse_args(argv)
    return bool(args.apply), args.today


async def _zone(session: AsyncSession) -> ZoneInfo:
    name = (await session.execute(select(SiteSettings.site_timezone).limit(1))).scalar()
    try:
        return ZoneInfo(name or _FALLBACK_ZONE)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(_FALLBACK_ZONE)


def _aware(value: datetime) -> datetime:
    # SQLite (the unit suite) hands a stored instant back naive; Postgres, aware.
    return value if value.tzinfo else value.replace(tzinfo=UTC)


async def _count(session: AsyncSession, model: Any, *where: Any) -> int:
    stmt = select(func.count()).select_from(model).where(*where)
    return int((await session.execute(stmt)).scalar_one())


async def run(session: AsyncSession, *, apply: bool, today: date | None = None) -> int:
    """The reset. 0 on success, NOT_A_DEMO when refused. Prints counts and dates only."""
    if not await is_demo_shop(session):
        print("refused: not a demo shop (sandbox list, AUTHNET_ENV=sandbox); nothing changed")
        return NOT_A_DEMO
    today = today or datetime.now(UTC).date()
    zone = await _zone(session)
    events = list(
        (
            await session.execute(
                select(SellableExt).where(
                    SellableExt.sellable_kind == "event", SellableExt.starts_at.is_not(None)
                )
            )
        ).scalars()
    )
    local = [(e, _aware(e.starts_at).astimezone(zone)) for e in events if e.starts_at]
    years = roll_years([start for _e, start in local], today) if local else 0
    mode = "" if apply else " (dry run, --apply to write)"
    if years == 0:
        print(f"{len(local)} event(s), season current as of {today}; nothing to roll{mode}")
    else:
        print(f"rolling {len(local)} event(s) {years} year(s) forward (today {today}){mode}")
    for event, start in sorted(local, key=lambda pair: pair[1]):
        if years == 0:
            continue
        moved = shift(start, years)
        print(f"  {start.isoformat()} -> {moved.isoformat()} ({moved:%a})")
        if apply:
            # Shifted in the club's clock, stored as the instant.
            event.starts_at = moved.astimezone(UTC)
            if event.ends_at is not None:
                event.ends_at = shift(_aware(event.ends_at).astimezone(zone), years).astimezone(UTC)
    if not apply:
        sandbox = (EmailConsent.tenant_id == _TENANT, EmailConsent.provider == SANDBOX)
        signups = await _count(session, EmailConsent, *sandbox)
        orders = await _count(session, EcomTransaction, EcomTransaction.tenant_id == _TENANT)
        tokens = await _count(session, EcomRecognition, EcomRecognition.tenant_id == _TENANT)
        print(
            f"a purge would delete up to {signups} sandbox sign-up(s), {orders} order(s) and "
            f"{tokens} recognition token(s)"
        )
        await session.rollback()
        return 0
    await session.commit()
    out = await purge_demo_data(session)
    await record_event(
        session, action="ecom.demo_purge", actor="cli", tenant=_TENANT, detail=audit_detail(out)
    )
    print(
        f"purged {out.sandbox_signups} sandbox sign-up(s) ({out.sandbox_jobs} list job(s)), "
        f"{out.orders} order(s) and {out.recognitions} recognition token(s) older than "
        f"{out.before.isoformat()}"
    )
    return 0


async def _main(argv: list[str]) -> int:
    from core.db import async_session_factory

    apply, today = parse_args(argv)
    async with async_session_factory() as session:
        return await run(session, apply=apply, today=today)


def main() -> None:
    sys.exit(asyncio.run(_main(sys.argv[1:])))


if __name__ == "__main__":
    main()
