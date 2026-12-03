"""The running app connects as a least-privilege role (BACKLOG-0237; threat model T-E4, T-R4).

WHAT THIS DEFENDS AGAINST. The postgres image makes `POSTGRES_USER` a SUPERUSER, and until this
module the backend connected as exactly that role. No SQL injection is known (the ORM is used
throughout, T-T3), but if one ever appears it would run with DDL rights, `COPY ... TO PROGRAM`
inside the database container, and the power to rewrite `audit_log`, the payment evidence
trail (PCI Req. 10) that is meant to be append-only. v0.5.1 required `REVOKE UPDATE, DELETE ON
audit_log` "before payments ship". Payments shipped and the revoke never happened, and it would
not have bound a superuser anyway.

THE TWO ROLES.
- OWNER (`POSTGRES_USER`, `MIGRATION_DATABASE_URL`): runs migrations, backups, restores.
- APP (`DATABASE_URL`, password `APP_DB_PASSWORD`): what the backend connects as. LOGIN only, no
  SUPERUSER / CREATEDB / CREATEROLE / REPLICATION / BYPASSRLS; DML on the tables, no DDL; and on
  `audit_log`, INSERT and SELECT only.

WHY THIS RUNS ON EVERY MIGRATE, NOT ONCE IN A MIGRATION. A migration runs once per database.
But `restore.sh` restores with `pg_restore --no-privileges`, so a restored database has the
schema and none of the grants. A fresh postgres cluster has no app role at all, and a module
installed later adds tables. The migrate container runs `alembic upgrade heads && python -m
core.db_roles`, so every deploy re-asserts the same end state. Every statement is idempotent.

LEGACY .env (one role). An instance scaffolded before v0.9.96 has no `MIGRATION_DATABASE_URL`,
and its `DATABASE_URL` IS the owner. This exits 0 and says so, and nothing changes: the
upgrade is a deliberate `.env` edit (docs/runbooks/first-deploy.md, "Adopting the app role").
"""

from __future__ import annotations

import asyncio
import os
import re
import sys
from urllib.parse import urlsplit

# Every name the scaffold can produce, and nothing else. SLUG_RE (scaffold/lib/validators.js) allows
# lowercase letters, digits and `-`, with a leading digit; DB_NAME is the slug and the roles are
# `<slug>_user` / `<slug>_user_app` (substitute.js). The v0.9.96 cold review found the first
# version of this rule accepted only plain SQL identifiers, so `rsb-996_user_app` was refused and
# the migrate failed on every real client slug. Names are always emitted double-quoted, and the
# whitelist means no `"`, space, NUL or `;` can ever reach the quoted form. 63 is Postgres's
# NAMEDATALEN - 1: a longer name would be truncated silently and grant to a different role.
_ROLE = re.compile(r"^[a-z0-9_][a-z0-9_-]{0,62}$")


class RoleConfigError(Exception):
    """The environment asks for two roles but cannot provision them. Fatal to the migrate step."""


def _ident(name: str) -> str:
    if not _ROLE.match(name):
        raise RoleConfigError(
            f"{name!r} is not a role/database name the scaffold produces "
            "(lowercase letters, digits, `_`, `-`; at most 63 bytes)"
        )
    return f'"{name}"'


def _literal(value: str) -> str:
    # ALTER ROLE ... PASSWORD cannot take a bind parameter, so the literal is built here:
    # standard_conforming_strings is on (the default since 9.1), so doubling ' is the whole escape.
    return "'" + value.replace("'", "''") + "'"


