"""A statement body → its CSV, rendered ONCE at close and stored (BACKLOG-0265 S5, §2.8).

RFC 4180 via stdlib `csv`: CRLF line endings, UTF-8, no BOM, one long table a spreadsheet can
pivot. The stored text is what every download returns, byte for byte (AC-3); nothing here runs on
a download.

FORMULA INJECTION (Orly M-5 / O-8). Paths and referrers are attacker-written: a request for
`/=HYPERLINK("http://evil","click")` lands in the 404 ledger, and Excel or Sheets would execute it
when the owner opens the file. Every TEXT cell beginning with `= + - @ TAB CR` is prefixed with
`'`. Numbers are written from numeric types, never from strings, so a negative change stays a
number rather than turning into an escaped string.
"""

from __future__ import annotations

import csv
import io
from typing import Any

HEADER = ("section", "class_id", "family", "path", "this_month", "last_month", "change_pct", "note")
SECTIONS = (
    "coverage",
    "total",
    "class",
    "uniques",
    "beacon",
    "top_page",
    "answer_fetch",
    "crawl_gap",
    "broken_404",
    "adjustment",
    "methodology",
)
_FORMULA_LEADS = ("=", "+", "-", "@", "\t", "\r")

Cell = str | int | float | None


def escape_text(value: str) -> str:
    return "'" + value if value.startswith(_FORMULA_LEADS) else value


def _cell(value: Cell) -> str | int | float:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int | float):
        return value
    return escape_text(value)


def _row(section: str, **kw: Cell) -> tuple[Cell, ...]:
    return (
        section,
        kw.get("class_id"),
        kw.get("family"),
        kw.get("path"),
        kw.get("this_month"),
        kw.get("last_month"),
        kw.get("change_pct"),
        kw.get("note"),
    )


def statement_rows(body: dict[str, Any]) -> list[tuple[Cell, ...]]:
    """Rows in SECTIONS order, sorted within each section: deterministic output."""
    cov = body["coverage"]
    rows: list[tuple[Cell, ...]] = [
        _row(
            "coverage",
            this_month=cov["gap_hours"],
            note=(
                f"first_line={cov['first_line'] or ''};last_line={cov['last_line'] or ''};"
                f"complete={'true' if cov['complete'] else 'false'};timezone={body['timezone']}"
            ),
        ),
        _row("total", this_month=body["total_requests"]),
    ]
    rows += [
        _row(
            "class",
            class_id=t["class_id"],
            this_month=t["this_month"],
            last_month=t["last_month"],
            change_pct=t["change_pct"],
            note=t["label"],
        )
        for t in body["totals"]
    ]
    u = body["uniques"]
    rows.append(
        _row(
            "uniques",
            this_month=u["people_visitor_days"],
            note=f"visitor-days;floor={'true' if u['floor'] else 'false'};gap_days={u['gap_days']}",
        )
    )
    rows.append(
        _row("beacon", this_month=body["beacon_pageviews"], note="browser (consented beacon)")
    )
    rows += [
        _row("top_page", path=p["path"], this_month=p["count"])
        for p in sorted(body["top_pages"], key=lambda p: (-p["count"], p["path"]))
    ]
    rows += [
        _row(
            "answer_fetch",
            family=a["family"],
            path=a["path"],
            this_month=a["count"],
            note=f"{a['column']};{a['purpose']}",
        )
        for a in sorted(
            body["top_answer_fetched"], key=lambda a: (-a["count"], a["path"], a["family"])
        )
    ]
    rows += [
        _row("crawl_gap", path=g["path"], note=";".join(g["columns_missing"]))
        for g in sorted(body["crawl_gaps"], key=lambda g: g["path"])
    ]
    rows += [
        _row("broken_404", path=b["path"], this_month=b["count"], note=b["top_referrer"] or "")
        for b in sorted(body["broken"], key=lambda b: (-b["count"], b["path"]))
    ]
    rows += [
        _row(
            "adjustment",
            class_id=a["class_id"],
            this_month=a["delta"],
            note=f"{a['month']}:{a['taxonomy_from']}->{a['taxonomy_to']}",
        )
        for a in sorted(body["adjustments"], key=lambda a: (a["month"], a["class_id"]))
    ]
    rows += [_row("methodology", note=m) for m in body["methodology"]]
    return rows


def render_csv(body: dict[str, Any]) -> tuple[str, int]:
    """The CSV text and its data-row count."""
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\r\n", quoting=csv.QUOTE_MINIMAL)
    writer.writerow(HEADER)
    rows = statement_rows(body)
    for row in rows:
        writer.writerow([_cell(c) for c in row])
    return out.getvalue(), len(rows)
