"""Alembic environment — async-aware.

Reads the connection URL from core.config (which loaded it from .env), runs
migrations against an async SQLAlchemy engine. `target_metadata` is wired to
`models.Base.metadata` so autogenerate sees every ORM model that the
`models/__init__.py` re-exports.
"""

from __future__ import annotations

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from core.config import get_settings
from models import Base

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# Inject the runtime DATABASE_URL into the alembic config so we never read it
# from alembic.ini directly (env-driven config wins, per AC-04.04).
settings = get_settings()
# BACKLOG-0237: migrations run as the OWNER. The app's DATABASE_URL names a role with no DDL, so
# a two-role .env must hand Alembic the owner's DSN; a one-role .env has none and falls back.
config.set_main_option("sqlalchemy.url", settings.MIGRATION_DATABASE_URL or settings.DATABASE_URL)

# S2-CMS-01 wires Base.metadata in. Importing `models` triggers the package
# __init__ which imports every model module, registering its tables on
# Base.metadata. Autogenerate now sees the real schema.
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode — emit SQL without a live connection."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    """Run migrations in 'online' mode against the async engine."""
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
