"""Pydantic schemas for the Traffic Ledger endpoints (BACKLOG-0265 S2/S4/S5).

These are the contract's §2.8 models one for one; `docs/api/BACKLOG-0265-traffic-ledger-contract.md`
is the review copy and `openapi.json` / `types.gen.ts` are the authority (DOD-2).

CLOSED BY CONSTRUCTION (Orly O-4). Every model forbids extra fields, and none has a field that could
carry an IP address, a raw user agent or a log line: paths are canonical keys, families are
taxonomy ids, referrers are a same-origin path or a cross-origin origin.

ADDITIVE TO THE CONTRACT (Jony's views §10, "API assumptions"; written into the contract as
C-21). Each has a default, so a client built on the contract's types keeps working:
  SeriesPoint.count            `null` = no server record for that bucket (a gap, drawn as a break
                               with a caption); `0` = covered and empty (D-12, Angela 09-29).
  IngestStatus.behind_hours    how many finished hours are not yet counted ("Catching up on n
                               hours…", D-21). None when unknown.
  TrafficResponse.coverage_start   the first hour the server record covers.
  TrafficResponse.previous_coverage_complete   whether the previous equal period was covered
                               end to end, so a zero previous total on day one reads "—" and
                               only a covered zero reads "new" (Angela 09-29).
  CrawlMatrixResponse.training_columns / answer_columns   which columns have an agent of each
                               kind, so a cell that cannot apply shows "–", not blank (D-29).
  StatementBody.daily          per class, one count per day (None = not covered) (D-41).
  CrawlCell.last_family_label  the latest agent's display name ("PerplexityBot"), beside its id.
  RequestsResponse             the request explorer (S4, D-38): aggregate rows, never a line.
  PathCount.previous_count     a top page's previous-month count (null = not covered) (S5).
  Adjustment.reason            one sentence per restated class (S5). `last_month` stays the previous
                               month AS CLOSED; the page applies adjustments itself (S5).
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Period = Literal["today", "7d", "30d"]
TrafficClass = Literal[
    "ops_checks",
    "scanners",
    "commerce",
    "ai_answer",
    "ai_training",
    "search",
    "seo_tools",
    "other_automation",
    "broken",
    "people_assets",
    "people_pages",
    "unclassified",
]
Purpose = Literal["training", "index", "on_request", "search", "seo", "preview", "other"]
CrawlColumn = Literal[
    "google", "bing", "apple", "openai", "anthropic", "perplexity", "amazon", "other_ai"
]


class _Closed(BaseModel):
    model_config = ConfigDict(extra="forbid")


class IngestStatus(_Closed):
    state: Literal["current", "catching_up", "unavailable"]
    reason: Literal["log_missing", "log_unreadable", "no_data_yet"] | None
    finalized_through: datetime | None
    gap_detected: bool
    taxonomy_version: str
    behind_hours: int | None


class SeriesPoint(_Closed):
    t: datetime = Field(..., description="Bucket start (UTC).")
    count: int | None = Field(
        ..., description="null: no server record covers this bucket (a gap, not a zero)."
    )
    provisional: bool = Field(False, description="True only for Today's open hour (O-7).")


class FamilyTotal(_Closed):
    family: str
    label: str
    purpose: Purpose
    total: int


class ClassSeries(_Closed):
    class_id: TrafficClass
    label: str
    total: int
    previous_total: int
    change_pct: float | None = Field(..., description="None when previous_total is 0.")
    points: list[SeriesPoint]


class BeaconComparison(_Closed):
    server_people_pages: int
    beacon_pageviews: int
    note: str


class Uniques(_Closed):
    people_visitor_days: int
    floor: bool
    gap_days: int


class TrafficResponse(_Closed):
    period: Period
    bucket: Literal["hour", "day"]
    start: datetime
    end: datetime
    timezone: str
    source: Literal["server_log"] = "server_log"
    total_requests: int
    classes: list[ClassSeries]
    families: list[FamilyTotal] | None
    overflow_requests: int
    uniques: Uniques
    beacon: BeaconComparison
    ingest: IngestStatus
    coverage_start: datetime | None
    previous_coverage_complete: bool


class CrawlCell(_Closed):
    column: CrawlColumn
    fetches: int
    last_fetch: datetime | None
    last_family: str | None
    last_family_label: str | None
    last_purpose: Purpose | None
    last_status: int | None
    non_200: bool


class CrawlRow(_Closed):
    path: str
    human_views: int
    cells: list[CrawlCell]


class CrawlMatrixResponse(_Closed):
    period: Period
    view: Literal["all", "training", "answer"]
    columns: list[CrawlColumn]
    rows: list[CrawlRow]
    total_rows: int
    unlisted_fetched_paths: int
    ingest: IngestStatus
    training_columns: list[CrawlColumn]
    answer_columns: list[CrawlColumn]


class RequestRow(_Closed):
    """One aggregate row of the explorer: never a log line, an address or a user agent (O-4)."""

    path: str
    class_id: TrafficClass
    family: str | None = Field(..., description="Taxonomy family id; null when none claimed it.")
    family_label: str | None
    status: int
    host: str
    count: int


class RequestsResponse(_Closed):
    period: Period
    rows: list[RequestRow] = Field(..., description="Count desc; at most 500 rows.")
    total_rows: int
    truncated: bool
    ingest: IngestStatus


class BrokenRow(_Closed):
    path: str
    count: int
    top_referrer: str | None
    referrer_kind: Literal["internal", "external"] | None
    first_seen: datetime
    last_seen: datetime
    redirect_exists: bool


class ScannerPattern(_Closed):
    rule_id: str
    label: str
    count: int


class NotFoundResponse(_Closed):
    period: Period
    broken: list[BrokenRow]
    broken_total: int
    scanners_held_total: int
    scanner_top: list[ScannerPattern]
    ingest: IngestStatus


class StatementSummary(_Closed):
    month: str
    closed_at: datetime
    taxonomy_version: str
    total_requests: int
    people_pages: int
    answer_fetches: int
    broken_404s: int
    coverage_complete: bool
    csv_url: str


class StatementListResponse(_Closed):
    statements: list[StatementSummary]
    open_month: str


class Coverage(_Closed):
    first_line: datetime | None
    last_line: datetime | None
    gap_hours: int
    complete: bool


class StatementClassLine(_Closed):
    class_id: TrafficClass
    label: str
    this_month: int
    last_month: int | None
    change_pct: float | None


class PathCount(_Closed):
    path: str
    count: int
    previous_count: int | None = Field(
        None, description="The previous month's count; null when the record did not cover it."
    )


class AnswerFetch(_Closed):
    path: str
    column: CrawlColumn
    family: str
    purpose: Purpose
    count: int


class CrawlGap(_Closed):
    path: str
    columns_missing: list[CrawlColumn]


class Adjustment(_Closed):
    month: str
    taxonomy_from: str
    taxonomy_to: str
    class_id: TrafficClass
    delta: int
    reason: str = Field(..., description="One sentence: what was restated and why.")


class ClassDaily(_Closed):
    class_id: TrafficClass
    counts: list[int | None]


class StatementBody(_Closed):
    month: str
    period_start: datetime
    period_end: datetime
    timezone: str
    closed_at: datetime
    taxonomy_version: str
    coverage: Coverage
    total_requests: int
    totals: list[StatementClassLine]
    uniques: Uniques
    people_visitors_daily_avg: float
    beacon_pageviews: int
    top_pages: list[PathCount]
    top_answer_fetched: list[AnswerFetch]
    crawl_gaps: list[CrawlGap]
    broken: list[BrokenRow]
    adjustments: list[Adjustment]
    methodology: list[str]
    daily: list[ClassDaily] | None = None
