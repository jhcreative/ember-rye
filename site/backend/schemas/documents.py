"""Site documents (BACKLOG-0155) — API shapes."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict


class SiteDocumentRead(BaseModel):
    """One document as the workbench lists it. `url` is the site-relative address a page
    links to; it is derived from `name`, so it is identical before and after a rebuild."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    title: str | None
    url: str
    size_bytes: int
    created_at: datetime


class SiteDocumentReferrer(BaseModel):
    """A page whose content links a document — why a delete was refused, and where to go."""

    label: str
    href: str
