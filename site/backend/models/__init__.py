"""SQLAlchemy declarative Base + model surface.

Every model in `templates/backend/models/` inherits from `Base` so Alembic's
autogenerate sees the full schema in one place. The `target_metadata` line
in `migrations/env.py` references `Base.metadata`.

S1-04 left this module empty (no models existed yet). S2-CMS-01 introduces
the first model — `Page` — and lights up the autogenerate path.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import DeclarativeBase


@compiles(UUID, "sqlite")
def _uuid_as_text_on_sqlite(type_: UUID[Any], compiler: Any, **kw: Any) -> str:
    """Declare UUID columns `CHAR(32)` on SQLite, so they get TEXT affinity (BACKLOG-0426).

    What this defends against: SQLAlchemy stores a UUID on SQLite as its 32-char hex, but it
    declared the column `UUID`, and SQLite gives a type name it does not know NUMERIC affinity.
    NUMERIC affinity converts any text that parses as a number: a uuid4 hex that is all digits,
    or digits with one `e` (a float literal), is stored as REAL (`1.2e+31`, `inf`), and reading
    it back fails with `'float' object has no attribute 'replace'`. About 1 uuid4 in 700,000;
    it red-flagged the gate once. `CHAR(32)` keeps the hex as text, byte for byte. Postgres is
    untouched: this compiles only for the sqlite dialect, and Postgres has a native uuid type.
    """
    return "CHAR(32)"


class Base(DeclarativeBase):
    """Project-wide declarative base. All ORM models inherit from this.

    Why DeclarativeBase (the SQLAlchemy 2.0 form) instead of `declarative_base()`
    (the 1.x form): 2.0's class-based form gives us a real type hierarchy, plays
    nicely with `Mapped[...]` annotations, and is the future-supported path. ADR-0001
    pinned `sqlalchemy[asyncio]>=2.0` precisely so we could use this idiom from
    day one.
    """


# Re-export models so `from models import Page, Base` works in routers/services
# without coupling them to the file layout. Adding a new model = one import here.
# Every import below is E402 on purpose: each model subclasses `Base`, defined above.
from models.alterations import ALTERATION_SCOPES, Alteration  # noqa: E402 — needs Base first
from models.analytics_event import AnalyticsEvent  # noqa: E402 — needs Base first
from models.audit_log import AuditLog  # noqa: E402 — needs Base first
from models.feed_review_submission import FeedReviewSubmission  # noqa: E402 — needs Base first
from models.media import Media, page_media  # noqa: E402 — needs Base first
from models.pages import Page  # noqa: E402 — needs Base first
from models.password_resets import PasswordReset  # noqa: E402 — needs Base first
from models.redirects import Redirect  # noqa: E402 — needs Base first
from models.site_documents import SiteDocument  # noqa: E402 — needs Base first
from models.site_settings import SiteSettings  # noqa: E402 — needs Base first
from models.tags import Tag, page_tags  # noqa: E402 — needs Base first
from models.traffic import (  # noqa: E402 — needs Base first
    TrafficBrokenReferrer,
    TrafficCursor,
    TrafficDaily,
    TrafficHourly,
    TrafficStatement,
)
from models.user_sessions import UserSession  # noqa: E402 — needs Base first
from models.users import User  # noqa: E402 — needs Base first

# --- BEGIN generated module registration (scaffold-owned; do not hand-edit) ---
# isort: split
from modules.ecom.backend import models as _ecom_module_models  # noqa: F401,E402
from modules.email.backend import models as _email_module_models  # noqa: F401,E402
from modules.providers.backend import models as _providers_module_models  # noqa: F401,E402

# --- END generated module registration ---

# Explicit re-export surface (satisfies mypy's no_implicit_reexport): downstream
# `from models import Page, Tag, page_tags` is a supported import, not an accident.
__all__ = [
    "ALTERATION_SCOPES",
    "Alteration",
    "AnalyticsEvent",
    "AuditLog",
    "FeedReviewSubmission",
    "Base",
    "Media",
    "Page",
    "PasswordReset",
    "Redirect",
    "SiteDocument",
    "SiteSettings",
    "Tag",
    "TrafficBrokenReferrer",
    "TrafficCursor",
    "TrafficDaily",
    "TrafficHourly",
    "TrafficStatement",
    "User",
    "UserSession",
    "page_media",
    "page_tags",
]
