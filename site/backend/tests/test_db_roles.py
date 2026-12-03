"""The app role's end state, as SQL (BACKLOG-0237). The ROLE ITSELF is proven on a real instance.

SQLite runs this suite, and it has no roles, grants or superusers, so these tests pin the DECISIONS
(what is asked of Postgres, and when it refuses to proceed). The enforcement (the app role cannot
`UPDATE audit_log` and cannot `CREATE TABLE`) is proven against a disposable cold instance; the
evidence is recorded in the ticket.
"""

from __future__ import annotations

import pytest

from core.db_roles import RoleConfigError, plan, role_statements

OWNER = "postgresql+asyncpg://site_user:ownerpw@postgres:5432/site"
APP = "postgresql+asyncpg://site_user_app:apppw@postgres:5432/site"


def _two_role_env(**over: str) -> dict[str, str]:
    env = {"MIGRATION_DATABASE_URL": OWNER, "DATABASE_URL": APP, "APP_DB_PASSWORD": "apppw"}
    env.update(over)
    return env


def test_audit_log_is_append_only_for_the_app_role() -> None:
    sql = role_statements(owner="site_user", app="site_user_app", database="site", password="p")
    assert 'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_log FROM "site_user_app"' in sql
    assert (
        'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE alembic_version FROM "site_user_app"'
        in sql
    ), "the app must not be able to rewrite which migrations have run"
    # BACKLOG-0265 O-10: a closed traffic statement is a record the app cannot rewrite.
    assert 'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE traffic_statements FROM "site_user_app"' in sql


def test_the_app_role_is_never_privileged_and_gets_dml_only() -> None:
    sql = "\n".join(
        role_statements(owner="site_user", app="site_user_app", database="site", password="p")
    )
    assert "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS" in sql
    assert (
        'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "site_user_app"'
        in sql
    )
    assert "REVOKE CREATE ON SCHEMA public FROM PUBLIC" in sql
    assert "GRANT ALL" not in sql and " CREATE ON SCHEMA public TO" not in sql
    # Tables a later migration or module adds inherit the grant: no deploy can forget them.
    assert 'ALTER DEFAULT PRIVILEGES FOR ROLE "site_user"' in sql


def test_a_quote_in_the_password_cannot_break_out_of_the_literal() -> None:
    sql = role_statements(owner="o", app="a_app", database="d", password="x'; DROP ROLE o; --")
    assert "PASSWORD 'x''; DROP ROLE o; --'" in sql[1]


@pytest.mark.parametrize(
    "bad", ['a"; DROP', 'a"b', "Upper", "has space", "x" * 64, "", "a\x00b", "-lead", "a;b"]
)
def test_a_role_name_that_is_not_plain_is_refused(bad: str) -> None:
    with pytest.raises(RoleConfigError):
        role_statements(owner="o", app=bad, database="d", password="p")


@pytest.mark.parametrize(
    "slug",
    ["rsb-996", "johnhiemstra-com", "2fast", "a-b-c-1", "x" * 54],
)
def test_every_slug_the_scaffold_can_produce_provisions(slug: str) -> None:
    """BACKLOG-0237 / v0.9.96 cold review P1: the scaffold's SLUG_RE allows `-` and a leading
    digit (`scaffold/lib/validators.js`), and DB_NAME = slug, DB_USER = `<slug>_user`
    (`substitute.js`). A plain-identifier-only rule refused `rsb-996_user_app` and failed the
    migrate, so the backend never started on any real client slug."""
    sql = role_statements(owner=f"{slug}_user", app=f"{slug}_user_app", database=slug, password="p")
    assert f'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_log FROM "{slug}_user_app"' in sql
    assert f'GRANT CONNECT, TEMPORARY ON DATABASE "{slug}" TO "{slug}_user_app"' in sql


def test_a_hyphenated_two_role_env_is_planned() -> None:
    env = {
        "MIGRATION_DATABASE_URL": "postgresql+asyncpg://rsb-996_user:o@postgres:5432/rsb-996",
        "DATABASE_URL": "postgresql+asyncpg://rsb-996_user_app:apppw@postgres:5432/rsb-996",
        "APP_DB_PASSWORD": "apppw",
    }
    decided = plan(env)
    assert decided is not None
    assert 'GRANT USAGE ON SCHEMA public TO "rsb-996_user_app"' in decided[1]


def test_a_one_role_env_changes_nothing() -> None:
    assert plan({"DATABASE_URL": OWNER}) is None
    assert plan({"DATABASE_URL": OWNER, "MIGRATION_DATABASE_URL": OWNER}) is None


def test_a_two_role_env_is_provisioned_as_the_owner() -> None:
    decided = plan(_two_role_env())
    assert decided is not None
    url, statements = decided
    assert url == OWNER, "grants are applied by the owner, never by the role they grant to"
    assert any("site_user_app" in s for s in statements)


def test_an_app_password_that_does_not_match_the_dsn_refuses_the_deploy() -> None:
    with pytest.raises(RoleConfigError, match="does not match"):
        plan(_two_role_env(APP_DB_PASSWORD="different"))


def test_a_two_role_env_with_no_app_password_refuses_the_deploy() -> None:
    env = _two_role_env()
    del env["APP_DB_PASSWORD"]
    with pytest.raises(RoleConfigError):
        plan(env)


def test_the_two_urls_must_name_one_database() -> None:
    with pytest.raises(RoleConfigError, match="different databases"):
        plan(_two_role_env(DATABASE_URL="postgresql+asyncpg://site_user_app:apppw@postgres/other"))
