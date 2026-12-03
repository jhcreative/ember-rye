"""BACKLOG-0426: a UUID column must round-trip every UUID, on every backend the suite runs on.

What this defends against: SQLAlchemy binds a UUID on SQLite as its 32-char hex. If the
column is declared `UUID`, SQLite gives it NUMERIC affinity (no INT/CHAR/TEXT/BLOB/REAL in
the name), and NUMERIC affinity converts any TEXT that parses as a number. A uuid4 hex that is
all digits (`12345678901240009001234567890123`) or digits with one `e`
(`12345678901240009e01234567890123`, a float literal with a huge exponent) is stored as REAL
(`1.2e+31`, or `inf`), and reading it back hands `uuid.UUID(hex=...)` a float:
`AttributeError: 'float' object has no attribute 'replace'`. That is 1 uuid4 in ~700,000, which
is why the gate went red once and green on the rerun.

The values are seeded, not sampled: the test is deterministic, red before the fix, green after.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.dialects import sqlite
from sqlalchemy.ext.asyncio import AsyncSession

from models import Base, User

# Valid uuid4 values (version nibble 4 at index 12, RFC 4122 variant 8/9 at index 16) whose hex
# SQLite reads as a number. Both shapes uuid.uuid4() really produces.
_NUMERIC_LOOKING_UUIDS = [
    pytest.param("12345678901240009001234567890123", id="all-digits"),
    pytest.param("12345678901240009e01234567890123", id="digits-one-e"),
    pytest.param("0e345678901240008901234567890123", id="zero-exponent"),
]


@pytest.mark.parametrize("hex_value", _NUMERIC_LOOKING_UUIDS)
async def test_numeric_looking_uuid_round_trips_on_users(
    db_session: AsyncSession, hex_value: str
) -> None:
    """The exact BACKLOG-0426 failure: a users row selected by email, as `admin_client` does."""
    user_id = uuid.UUID(hex=hex_value)
    assert user_id.version == 4
    db_session.add(User(id=user_id, email=f"{hex_value}@example.test"))
    await db_session.commit()
    db_session.expunge_all()

    found = (
        await db_session.execute(select(User).where(User.email == f"{hex_value}@example.test"))
    ).scalar_one()

    assert found.id == user_id


def test_every_uuid_column_is_declared_text_on_sqlite() -> None:
    """The cause, for every table: on SQLite a UUID column's declared type has TEXT affinity.

    SQLite derives affinity from the declared type name (rule 2: a name containing CHAR, CLOB or
    TEXT is TEXT; rule 5: anything it does not recognise, such as `UUID`, is NUMERIC). Compiled
    against the SQLite dialect directly, so it runs on whichever backend the suite targets.
    """
    dialect = sqlite.dialect()
    uuid_columns = [
        (table.name, column.name, column.type.compile(dialect=dialect).upper())
        for table in Base.metadata.sorted_tables
        for column in table.columns
        if column.type.__visit_name__ in ("UUID", "uuid")
    ]
    assert uuid_columns, "no UUID columns found: the check would pass vacuously"
    for table_name, column_name, declared in uuid_columns:
        assert any(word in declared for word in ("CHAR", "CLOB", "TEXT")), (
            f"{table_name}.{column_name} is declared {declared!r}: NUMERIC affinity on SQLite"
        )
