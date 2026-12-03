"""BACKLOG-0542: reset mail has a budget per account, not only per source address.

The invariant: however many addresses ask, one account receives at most
`PASSWORD_RESET_PER_ACCOUNT` reset emails inside the window. The site's mail is sent for its
users, not at them, and its sending reputation is shared by every account on it.

The answer never changes (T-I5): the budget is spent after the response, in the job that already
does the lookup, so a capped account and an unknown address still answer byte-identically.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password
from models import PasswordReset, User

_TARGET = "target-0542@example.test"
_OTHER = "other-0542@example.test"
# The budget the ticket sets: three reset mails an account an hour (core.rate_limit).
PASSWORD_RESET_PER_ACCOUNT = 3


@pytest.fixture
async def two_accounts(db_session: AsyncSession) -> dict[str, uuid.UUID]:
    ids: dict[str, uuid.UUID] = {}
    for email in (_TARGET, _OTHER):
        user = User(
            id=uuid.uuid4(),
            email=email,
            password_hash=hash_password("Not-exercised-0542!"),
            role="author",
            status="active",
        )
        db_session.add(user)
        ids[email] = user.id
    await db_session.commit()
    return ids


def _from(n: int) -> dict[str, str]:
    """A distinct source address per request, so the per-address budget never binds."""
    return {"X-Forwarded-For": f"203.0.113.{n}"}


async def test_one_account_gets_at_most_its_budget_of_reset_mail_from_many_addresses(
    anon_client: httpx.AsyncClient,
    two_accounts: dict[str, uuid.UUID],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent_to: list[str] = []
    monkeypatch.setattr(
        "routers.auth.send_email",
        lambda settings, *, to, subject, html, text: sent_to.append(to),
    )
    asks = PASSWORD_RESET_PER_ACCOUNT + 4
    bodies = set()
    async with anon_client as client:
        for n in range(asks):
            response = await client.post(
                "/api/auth/password-reset", json={"email": _TARGET}, headers=_from(n + 1)
            )
            assert response.status_code == 200, response.text
            bodies.add(response.text)
        # Another account's budget is its own.
        other = await client.post(
            "/api/auth/password-reset", json={"email": _OTHER}, headers=_from(200)
        )
        unknown = await client.post(
            "/api/auth/password-reset",
            json={"email": "nobody-0542@example.test"},
            headers=_from(201),
        )

    assert sent_to.count(_TARGET) == PASSWORD_RESET_PER_ACCOUNT, sent_to
    assert sent_to.count(_OTHER) == 1, sent_to
    # No token row is minted for a mail that was never sent.
    minted = (
        await db_session.execute(
            select(func.count())
            .select_from(PasswordReset)
            .where(PasswordReset.user_id == two_accounts[_TARGET])
        )
    ).scalar_one()
    assert minted == PASSWORD_RESET_PER_ACCOUNT
    # The answer is the same for an account inside its budget, one past it, and no account.
    assert bodies | {other.text, unknown.text} == {other.text}


async def test_the_budget_is_per_account_not_per_spelling_of_the_address(
    anon_client: httpx.AsyncClient,
    two_accounts: dict[str, uuid.UUID],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent_to: list[str] = []
    monkeypatch.setattr(
        "routers.auth.send_email",
        lambda settings, *, to, subject, html, text: sent_to.append(to),
    )
    spellings = [_TARGET, _TARGET.upper(), f"  {_TARGET}  ", "Target-0542@Example.Test"]
    async with anon_client as client:
        for n in range(PASSWORD_RESET_PER_ACCOUNT + 2):
            await client.post(
                "/api/auth/password-reset",
                json={"email": spellings[n % len(spellings)]},
                headers=_from(n + 1),
            )
    assert sent_to.count(_TARGET) == PASSWORD_RESET_PER_ACCOUNT, sent_to
