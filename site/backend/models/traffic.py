"""SQLAlchemy models for the Traffic Ledger (BACKLOG-0265 S2/S5, ADR-0104).

CORE, NOT A MODULE (ADR-0088), and no `tenant_id` (one process and one database per instance).
The canonical DDL is the Alembic migration `20260929_0058_traffic_ledger`; these mirror it for the
SQLite test path, exactly as `analytics_events` does.

WHAT THESE TABLES MAY HOLD, AND WHAT THEY MAY NOT (Orly O-1, O-5). Counts, taxonomy ids,
canonical path keys, allow-listed hosts and exact HTTP status codes. Never an IP address, a user
agent, a visitor hash, a salt or any other per-visitor key: `tests/test_traffic_privacy.py` walks
these columns against a frozen allow-list and fails on any name that smells of one. Unique
visitors are a per-day COUNT, recomputed from the raw log whenever ingest reads that day (O-1);
there is no table of visitors to leak, back up or brute-force.

WHAT DEFENDS WHAT.
- `traffic_hourly` holds FINALIZED hours only (O-7). The open hour is computed in memory for the
  Today view and never written, so a scanner split across two ingests is still judged on its
  whole hour.
- `traffic_statements` is append-only BY GRANT (O-10, `core/db_roles.py`): the app role cannot
  UPDATE, DELETE or TRUNCATE it. A closed month is a record, the way a bank statement is.
- Nothing here is exported (O-12, `core/portability/export.py`): it is the record of THIS
  deployment's traffic, not portable content.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Index,
    Integer,
    LargeBinary,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from models import Base

_ID = BigInteger().with_variant(Integer(), "sqlite")


class TrafficHourly(Base):
    """One row per (hour, class, family, path_key, host, status) for a FINALIZED hour. Counts only.

    `family` is "" rather than NULL so one unique key works on both engines. `status` is the exact
    HTTP code (bucketing is a read-side GROUP BY). `path_key` is canonical and capped (§2.2).
    """

    __tablename__ = "traffic_hourly"

    id: Mapped[int] = mapped_column(_ID, primary_key=True)
    hour: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    class_id: Mapped[str] = mapped_column(String(24), nullable=False)
    family: Mapped[str] = mapped_column(String(40), nullable=False, server_default="", default="")
    path_key: Mapped[str] = mapped_column(String(256), nullable=False)
    host: Mapped[str] = mapped_column(String(253), nullable=False)
    status: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    count: Mapped[int] = mapped_column(Integer, nullable=False)
    bytes_out: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default="0", default=0
    )

    __table_args__ = (
        UniqueConstraint(
            "hour", "class_id", "family", "path_key", "host", "status", name="uq_traffic_hourly_key"
        ),
        Index("ix_traffic_hourly_class_hour", "class_id", "hour"),
        Index("ix_traffic_hourly_family_path_hour", "family", "path_key", "hour"),
        CheckConstraint("count > 0", name="ck_traffic_hourly_count_positive"),
    )


class TrafficBrokenReferrer(Base):
    """Where "Broken for real" 404s were linked from. `referrer_key` is a same-origin PATH or a
    cross-origin ORIGIN only (O-5): never a full external URL, never a query. "" = no referrer."""

    __tablename__ = "traffic_broken_referrers"

    id: Mapped[int] = mapped_column(_ID, primary_key=True)
    hour: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    path_key: Mapped[str] = mapped_column(String(256), nullable=False)
    referrer_key: Mapped[str] = mapped_column(String(256), nullable=False)
    count: Mapped[int] = mapped_column(Integer, nullable=False)

    __table_args__ = (
        UniqueConstraint(
            "hour", "path_key", "referrer_key", name="uq_traffic_broken_referrers_key"
        ),
        CheckConstraint("count > 0", name="ck_traffic_broken_referrers_count_positive"),
    )


class TrafficDaily(Base):
    """The only per-day fact: a COUNT of distinct People clients (O-1). No identifier behind it.

    `complete` is False for the day ingest is still inside (recomputed on every run).
    `gap` marks a day whose lines were gone before ingest reached them: shown as a gap, never 0.
    """

    __tablename__ = "traffic_daily"

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    people_uniques: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    uniques_floor: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    complete: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    gap: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class TrafficCursor(Base):
    """Singleton (id = 1): where the next ingest starts, and what the file said about itself.

    A file is identified by the sha256 of its FIRST line, because Caddy renames a full log and
    gzips it to a new inode: the inode alone cannot follow it (Orly I-2). `offset` is always a
    line boundary and always the first byte of the first un-finalized hour (O-7).
    `first_line_at` / `last_line_at` bound what has ever been read (coverage, and the honest
    difference between "no record" and "zero").
    """

    __tablename__ = "traffic_cursor"

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, default=1)
    file_inode: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    file_head_sha256: Mapped[bytes | None] = mapped_column(LargeBinary(32), nullable=True)
    offset: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    day_start_inode: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    day_start_head_sha256: Mapped[bytes | None] = mapped_column(LargeBinary(32), nullable=True)
    day_start_offset: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    finalized_through: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    first_line_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_line_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    lines_total: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    lines_rejected: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    lines_oversize: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    gaps: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    taxonomy_version: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (CheckConstraint("id = 1", name="ck_traffic_cursor_singleton"),)


class TrafficStatement(Base):
    """A closed month. Append-only by GRANT (O-10); `csv_text` is stored so a re-fetch is
    byte-identical a week or a year later (AC-3), never re-rendered."""

    __tablename__ = "traffic_statements"

    month: Mapped[date] = mapped_column(Date, primary_key=True)
    closed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    taxonomy_version: Mapped[str] = mapped_column(String(40), nullable=False)
    body_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=False
    )
    csv_text: Mapped[str] = mapped_column(Text, nullable=False)
    csv_sha256: Mapped[str] = mapped_column(String(64), nullable=False)


TRAFFIC_TABLES: tuple[str, ...] = (
    TrafficHourly.__tablename__,
    TrafficBrokenReferrer.__tablename__,
    TrafficDaily.__tablename__,
    TrafficCursor.__tablename__,
    TrafficStatement.__tablename__,
)
