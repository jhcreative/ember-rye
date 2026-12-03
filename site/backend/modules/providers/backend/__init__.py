"""Providers module — backend package (ADR-0029, MOD-01).

Vendored into an instance at `app/modules/providers/backend/` by the scaffold on
`--module providers`. Its imports (`from models import Base`, `from core.auth
import require_editor`, `from core.errors import AppError`) resolve against the
instance's `app/` root exactly like core routers do — the module is first-class
application code once vendored, not a plugin loaded at runtime.

All ORM tables are prefixed `mod_providers_` (module namespace isolation); the
module owns its own Alembic migration chain under `backend/migrations/` and adds
NO columns to core tables. See ADR-0029 §2 and docs/api/MOD-01-providers-contract.md.
"""