def role_statements(*, owner: str, app: str, database: str, password: str) -> list[str]:
    """The idempotent SQL that brings the app role to its one correct end state."""
    o, a, d = _ident(owner), _ident(app), _ident(database)
    if o == a:
        raise RoleConfigError("the app role must not be the owner role")
    if not password:
        raise RoleConfigError("APP_DB_PASSWORD is empty")
    return [
        f"DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = {_literal(app)}) "
        f"THEN CREATE ROLE {a} LOGIN; END IF; END $$",
        f"ALTER ROLE {a} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION "
        f"NOBYPASSRLS PASSWORD {_literal(password)}",
        f"REVOKE ALL ON DATABASE {d} FROM PUBLIC",
        f"GRANT CONNECT, TEMPORARY ON DATABASE {d} TO {a}",
        "REVOKE CREATE ON SCHEMA public FROM PUBLIC",
        f"GRANT USAGE ON SCHEMA public TO {a}",
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {a}",
        f"GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO {a}",
        f"ALTER DEFAULT PRIVILEGES FOR ROLE {o} IN SCHEMA public "
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {a}",
        f"ALTER DEFAULT PRIVILEGES FOR ROLE {o} IN SCHEMA public "
        f"GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {a}",
        # THE ONE THAT MATTERS: the payment evidence trail is append-only by GRANT, not by habit.
        f"REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_log FROM {a}",
        # A closed traffic statement is a record, like a bank's (BACKLOG-0265, Orly O-10 / L-6):
        # a bug or an injection in the app cannot rewrite a month once it is closed. A later
        # reclassification is carried FORWARD as an adjustment on the next month, never back.
        f"REVOKE UPDATE, DELETE, TRUNCATE ON TABLE traffic_statements FROM {a}",
        # Nothing in the app writes Alembic's ledger; an app that could would let an injection
        # make the next deploy skip, or replay, migrations (Orly's BP-6 read).
        f"REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE alembic_version FROM {a}",
    ]


def plan(environ: dict[str, str]) -> tuple[str, list[str]] | None:
    """Decide from the environment. None = a legacy one-role .env (nothing to do).

    Returns (the owner's connection URL, the statements) otherwise. Raises RoleConfigError when the
    environment asks for two roles but is inconsistent: that must fail the deploy, not start an app
    that cannot connect.
    """
    migration_url = environ.get("MIGRATION_DATABASE_URL") or ""
    app_url = environ.get("DATABASE_URL") or ""
    if not migration_url:
        return None
    owner_parts, app_parts = urlsplit(migration_url), urlsplit(app_url)
    owner, app = owner_parts.username or "", app_parts.username or ""
    if not app or app == owner:
        return None
    password = environ.get("APP_DB_PASSWORD") or ""
    if app_parts.password != password:
        raise RoleConfigError(
            "DATABASE_URL's password does not match APP_DB_PASSWORD — the app could not connect"
        )
    database = (app_parts.path or "").lstrip("/")
    if database != (owner_parts.path or "").lstrip("/"):
        raise RoleConfigError("DATABASE_URL and MIGRATION_DATABASE_URL name different databases")
    return migration_url, role_statements(
        owner=owner, app=app, database=database, password=password
    )


async def _apply(url: str, statements: list[str]) -> None:
    from sqlalchemy.ext.asyncio import create_async_engine

    engine = create_async_engine(url)
    try:
        async with engine.begin() as conn:
            # exec_driver_sql, not text(): text() would read a `:word` inside the password
            # literal as a bind parameter.
            for statement in statements:
                await conn.exec_driver_sql(statement)
    finally:
        await engine.dispose()


def main() -> int:
    try:
        decided = plan(dict(os.environ))
    except RoleConfigError as exc:
        print(f"db_roles: REFUSING — {exc}", file=sys.stderr)
        return 1
    if decided is None:
        print(
            "db_roles: one-role .env (no MIGRATION_DATABASE_URL, or DATABASE_URL is the owner): "
            "the app connects as the owner. Adopt the app role: first-deploy.md, "
            '"Adopting the app role" (BACKLOG-0237).'
        )
        return 0
    url, statements = decided
    asyncio.run(_apply(url, statements))
    app = urlsplit(os.environ["DATABASE_URL"]).username
    print(f"db_roles: app role {app!r} in place; audit_log is append-only for it.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
