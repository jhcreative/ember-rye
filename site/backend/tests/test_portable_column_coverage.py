"""The exporter enumerates by hand; this counts. BACKLOG-0048 + BACKLOG-0067 item 4.

WHAT THESE DEFEND AGAINST, and why the defect they catch is expensive out of proportion to
its size: `core/portability/export.py` names every column and every byte-carrying key by hand.
That is the RIGHT design — `password_hash` is deliberately exported so a rebuilt site keeps its
logins, `JWT_SECRET` is deliberately unreachable — and a hand-written allowlist is the only way
to say that. What it cannot do is notice when the schema grows underneath it.

It grew twice, and both times nothing failed:

  BACKLOG-0048  `site_timezone` was added to `site_settings` three weeks after the exporter was
                written. A rebuild dropped it and re-timed every event to UTC — a 7pm Pacific
                class rendering as 2am, on the page and in its `Event.startDate` JSON-LD.
  BACKLOG-0067  the icon columns exported their storage KEY and not their FILE, so a rebuilt
                site linked an icon it could not serve: 404 on every page, in every tab, in
                every bookmark the client already had.

Both were invisible to every existing check, and one of those checks is the strongest proof
this codebase owns: `compare_exports.py` deep-equals two exports field by field and reported
`identical` on a rebuild that lost the timezone — because the column was absent from BOTH
sides. A check that cannot fail is worse than no check, because it is read as evidence.

So these tests do not assert the CURRENT lists are correct. They assert the lists and the
SCHEMA agree, which is a claim that keeps being true as the schema moves. The deliberate
omissions are enumerated below with the reason each one is deliberate; adding a column to a
portable model without deciding about it fails here, which is the entire point.
"""

from __future__ import annotations

import pytest

from core.portability.export import (
    DOCUMENT_COLUMNS,
    MEDIA_COLUMNS,
    PAGE_COLUMNS,
    REDIRECT_COLUMNS,
    REVIEW_SUBMISSION_COLUMNS,
    SITE_ASSET_KEY_COLUMNS,
    SITE_SETTINGS_COLUMNS,
    TAG_COLUMNS,
    USER_COLUMNS,
)
from models import Base
from models.feed_review_submission import FeedReviewSubmission
from models.media import Media
from models.pages import Page
from models.redirects import Redirect
from models.site_documents import SiteDocument
from models.site_settings import SiteSettings
from models.tags import Tag
from models.users import User

# Every portable model, its exporter list, and the columns deliberately left out of it.
#
# A name in the third element is a DECISION, not a waiver: it says someone looked at this
# column and concluded a rebuilt site is more correct without it. Anything not listed here and
# not in the exporter list is an oversight by definition — which is what BACKLOG-0048 was.
PORTABLE_TABLES = [
    (
        "pages",
        Page,
        PAGE_COLUMNS,
        {
            # A derived tsvector, regenerated on import from the content it indexes. Carrying
            # it would ship a stale index alongside fresh text.
            "search_vector",
        },
    ),
    ("media", Media, MEDIA_COLUMNS, set()),
    ("tags", Tag, TAG_COLUMNS, set()),
    ("redirects", Redirect, REDIRECT_COLUMNS, set()),
    (
        "users",
        User,
        USER_COLUMNS,
        set(),
    ),
    ("site_settings", SiteSettings, SITE_SETTINGS_COLUMNS, set()),
    # BACKLOG-0182 — the review inbox travels whole; nothing deliberate is left behind.
    ("feed_review_submissions", FeedReviewSubmission, REVIEW_SUBMISSION_COLUMNS, set()),
    # BACKLOG-0155 — a site document travels whole; its bytes ride under `documents/`.
    ("site_documents", SiteDocument, DOCUMENT_COLUMNS, set()),
]


# `type[Base]`, not a bare `type`. A bare `type` genuinely has no `__table__` — mypy was
# right, and this file has simply never been type-checked green: it landed 2026-08-11, three
# days AFTER the last recorded clean run (BACKLOG-0083). Every value passed here is a
# DeclarativeBase subclass, so saying so is both honest and what makes `__table__` resolve.
def _model_columns(model: type[Base]) -> set[str]:
    return {c.name for c in model.__table__.columns}


