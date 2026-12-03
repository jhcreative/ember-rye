"""BACKLOG-0265 S2 — no visitor identifier anywhere (Orly O-1, O-4, O-12; AC-4).

The promise under test: after ingest, the database holds counts, taxonomy ids, canonical paths
and allow-listed hosts. No address, no user agent, no hash, no salt. Proven by introspection (the
columns), by value (every text cell against every address and UA in the input), and by the
export (none of it leaves).
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from sqlalchemy import String, Text, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, write_export
from core.traffic.ingest import ingest
from models import Base
from models.traffic import TRAFFIC_TABLES
from tests._traffic import FIXTURES, at, config, line, write_live
from tests.test_traffic_ingest import day_of_traffic

ALLOWED_COLUMNS = {
    "traffic_hourly": {
        "id",
        "hour",
        "class_id",
        "family",
        "path_key",
        "host",
        "status",
        "count",
        "bytes_out",
    },
    "traffic_broken_referrers": {"id", "hour", "path_key", "referrer_key", "count"},
    "traffic_daily": {"day", "people_uniques", "uniques_floor", "complete", "gap"},
    "traffic_cursor": {
        "id",
        "file_inode",
        "file_head_sha256",
        "offset",
        "day_start_inode",
        "day_start_head_sha256",
        "day_start_offset",
        "finalized_through",
        "first_line_at",
        "last_line_at",
        "lines_total",
        "lines_rejected",
        "lines_oversize",
        "gaps",
        "taxonomy_version",
        "updated_at",
    },
    "traffic_statements": {
        "month",
        "closed_at",
        "taxonomy_version",
        "body_json",
        "csv_text",
        "csv_sha256",
    },
}
FORBIDDEN_NAME = re.compile(r"ip|user_agent|(^|_)ua(_|$)|visitor|hash|salt")
IP_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}\b", re.I)
BACKEND = Path(__file__).resolve().parent.parent


def test_traffic_tables_have_only_allow_listed_columns() -> None:
    walked = 0
    for name in TRAFFIC_TABLES:
        table = Base.metadata.tables[name]
        cols = {c.name for c in table.columns}
        assert cols == ALLOWED_COLUMNS[name], name
        for col in cols:
            assert not FORBIDDEN_NAME.search(col), f"{name}.{col} smells of a visitor identifier"
        walked += 1
    assert walked == 5


def test_traffic_day_visitors_does_not_exist() -> None:
    assert "traffic_day" + "_visitors" not in Base.metadata.tables
    assert not [t for t in Base.metadata.tables if "visitor" in t or "salt" in t]


def _source_files() -> list[Path]:
    skip = {".venv", "__pycache__", ".mypy_cache", ".ruff_cache", ".pytest_cache", "node_modules"}
    return [
        p
        for p in BACKEND.rglob("*")
        if p.is_file()
        and p.suffix in {".py", ".json", ".sql", ".toml", ".md"}
        and not skip & set(p.relative_to(BACKEND).parts)
    ]


def test_no_hash_or_salt_names_in_the_backend() -> None:
    """Orly's S2 gate (the `git grep` for the three rejected names), as a test:
    the rejected design leaves no trace. The pattern is assembled so this file is not a hit; the
    one expected hit is the test her checklist names (the def line just above)."""
    pattern = re.compile(
        "|".join(["daily" + "_salt", "visitor" + "_hash", "traffic_day" + "_visitors"])
    )
    files = _source_files()
    assert len(files) > 100, "the scan must have walked the tree"
    hits = [
        f"{p.relative_to(BACKEND)}: {line.strip()}"
        for p in files
        for line in p.read_text(errors="ignore").splitlines()
        if pattern.search(line) and "def test_traffic_day" + "_visitors_does_not_exist" not in line
    ]
    assert hits == [], hits


def test_log_dir_is_referenced_only_inside_core_traffic() -> None:
    """O-4 / A.2-1: the log directory's name lives in core/traffic/ and core/config.py only."""
    pattern = re.compile("TRAFFIC_LOG" + "_DIR|/var/log/" + "tailor")
    hits = [
        str(p.relative_to(BACKEND))
        for p in _source_files()
        if p.relative_to(BACKEND).parts[:2] != ("core", "traffic")
        and p.relative_to(BACKEND).parts[0] != "tests"
        and p.relative_to(BACKEND) != Path("core/config.py")
        and pattern.search(p.read_text(errors="ignore"))
    ]
    assert hits == [], hits


async def test_no_traffic_cell_holds_an_ip_after_fixture_ingest(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    synthetic = (FIXTURES / "synthetic-behavioral.jsonl").read_bytes().splitlines(keepends=True)
    lines = (
        synthetic
        + day_of_traffic(300)
        + [
            line(
                "2026-10-05T03:00:00", "/gone", status=404, referer="https://198.51.100.200/x?t=y"
            ),
            line(
                "2026-10-05T03:01:00",
                "/gone2",
                status=404,
                referer="https://mail.example.com/inbox/42",
            ),
        ]
    )
    write_live(tmp_path, *lines)
    await ingest(
        db_session, cfg=config(tmp_path, hosts=("site.example",)), now=at("2026-10-09T00:00:00")
    )
    literals: set[str] = set()
    for raw in lines:
        rec = json.loads(raw)
        literals |= {rec["request"]["client_ip"], rec["request"]["remote_ip"]}
        if rec.get("user_agent"):
            literals.add(rec["user_agent"])
    cells = 0
    for name in TRAFFIC_TABLES:
        table = Base.metadata.tables[name]
        text_cols = [c for c in table.columns if isinstance(c.type, String | Text)]
        for row in (await db_session.execute(select(*text_cols))).all() if text_cols else []:
            for value in row:
                if value is None:
                    continue
                cells += 1
                assert not IP_RE.search(value), f"{name}: {value!r}"
                assert value not in literals, f"{name}: {value!r}"
    assert cells > 100, "the scan must have walked real cells"


async def test_export_carries_no_traffic_tables(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(tmp_path / "log", line("2026-10-05T01:00:00"))
    await ingest(db_session, cfg=config(tmp_path / "log"), now=at("2026-10-09T00:00:00"))
    out = tmp_path / "export"
    await write_export(db_session, out, caller_role=CLI_OPERATOR)
    blob = "\n".join(p.read_text(errors="ignore") for p in out.rglob("*") if p.is_file())
    assert blob, "the export must have produced files"
    assert "traffic_" not in blob
    source = (BACKEND / "core" / "portability" / "export.py").read_text()
    assert source.count("traffic_") >= 1, "the omission comment names the tables (O-12)"