@pytest.mark.parametrize(
    ("table", "model", "exported", "deliberate"),
    PORTABLE_TABLES,
    ids=[t[0] for t in PORTABLE_TABLES],
)
def test_every_model_column_is_exported_or_deliberately_omitted(
    table: str, model: type[Base], exported: list[str], deliberate: set[str]
) -> None:
    """BACKLOG-0048's generalisation. A column on a portable model is exported, or it is named
    above as a decision. There is no third state — and 'nobody noticed' was the third state."""
    missing = _model_columns(model) - set(exported) - deliberate
    assert not missing, (
        f"{table} has column(s) {sorted(missing)} on the model and in neither the exporter's "
        f"list nor its deliberate-omission set. A rebuild will silently drop them. Either add "
        f"them to the exporter list, or add them to PORTABLE_TABLES' omission set WITH the "
        f"reason a rebuilt site is more correct without them (BACKLOG-0048)."
    )


@pytest.mark.parametrize(
    ("table", "model", "exported", "deliberate"),
    PORTABLE_TABLES,
    ids=[t[0] for t in PORTABLE_TABLES],
)
def test_exporter_lists_no_column_the_model_lost(
    table: str, model: type[Base], exported: list[str], deliberate: set[str]
) -> None:
    """The other direction, and it is not symmetry for its own sake: a list naming a column the
    model no longer has fails at RUNTIME, inside an export, on a client's live site — which is
    the worst place to find out. Here it is a red test."""
    stale = set(exported) - _model_columns(model)
    assert not stale, (
        f"{table}'s exporter list names {sorted(stale)}, which the model no longer has. "
        f"`canon_row` would raise mid-export on a live site."
    )


def test_every_storage_key_column_has_its_bytes_carried() -> None:
    """BACKLOG-0067 item 4, one layer below the column tests above.

    Those ask *is every column exported*. This asks *is every referenced FILE exported* — the
    question that had no checker when the icon columns shipped their filenames and left the
    files behind.

    `SITE_ASSET_KEY_COLUMNS` drives the byte-copy loop in `write_export`. The failure this
    prevents is a column that holds a storage key, is exported (so it passes every test above),
    and is absent from that list — producing exactly BACKLOG-0067: a rebuilt instance that
    names an asset it cannot serve. A dangling pointer, which is worse than a NULL, because a
    NULL renders a fallback.

    The heuristic is the naming convention the storage layer already follows. It is deliberately
    NAIVE and will over-match rather than under-match: a new key-bearing column named outside
    the convention still escapes, and the honest answer is that no static check catches that —
    but the convention has held for every key column shipped so far, and over-matching fails
    loudly at review rather than quietly at a client's cutover.
    """
    key_like = {
        c
        for c in _model_columns(SiteSettings)
        if c.endswith(("_ico", "_svg", "_png", "_mark"))
        or c.startswith("logo_")
        and c not in {"logo_alt", "logo_source_width", "logo_source_height"}
    }
    # `icon_mark_mime` is a content type, not a key — it describes the bytes rather than
    # locating them.
    key_like -= {"icon_mark_mime"}

    uncarried = key_like - set(SITE_ASSET_KEY_COLUMNS)
    assert not uncarried, (
        f"site_settings column(s) {sorted(uncarried)} look like storage keys and are not in "
        f"SITE_ASSET_KEY_COLUMNS, so the export would carry the NAME and not the FILE. A "
        f"rebuilt site would link an asset it cannot serve (BACKLOG-0067)."
    )
    # And the reverse: a key column that is carried but NOT exported would ship bytes nothing
    # references — dead weight in every export, forever.
    for column in SITE_ASSET_KEY_COLUMNS:
        assert column in SITE_SETTINGS_COLUMNS, (
            f"{column} has its bytes carried but is not in SITE_SETTINGS_COLUMNS, so the "
            f"export ships a file no row points at."
        )


def test_site_timezone_specifically_travels() -> None:
    """BACKLOG-0048 itself, kept as its own named test rather than folded into the coverage
    parametrisation above.

    The generalisation would have caught it — but a regression here should say what BROKE, not
    just that a set difference is non-empty, because the symptom (`site_timezone` absent) and
    the consequence (every event on the site renders in the wrong timezone) are separated by
    three files and a JSON-LD block.
    """
    assert "site_timezone" in SITE_SETTINGS_COLUMNS, (
        "site_timezone is not exported. A rebuild will re-time every event to UTC — silently, "
        "and `compare_exports.py` will report `identical` because the column is absent from "
        "both sides of the comparison (BACKLOG-0048)."
    )
