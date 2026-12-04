"""Read a canonical export back into a freshly scaffolded instance (ADR-0053, Path P).

The counterpart to `core.portability.export`, and the half that makes the export mean
anything: an export nobody can import is unproven by this team's own standard.

    docker compose exec -T backend python -m core.portability.importer --from /tmp/export
    docker compose exec -T backend python -m core.portability.importer --from /tmp/export --replace

THE ONE RULE THIS MODULE IS BUILT AROUND: **every refusal happens before any write.**
`verify_importable()` runs the whole gauntlet against the export and the target database
and raises with a complete list of reasons; `apply_import()` is only reached once nothing
objected. A partial import that reported success is the failure mode Path P exists to
prevent (PQ-5, PP-8), and "we checked as we went" is how you get one.

Unknown block types are REFUSED, never dropped. The check reuses the product's own
`TypeAdapter(PageBlock)` rather than a list of type names kept in this file: a
hand-maintained list drifts the first time someone adds a block type, and it drifts
silently, in the direction of discarding a client's content.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import json
import re
import sys
import uuid
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.alteration_apply import stamp_applied_alterations
from core.audit import record_event
from core.db import async_session_factory
from core.documents import PDF_CONTENT_TYPE, STORAGE_KEY_RE, is_pdf, is_valid_name
from core.hero_warm import start_import_warm
from core.images import sniff_image
from core.media_meta import MEDIA_TEXT_MAX, media_text_problem
from core.modules import INSTALLED_MODULES
from core.portability.canonical import EXPORT_SCHEMA_VERSION, decanon_page, decanon_row
from core.portability.data_steps import run_data_steps
from core.portability.dev_host import normalize_dev_host_media
from core.portability.export import SITE_ASSET_KEY_COLUMNS, report_accounts_without_password
from core.portability.import_records import (
    clean_wordmark,
    import_review_submissions,
    merge_audit_log,
)
from core.portability.modules import module_clearers, module_importers
from core.portability.mounts import _module_page_count, check_single_mounts
from core.storage import get_storage
from models.alterations import Alteration
from models.feed_review_submission import FeedReviewSubmission
from models.media import Media, page_media
from models.pages import Page
from models.redirects import Redirect
from models.site_documents import SiteDocument
from models.site_settings import SiteSettings
from models.tags import Tag, page_tags
from models.users import User
from schemas.blocks import PageBlock

_block_adapter: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)

# What the upload path produces: `media/<slug>-<uuid>.<ext>` or `media/<uuid>.<ext>`.
# Anchored, no separators beyond the single leading `media/`, so `..` cannot appear.
_SAFE_STORAGE_KEY = re.compile(r"media/[A-Za-z0-9][A-Za-z0-9._-]*")
# The site-asset prefix (`routers/site_settings.py:_ICON_PREFIX`). Same anchoring and same
# charset as media's: a storage key becomes a filesystem path, and a key carrying `..` or a
# separator would escape MEDIA_ROOT. LocalStorage refuses that too, but at WRITE time —
# after rows are in the database. This module's rule is that every refusal precedes every
# write, so the shape is checked here as well.
_SAFE_SITE_KEY = re.compile(r"site/[A-Za-z0-9][A-Za-z0-9._-]*")


class ImportRefused(Exception):
    """Refusal, carrying every reason at once.

    One reason at a time turns an import into a guessing game: fix, re-run, discover the
    next one. The operator gets the whole list on the first attempt.
    """

    def __init__(self, reasons: list[str]) -> None:
        self.reasons = reasons
        super().__init__(f"{len(reasons)} reason(s) to refuse this import")


def read_export(src: Path) -> dict[str, Any]:
    """Load `export.json` from an export directory."""
    manifest = src / "export.json"
    if not manifest.is_file():
        raise ImportRefused([f"no export.json in {src}"])
    loaded: dict[str, Any] = json.loads(manifest.read_text())
    return loaded


# --- refusals ---------------------------------------------------------------


def _check_schema_version(export: dict[str, Any], reasons: list[str]) -> None:
    """AC-9. An export from the future is refused rather than guessed at."""
    version = export.get("schema_version")
    if version is None:
        reasons.append("export.json has no schema_version — refusing to guess its shape.")
        return
    if version > EXPORT_SCHEMA_VERSION:
        reasons.append(
            f"export schema_version {version} is newer than this Tailor understands "
            f"({EXPORT_SCHEMA_VERSION}). Rebuild on a newer Tailor, or export again from "
            f"an older one."
        )
    # version < EXPORT_SCHEMA_VERSION would map forward here. Only v1 exists, so there is
    # nothing to map yet — and an empty `if` is more honest than pretending otherwise.


def _check_block_types(export: dict[str, Any], reasons: list[str]) -> None:
    """AC-1. Refuse on any block this Tailor cannot represent — never drop it.

    Validated through the product's own discriminated union, so a block type added to
    the product is understood here with no change to this file.
    """
    for page in export["content"].get("pages") or []:
        blocks = page.get("blocks")
        if not blocks:
            continue
        for index, block in enumerate(blocks):
            if not isinstance(block, dict):
                reasons.append(f"page '{page.get('slug')}' block {index} is not an object")
                continue
            try:
                _block_adapter.validate_python(block)
            except ValidationError:
                # The type is what the operator can act on. A full pydantic traceback per
                # block would bury the one fact that matters in a wall of text.
                reasons.append(
                    f"page '{page.get('slug')}' block {index} has type "
                    f"'{block.get('type')}' which this Tailor cannot represent"
                )


def _check_media(
    export: dict[str, Any], src: Path, allow_missing: bool, reasons: list[str]
) -> None:
    """AC-3 / AC-5. Bytes must be present and must hash to the name they arrived under."""
    missing_at_export = export.get("media_missing_bytes") or []
    if missing_at_export and not allow_missing:
        reasons.append(
            f"the export records {len(missing_at_export)} media row(s) whose bytes were "
            f"already gone at export time: {', '.join(missing_at_export[:5])}"
            f"{' …' if len(missing_at_export) > 5 else ''}. "
            f"Pass --allow-missing-media to import anyway and accept broken images."
        )

    for row in export["content"].get("media") or []:
        digest = row.get("sha256")
        if not digest:
            if not allow_missing:
                reasons.append(f"media '{row.get('filename')}' has no sha256 in the export")
            continue
        blob = src / "media" / digest
        if not blob.is_file():
            reasons.append(f"media '{row.get('filename')}' is missing its bytes at media/{digest}")
            continue
        data = blob.read_bytes()
        actual = hashlib.sha256(data).hexdigest()
        if actual != digest:
            reasons.append(
                f"media '{row.get('filename')}' is corrupt: media/{digest} hashes to {actual}"
            )
            continue

        # SNIFF THE BYTES. Do not believe the export's `content_type`.
        #
        # `routers/media.py` deliberately never trusts an uploader's declared type — it
        # calls `sniff_image` and refuses anything unrecognised. The served response then
        # uses the stored `content_type` as its `media_type`. So a `content_type` that
        # reached the database WITHOUT being sniffed is served back verbatim, and
        # `X-Content-Type-Options: nosniff` does not help: nosniff stops a browser
        # sniffing AWAY from a declared type, and the declared type would be the attack.
        #
        # An export is a file that travels between machines by design — that is the whole
        # point of Path P — so its rows are attacker-influenced input in a way an upload
        # is not. Importing one without sniffing re-introduces exactly the trust the
        # upload path refuses. A crafted export with `content_type: text/html` over HTML
        # bytes is stored XSS, same-origin, on the rebuilt site.
        sniffed = sniff_image(data)
        if sniffed is None:
            reasons.append(
                f"media '{row.get('filename')}' is not a recognised image. The export "
                f"declares '{row.get('content_type')}'; the bytes say otherwise."
            )
            continue
        if sniffed[0] != row.get("content_type"):
            reasons.append(
                f"media '{row.get('filename')}' declares content_type "
                f"'{row.get('content_type')}' but its bytes are '{sniffed[0]}'."
            )

        # `storage_key` becomes a filesystem path. `LocalStorage._resolve` refuses one
        # that escapes MEDIA_ROOT — but it refuses at WRITE time, which is after the
        # database rows have been added. Checking here keeps the module's one rule true:
        # every refusal happens before any write.
        # BACKLOG-0251/0342 — the library's words are author text from another machine: each a
        # string within its bound or absent, checked here so the database's CHECKs never have
        # to refuse one mid-write (every refusal happens before any write).
        for field in MEDIA_TEXT_MAX:
            if problem := media_text_problem(field, row.get(field)):
                reasons.append(f"media {row.get('filename')!r}: {field} {problem}")

        key = row.get("storage_key") or ""
        if not _SAFE_STORAGE_KEY.fullmatch(key):
            reasons.append(
                f"media '{row.get('filename')}' has an unsafe storage_key {key!r} — "
                f"expected media/<name>.<ext> with no path traversal."
            )


def _check_site_assets(
    export: dict[str, Any], src: Path, allow_missing: bool, reasons: list[str]
) -> None:
    """BACKLOG-0067. Every site-asset key named in site_settings must arrive with its bytes.

    The failure this refuses is specifically a DANGLING POINTER: before 0.9.12 the export
    carried these columns' values and none of their files, so the import happily wrote a
    `favicon_ico` naming a file that did not exist and the rebuilt site served 404 to every
    visitor. Refusing here is the difference between a rebuild that stops and a rebuild that
    looks finished and is visibly broken.

    An export taken BEFORE 0.9.12 has no `site_assets` map at all. That is not corruption and
    must not refuse on its own — it is an older export, and `_check_schema_version` owns
    version policy. It is reported through the same reason list only when it would actually
    strand a key, which is what `--allow-missing-media` then covers.
    """
    settings = (export.get("content") or {}).get("site_settings") or {}
    assets = export.get("site_assets") or {}

    missing_at_export = export.get("site_assets_missing_bytes") or []
    if missing_at_export and not allow_missing:
        reasons.append(
            f"the export records {len(missing_at_export)} site asset(s) whose bytes were "
            f"already gone at export time: {', '.join(missing_at_export)}. "
            f"Pass --allow-missing-media to import anyway and accept a broken icon."
        )

    for column in SITE_ASSET_KEY_COLUMNS:
        key = settings.get(column)
        if not key:
            continue
        if not _SAFE_SITE_KEY.fullmatch(key):
            reasons.append(
                f"site_settings.{column} has an unsafe storage key {key!r} — "
                f"expected site/<name>.<ext> with no path traversal."
            )
            continue
        digest = assets.get(key)
        if not digest:
            if not allow_missing:
                reasons.append(
                    f"site_settings.{column} names {key} and the export carries no bytes "
                    f"for it. Importing would produce a site that links an icon it cannot "
                    f"serve. Pass --allow-missing-media to accept that."
                )
            continue
        blob = src / "site" / digest
        if not blob.is_file():
            reasons.append(f"site asset {column} is missing its bytes at site/{digest}")
            continue
        actual = hashlib.sha256(blob.read_bytes()).hexdigest()
        if actual != digest:
            reasons.append(f"site asset {column} is corrupt: site/{digest} hashes to {actual}")


def _check_site_documents(
    export: dict[str, Any], src: Path, allow_missing: bool, reasons: list[str]
) -> None:
    """BACKLOG-0155. Every document row arrives with its bytes, and every rule the upload
    route enforces is enforced again here.

    An export is input that travels between machines and its rows never pass through
    `routers/documents.py`, so the name, the key and the type are re-checked, and the BYTES
    are sniffed (the media path's rule): a crafted row declaring a PDF over HTML bytes would
    otherwise be served same-origin. An export from before 0155 has no `site_documents` key
    at all and passes — it is older, not broken.
    """
    missing_at_export = export.get("site_documents_missing_bytes") or []
    if missing_at_export and not allow_missing:
        reasons.append(
            f"the export records {len(missing_at_export)} site document(s) whose bytes were "
            f"already gone at export time: {', '.join(missing_at_export)}. Pass "
            f"--allow-missing-media to import anyway and accept a broken download link."
        )
    for row in export["content"].get("site_documents") or []:
        name = str(row.get("name") or "")
        if not is_valid_name(name):
            reasons.append(f"site document name {name!r} is not a valid address slug.")
            continue
        if not STORAGE_KEY_RE.fullmatch(str(row.get("storage_key") or "")):
            reasons.append(
                f"site document '{name}' has an unsafe storage key {row.get('storage_key')!r} "
                f"— expected documents/<uuid>.pdf."
            )
            continue
        if row.get("content_type") != PDF_CONTENT_TYPE:
            reasons.append(
                f"site document '{name}' declares {row.get('content_type')!r}; only "
                f"{PDF_CONTENT_TYPE} is accepted."
            )
            continue
        digest = row.get("sha256")
        if not digest:
            if not allow_missing:
                reasons.append(f"site document '{name}' has no sha256 in the export")
            continue
        blob = src / "documents" / str(digest)
        if not blob.is_file():
            reasons.append(f"site document '{name}' is missing its bytes at documents/{digest}")
            continue
        data = blob.read_bytes()
        actual = hashlib.sha256(data).hexdigest()
        if actual != digest:
            reasons.append(
                f"site document '{name}' is corrupt: documents/{digest} hashes to {actual}"
            )
            continue
        if not is_pdf(data):
            reasons.append(
                f"site document '{name}' is declared a PDF and its bytes are not one."
            )


def _module_row_count(block: Any) -> int:
    """How many rows a module's export block actually carries.

    A marker block (`absent` / `none-owned`) carries none by definition. Anything else is
    a mapping of table name → rows.
    """
    if not isinstance(block, dict) or "__exporter__" in block:
        return 0
    return sum(len(v) for v in block.values() if isinstance(v, list))


# How one module resolved between the export and this instance. PORT-07.
#
# The point of naming these is that "no rows arrived" has FIVE causes and only some of them
# are faults. Before PORT-07 the importer could tell three apart and collapsed the rest into
# one unconditional refusal, which is what made a module UPGRADE impossible.
MODULE_CARRIED = "carried"  # the export had a block for it — rows, or a `none-owned` marker
MODULE_NEW = "new"  # installed here, the source never had it → arrives empty. An UPGRADE.
MODULE_ABSENT = "absent"  # the source HAD it and wrote no exporter → content silently lost
MODULE_INCOMPLETE = "incomplete"  # the source DECLARED it and shipped no block → malformed
MODULE_DROPPED = "dropped"  # the export has it, this instance does not → left behind


def classify_modules(export: dict[str, Any]) -> dict[str, str]:
    """Resolve every module named by either side into exactly one outcome. Pure.

    Used by the refusal path AND by the report, so an operator can never be told one thing
    and shown another. Pure and total so the whole permutation space is unit-testable: eight
    valid module sets means 64 ordered source/target pairs, which costs milliseconds here
    and a cold instance rebuild each anywhere else.

    THE KEY THAT MAKES AN UPGRADE POSSIBLE is `modules_installed` — the source's own list of
    what it had, written into every export since PORT-02 and, until PORT-07, read by nothing.
    Without it, "this instance has `ecom` and the export has no `ecom` block" is ambiguous
    between a legitimate upgrade and a truncated file, and the importer resolved that
    ambiguity by refusing both. With it the two are distinguishable:

        key not in modules_installed  →  the source genuinely never had it     → NEW
        key in modules_installed      →  it said it had it and shipped nothing → INCOMPLETE

    An export with no `modules_installed` at all pre-dates the field and cannot be told
    apart; it is treated as INCOMPLETE, which is the conservative direction.
    """
    modules = export.get("modules") or {}
    declared = export.get("modules_installed")
    known_declared: set[str] | None = set(declared) if isinstance(declared, list) else None

    out: dict[str, str] = {}

    for key in sorted(set(modules) - set(INSTALLED_MODULES)):
        out[key] = MODULE_DROPPED

    for key in sorted(INSTALLED_MODULES):
        block = modules.get(key)
        if block is None:
            # ADR-0068 made `email` always-installed, so EVERY export produced before
            # 2026-08-07 omits it and lands here. That is the commonest NEW there is.
            out[key] = (
                MODULE_INCOMPLETE if known_declared is None or key in known_declared else MODULE_NEW
            )
        elif isinstance(block, dict) and block.get("__exporter__") == "absent":
            out[key] = MODULE_ABSENT
        else:
            out[key] = MODULE_CARRIED

    return out


def _check_modules(
    export: dict[str, Any], allow_absent: bool, allow_dropped: bool, reasons: list[str]
) -> None:
    """Every module mismatch, because they lose data differently — or do not lose any.

    A module the TARGET has and the export does not → either the rebuilt site is missing
    content it should have, or it is a module being ADDED and there was never anything to
    carry. A module the EXPORT has and the target does not → the content is silently left
    behind, and THAT is the one that exits 0 looking successful.

    The dropped check did not exist until PORT-05 went to write down what happens when you
    rebuild on a different config. Rebuilding without `ecom` dropped every sellable, every
    order and every line item, and reported a clean import — the exact shape of failure
    this whole path exists to prevent (PQ-5, PP-8). A config change is a legitimate thing
    to want; doing it without being told what it costs is not.

    PORT-07 added the direction that is NOT a loss. An upgrade — the target carrying a module
    the source never had — was refused unconditionally, consulting none of the three flags, so
    the mechanism that delivers a paid tier upgrade declined to run. It now succeeds and is
    REPORTED (AC-2, AC-7).

    WHY AN UPGRADE TAKES NO FLAG. Every other refusal here describes a judgement about the
    operator's own data — discard it, or proceed knowing content will not arrive. Adding a
    module cannot lose anything: there is no source data to leave behind. A flag would be one
    more thing to get wrong under time pressure during a cutover, in exchange for guarding
    against nothing. The mitigation for a mistyped `--module` is the report, not a gate.
    """
    modules = export.get("modules") or {}
    outcomes = classify_modules(export)

    for key, outcome in sorted(outcomes.items()):
        if outcome == MODULE_DROPPED:
            rows = _module_row_count(modules.get(key))
            mounts, children = _module_page_count(export, key)
            if rows and not allow_dropped:
                reasons.append(
                    f"the export carries {rows} row(s) of '{key}' data, and this instance "
                    f"does NOT have that module installed. Importing would leave it behind, "
                    f"permanently. Scaffold with --module {key}, or pass "
                    f"--allow-dropped-modules to discard it deliberately."
                )
            # The same refusal for a module whose content lives in core pages, which the row
            # count above cannot see (BACKLOG-0036). Separate `if`, not an `elif`: a module
            # could own both, and an operator deserves both numbers in one message.
            if mounts and not allow_dropped:
                reasons.append(
                    f"the export carries {mounts} '{key}' page(s)"
                    + (f" and {children} item(s) beneath them" if children else "")
                    + f", and this instance does NOT have that module installed. They would "
                    f"import and stay PUBLIC, but the pillar would render with no index and "
                    f"the items would be invisible in the editor — a module's items are "
                    f"managed from its console, and there is no console without the module. "
                    f"Scaffold with --module {key}, or pass --allow-dropped-modules to accept "
                    f"that deliberately."
                )
        elif outcome == MODULE_INCOMPLETE:
            # NOT waved through by --allow-absent-modules. That flag says "I know this
            # module's content will not arrive"; this says the export contradicts itself,
            # and no statement about intent makes a truncated file safe to import.
            reasons.append(
                f"the export declares module '{key}' installed on the source instance but "
                f"carries no block for it. The export is incomplete — re-export from the "
                f"source rather than importing a partial one."
            )
        elif outcome == MODULE_ABSENT:
            # `absent` and `none-owned` both mean "no rows in the export", and they are
            # NOT the same fact. `none-owned` is a module declaring it owns no tables —
            # blog, whose posts are core `pages` (ADR-0039) — and is fine forever.
            # `absent` means no exporter was ever written, which is how a shop rebuilds
            # with no products. Refusing both blocks every blog instance; accepting both
            # is the ecom bug reaching a client. Only silence is a refusal.
            if not allow_absent:
                reasons.append(
                    f"module '{key}' is installed here, but the source instance exported no "
                    f"data for it (no exporter). Its content will NOT arrive. Pass "
                    f"--allow-absent-modules to proceed knowing that."
                )

    # A module that ships rows but no `clear_module` would be APPENDED onto whatever the
    # target already holds — the PORT-06 defect. Refused rather than flagged, because the
    # failure is invisible: on providers it collides on a unique key and at least stops,
    # but on a schema without one it simply duplicates every row and reports success.
    # This has no override flag on purpose. Every other refusal here describes a judgement
    # the operator can legitimately make about their own data; this one describes a module
    # that is half-written, and the fix is ten lines in the module, not a flag at the call
    # site (the same posture `module_exporters` takes toward a missing `export_module`).
    clearers = module_clearers()
    for key in sorted(INSTALLED_MODULES):
        block = modules.get(key)
        if not isinstance(block, dict) or block.get("__exporter__") == "absent":
            continue
        has_rows = any(isinstance(v, list) and v for v in block.values())
        if has_rows and key not in clearers:
            reasons.append(
                f"module '{key}' exports rows but implements no clear_module(), so importing "
                f"would ADD them to whatever this instance already holds instead of replacing "
                f"it. Implement clear_module() in modules/{key}/backend/portability.py."
            )


async def _check_target_empty(session: AsyncSession, replace: bool, reasons: list[str]) -> None:
    """AC-8. Never destroy by default."""
    if replace:
        return
    pages = await session.scalar(select(func.count()).select_from(Page))
    media = await session.scalar(select(func.count()).select_from(Media))
    # Documents count too (v0.9.95 cold review): a target holding only a document passed this
    # check, and an export carrying the same name then died on the unique index as a raw
    # IntegrityError instead of this refusal.
    documents = await session.scalar(select(func.count()).select_from(SiteDocument))
    if (pages or 0) or (media or 0) or (documents or 0):
        reasons.append(
            f"the target instance is not empty ({pages} page(s), {media} media row(s), "
            f"{documents} site document(s)). "
            f"Import into a freshly scaffolded instance, or pass --replace to overwrite."
        )


async def verify_importable(
    session: AsyncSession,
    export: dict[str, Any],
    src: Path,
    *,
    replace: bool = False,
    allow_missing_media: bool = False,
    allow_absent_modules: bool = False,
    allow_dropped_modules: bool = False,
) -> None:
    """Run every refusal. Raises `ImportRefused` with all reasons, or returns."""
    reasons: list[str] = []
    if "content" not in export:
        raise ImportRefused(["export.json has no 'content' key — this is not a Tailor export."])

    _check_schema_version(export, reasons)
    _check_block_types(export, reasons)
    _check_media(export, src, allow_missing_media, reasons)
    _check_site_assets(export, src, allow_missing_media, reasons)
    _check_site_documents(export, src, allow_missing_media, reasons)
    _check_modules(export, allow_absent_modules, allow_dropped_modules, reasons)
    check_single_mounts(export, reasons)
    await _check_target_empty(session, replace, reasons)

    if reasons:
        raise ImportRefused(reasons)


# --- the write --------------------------------------------------------------

# Insert order follows the FK graph: a row is written only once everything it points at
# exists. `pages.parent_id` is self-referencing (ON DELETE RESTRICT), which is why pages
# land in two passes rather than one sorted pass — sorting works until someone hands us a
# cycle, and a two-pass insert is correct without needing to trust the input's shape.
_DELETE_ORDER = [page_media, page_tags]
# `Alteration` is in the clear list because --replace means "this instance's content comes
# from the export". A scaffolded target has already seeded its OWN build alterations at first
# boot (ALT-01); leaving them would merge two sites' build records and, worse, leave the
# TARGET's authored_at in place for a key the source also carries — so the ledger would show
# a rebuild as older or newer than it is, on a row the operator never touched.
#
# `SiteSettings` is deliberately NOT here (BACKLOG-0102). Every other model in this list is a
# collection — zero rows is a legitimate, representable state for it. `site_settings` is a
# singleton (`CHECK (id = 1)`): zero rows is not a state the schema is meant to be in, and the
# router lazily fabricates a blank one on the next `GET` if it ever finds none. Deleting it
# here unconditionally, the way the plural tables need to be, meant an export whose own
# `site_settings` was null — for any reason, on any instance upstream in a rebuild chain —
# silently wiped the target's filled-in title/contact/brand and left it re-fabricated blank,
# indistinguishable from "nobody ever filled this in". That blank then rides along as a normal
# row into every LATER export, which is exactly the loss John traced on bih-28. Handled
# explicitly below instead: replaced only when the export actually carries a value.
# `FeedReviewSubmission` before `Page`: it points at pages (ON DELETE CASCADE would take it
# anyway; listing it keeps the clear explicit and the count honest — BACKLOG-0182).
_DELETE_MODELS = [FeedReviewSubmission, Redirect, Page, User, Media, Tag, Alteration, SiteDocument]


def _ordered_pages(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Order pages so every parent precedes its children.

    A depth-walk rather than "roots first, then the rest": the one-level constraint
    (`pages_enforce_one_level`) makes the simpler version correct TODAY, and silently
    wrong the day nesting deepens. This also catches two real integrity faults that would
    otherwise surface as an opaque FK error mid-import — a page whose parent is not in the
    export at all, and a cycle.
    """
    by_id = {r["id"]: r for r in rows}
    ordered: list[dict[str, Any]] = []
    placed: set[str] = set()

    remaining = list(rows)
    while remaining:
        progressed = False
        still: list[dict[str, Any]] = []
        for row in remaining:
            parent = row.get("parent_id")
            if parent is None or parent in placed:
                ordered.append(row)
                placed.add(row["id"])
                progressed = True
            elif parent not in by_id:
                raise ImportRefused(
                    [
                        f"page '{row.get('slug')}' has parent_id {parent}, which is not in "
                        f"this export — the hierarchy is incomplete."
                    ]
                )
            else:
                still.append(row)
        if not progressed:
            stuck = ", ".join(sorted(str(r.get("slug")) for r in still))
            raise ImportRefused([f"page hierarchy contains a cycle among: {stuck}"])
        remaining = still

    return ordered


async def _clear_target(session: AsyncSession) -> None:
    for table in _DELETE_ORDER:
        await session.execute(delete(table))
    # Break the self-reference before deleting pages: ON DELETE RESTRICT rejects a parent
    # whose child is still present, and a bulk DELETE has no ordering guarantee.
    await session.execute(update(Page).values(parent_id=None))
    for model in _DELETE_MODELS:
        await session.execute(delete(model))


async def apply_import(
    session: AsyncSession,
    export: dict[str, Any],
    src: Path,
    *,
    replace: bool = False,
) -> dict[str, int]:
    """Write the export into this instance. Call `verify_importable` first.

    Everything happens in the caller's transaction: a failure anywhere leaves the target
    exactly as it was, which is the only acceptable behaviour for something that can be
    pointed at a live site with --replace.
    """
    # BACKLOG-0215 — before anything is written, so the rows land already relative. This is
    # the boundary that holds the guarantee: every copy of a site that reaches another host
    # comes through here, including an export older than the export-side rewrite. Each
    # rewrite is named, never applied silently (PQ-5).
    rewrites = normalize_dev_host_media(export)
    for rewrite in rewrites:
        print(f"  REWROTE dev-host media URL — {rewrite.line()}", file=sys.stderr)

    content = export["content"]
    written: dict[str, int] = {"dev_host_media_rewrites": len(rewrites)}

    if replace:
        await _clear_target(session)

    for key, model in (("tags", Tag), ("media", Media), ("users", User)):
        rows = content.get(key) or []
        for row in rows:
            session.add(model(**decanon_row(row, model)))
        written[key] = len(rows)

    # ALT-01 — alterations, and the two timestamps are the whole reason this is not just
    # another line in the loop above.
    #
    # `authored_at` arrives from the export and is written VERBATIM. It is the field ALT-04's
    # verification compares on, so a rebuilt instance that re-dated it could no longer answer
    # "is this the same alteration?", only "is there one here?" — the instrument would still
    # produce output and the output would mean nothing (ADR-0070's `modules_installed`
    # lesson: the question is decidable only because the source's own value survives).
    #
    # `applied_at` is NOT carried (it is absent from ALTERATION_COLUMNS) and is written NULL
    # here, deliberately: the source's opinion about when IT applied something is not a fact
    # about this tree.
    #
    # "Whatever applies an alteration stamps the column" — that sentence stood here for a day
    # with NOTHING doing it (BACKLOG-0050). Every imported row stayed NULL forever, and since
    # `verify` fails on an unapplied row, the cutover check in `rebuild-and-cutover.md` §3a
    # reported failure on a rebuild that had carried everything. The whatever is now
    # `core.alteration_apply.stamp_applied_alterations`, called at the end of this function.
    #
    # It is NOT the unconditional `now()` this comment used to warn against, and the warning
    # was right: every stamp it writes is a CHECKED claim — a build row only on a fingerprint
    # match against this instance's own build record, a site row only because the renderer
    # serves that row's payload directly. ADR-0075's warn case survives and becomes visible
    # for the first time, instead of hiding among rows that were NULL for no reason.
    # ALT-01 AC-5 — ABSENT and PRESENT-BUT-EMPTY are different facts and the operator is told
    # which. Both used to print `alterations: 0`, and the AC names the reason that is not good
    # enough: it is the `modules_installed` lesson (ADR-0070), where a key that could not
    # distinguish "the source had none" from "the source wrote none" made the upgrade decision
    # undecidable. Here the two mean "this export predates the alterations block, so nothing
    # was lost" and "this site genuinely carries no alterations" — and only the first should
    # ever make a reader go and check the source.
    #
    # `content.get(...) or []` collapsed them, which is why this needs the explicit `is None`.
    alterations_block = content.get("alterations")
    if alterations_block is None:
        print(
            "  note: this export carries no `alterations` block at all — it predates ALT-01. "
            "Nothing was lost; the source had no alteration record to carry.",
            file=sys.stderr,
        )
    alterations = alterations_block or []
    for row in alterations:
        session.add(Alteration(**decanon_row(row, Alteration)))
    written["alterations"] = len(alterations)

    # BACKLOG-0102. `site_settings` is a singleton and is no longer in `_DELETE_MODELS` — see
    # the comment there. Replace it in place only when the export actually carries a value;
    # an absent/null one means preserve whatever this target already has, not blank it.
    if content.get("site_settings"):
        await session.execute(delete(SiteSettings))
        settings = clean_wordmark(content["site_settings"])  # 0101: never a value the API refuses
        session.add(SiteSettings(**decanon_row(settings, SiteSettings)))
        written["site_settings"] = 1
    else:
        print(
            "  WARNING: this export carries no `site_settings` (title, contact info, "
            "address, brand, logo) — this instance's EXISTING settings were preserved, "
            "not overwritten. If that is not what you expected, check the source instance's "
            "own site_settings before trusting this rebuild's Site tab.",
            file=sys.stderr,
        )
        written["site_settings"] = 0

    # Pages, parents before children, so `parent_id` is set at INSERT time.
    #
    # This is NOT a style preference. `pages_updated_at_trigger` is a Postgres BEFORE
    # UPDATE trigger that sets `NEW.updated_at = now()` unconditionally, so ANY update
    # rewrites the timestamp — including one that sets `updated_at` explicitly, because
    # the trigger runs after the value is supplied. An earlier version of this function
    # inserted every page parentless and then set the links in a second UPDATE pass; it
    # silently re-dated every page that had a parent, and the round trip caught it
    # (PORT-02, first run). Inserting in dependency order means the trigger never fires.
    pages = _ordered_pages(content.get("pages") or [])
    for row in pages:
        session.add(decanon_page(row))
    await session.flush()
    written["pages"] = len(pages)

    redirects = content.get("redirects") or []
    for row in redirects:
        session.add(Redirect(**decanon_row(row, Redirect)))
    written["redirects"] = len(redirects)

    # BACKLOG-0155 — site documents: rows here, bytes with the media bytes below. Under the
    # SAME id and name, so every link a page already carries keeps resolving.
    documents = content.get("site_documents") or []
    for row in documents:
        session.add(SiteDocument(**decanon_row(row, SiteDocument)))
    written["site_documents"] = len(documents)

    # BACKLOG-0182 — the review inbox, AFTER pages (its rows point at them); BACKLOG-0312 — the
    # audit trail, MERGED by id and never replaced. Both in core/portability/import_records.py.
    import_review_submissions(session, content, {row["id"] for row in pages}, written)
    await merge_audit_log(session, content, written)

    await session.flush()

    # The join tables have no model class, so their types are converted by name rather
    # than by mapper: the `_id` columns are UUIDs, and anything else (page_media's
    # sort_order) is already the right type and is passed through.
    for key, table in (("page_tags", page_tags), ("page_media", page_media)):
        rows = content.get(key) or []
        if rows:
            await session.execute(
                table.insert(),
                [
                    {
                        k: (uuid.UUID(v) if k.endswith("_id") and isinstance(v, str) else v)
                        for k, v in r.items()
                    }
                    for r in rows
                ],
            )
        written[key] = len(rows)

    # Media bytes. AC-3: the sha256 was verified against the file in verify_importable;
    # here it is verified again against what actually landed in storage, because "we
    # checked the input" is not the same claim as "the output is right".
    storage = get_storage()
    bytes_written = 0
    for row in content.get("media") or []:
        digest = row.get("sha256")
        if not digest:
            continue
        blob = src / "media" / digest
        data = blob.read_bytes()
        # The sniffed type, not the declared one. verify_importable already refused a
        # mismatch; writing the sniffed value means the database cannot hold a type the
        # bytes do not support even if this function is ever called without that check.
        sniffed = sniff_image(data)
        with io.BytesIO(data) as fh:
            storage.save(
                row["storage_key"],
                fh,
                sniffed[0] if sniffed else "application/octet-stream",
            )
        with storage.open(row["storage_key"]) as check:
            landed = hashlib.sha256(check.read()).hexdigest()
        if landed != digest:
            raise ImportRefused(
                [f"media '{row.get('filename')}' hashed to {landed} after write, expected {digest}"]
            )
        bytes_written += 1
    written["media_bytes"] = bytes_written

    # Site-asset bytes (BACKLOG-0067). Written under the EXACT key `site_settings` names —
    # the row was inserted above with those values, and a key that does not round-trip
    # verbatim is the dangling pointer this whole path exists to prevent. Re-hashed after the
    # write for the same reason media is: "we checked the input" is not "the output is right".
    site_assets = export.get("site_assets") or {}
    settings_row = content.get("site_settings") or {}
    site_bytes_written = 0
    # `asset_key`, not `key`: this function already binds `key` as a `str` in the
    # page_tags/page_media loop above, and rebinding the same name to a `str | None` from a
    # jsonb row is what BACKLOG-0083's second mypy error was. Renaming is the honest fix —
    # a `# type: ignore` here would have silenced the one line saying this value may be
    # absent, on the path that WRITES imported bytes. Two unrelated things called `key` in
    # one function was also just hard to read.
    for column in SITE_ASSET_KEY_COLUMNS:
        asset_key = settings_row.get(column)
        if not asset_key:
            continue
        digest = site_assets.get(asset_key)
        if not digest:
            continue  # verify_importable already refused this unless --allow-missing-media
        data = (src / "site" / digest).read_bytes()
        sniffed = sniff_image(data)
        with io.BytesIO(data) as fh:
            storage.save(asset_key, fh, sniffed[0] if sniffed else "application/octet-stream")
        with storage.open(asset_key) as check:
            landed = hashlib.sha256(check.read()).hexdigest()
        if landed != digest:
            raise ImportRefused(
                [f"site asset {column} hashed to {landed} after write, expected {digest}"]
            )
        site_bytes_written += 1
    written["site_asset_bytes"] = site_bytes_written

    # Site-document bytes (BACKLOG-0155), re-hashed after the write like every other byte
    # this function lands: "we checked the input" is not "the output is right".
    document_bytes_written = 0
    for row in content.get("site_documents") or []:
        digest = row.get("sha256")
        if not digest:
            continue  # verify_importable already refused this unless --allow-missing-media
        data = (src / "documents" / digest).read_bytes()
        with io.BytesIO(data) as fh:
            storage.save(row["storage_key"], fh, PDF_CONTENT_TYPE)
        with storage.open(row["storage_key"]) as check:
            landed = hashlib.sha256(check.read()).hexdigest()
        if landed != digest:
            raise ImportRefused(
                [f"site document '{row.get('name')}' hashed to {landed} after write, "
                 f"expected {digest}"]
            )
        document_bytes_written += 1
    written["site_document_bytes"] = document_bytes_written

    # Modules are RECREATED, exactly as core is above (PORT-06). Clearing is keyed off the
    # same condition as importing — a module is emptied only when its data is about to be
    # written back. That distinction is load-bearing: an `absent` exporter means the source
    # shipped no data for this module, and clearing there would delete the target's rows and
    # put nothing in their place, turning a reported gap into silent destruction.
    #
    # This is NOT gated on `--replace`. A freshly scaffolded target passes the empty check
    # (which counts pages and media) while a module's own migration may already have seeded
    # its tables — providers seeds 62 regions — so the very first import into a brand-new
    # instance is already an append. `--replace` guards the operator's CONTENT; this keeps
    # a module's tables honest on every import.
    importers = module_importers()
    clearers = module_clearers()
    outcomes = classify_modules(export)
    for key, importer in importers.items():
        block = (export.get("modules") or {}).get(key)
        if isinstance(block, dict) and block.get("__exporter__") != "absent":
            clear = clearers.get(key)
            if clear is not None:
                await clear(session)
            await importer(session, block)
            written[f"module:{key}"] = 1

    # PORT-07 AC-7 — a module that arrived EMPTY is reported, not silent. Nobody should
    # discover a newly-installed shop is empty by browsing to it.
    #
    # A NEW module is deliberately NOT cleared and NOT imported. It keeps whatever its own
    # migrations seeded at scaffold time — `providers` ships reference regions — because a
    # module the source never had should arrive in the state a fresh install of it has, not
    # emptied of its own defaults. `--replace` means "this instance's content comes from the
    # export"; a module absent from the export contributed no content to replace.
    for key, outcome in outcomes.items():
        if outcome == MODULE_NEW:
            written[f"module:{key}"] = 0

    # BACKLOG-0050 — decide, now, which of the alterations that just arrived this instance is
    # actually running, and stamp those. Here rather than only at the next boot because the
    # operator runs `verify` immediately after an import, on a cutover clock; a state that is
    # only truthful after a restart is a state that is wrong when it is read.
    #
    # BACKLOG-0304 (ADR-0109) first: it flushes the pending rows (the stamper SELECTs), then runs
    # the migrations' data steps on them, which an upgrade over an empty database never could.
    written.update(await run_data_steps(session, export.get("migration_heads")))
    verdict = await stamp_applied_alterations(session)
    written["alterations:applied"] = len(verdict["applied"])
    if verdict["unapplied"]:
        # Named on stderr, not buried in a count. This is the ADR-0075 promise coming due: the
        # import warned and proceeded because nothing was lost, and the operator is owed the
        # list of what they now have to look at. `verify` will fail on exactly these.
        print(
            "CARRIED BUT NOT APPLIED — "
            f"{len(verdict['unapplied'])} alteration(s) arrived and this instance is not "
            "running them: " + ", ".join(verdict["unapplied"]),
            file=sys.stderr,
        )
        print(
            "  `alterations verify` will fail on these until they are reproduced here. "
            "The usual cause is a typeface no longer in definitions/fonts/.",
            file=sys.stderr,
        )

    return written


async def record_import_event(
    session: AsyncSession,
    export: dict[str, Any],
    src: Path,
    *,
    replace: bool,
    overrides: list[str],
    written: dict[str, int],
) -> None:
    """Append the `portability.import` row (BACKLOG-0063).

    WHY THIS IS NOT CALLED FROM INSIDE `apply_import`, which is where it obviously belongs:
    `record_event` is fail-soft by calling `session.rollback()` when its own INSERT fails. That
    is exactly right for a login — nothing else is pending, so the user's action survives a
    broken audit path (AC-SEC03.B4). Inside the import's transaction it is the opposite: the
    rollback would discard the 26 pages, the users and the module rows that had just been
    written, turning "the audit log is down" into "the client's site is empty".

    So the import COMMITS FIRST and this runs afterwards in its own transaction. A failed audit
    write then rolls back nothing but itself, and the guarantee the ticket asks for — the record
    is not the control — holds literally rather than approximately.

    WHAT IT CARRIES, and why each: the export's own `exported_at` and a digest of `export.json`
    answer *which export is this site running*, the question that had no answer after a cutover.
    The counts distinguish a partial import from a complete one. `replace` and the override
    flags are the destructive choices — `--allow-dropped-modules` permanently discards a
    client's sellables and orders on a human's say-so, and that decision should not be
    reconstructable only from memory.
    """
    try:
        digest = hashlib.sha256((src / "export.json").read_bytes()).hexdigest()
    except OSError:
        digest = None

    await record_event(
        session,
        action="portability.import",
        # No authenticated actor: this path is the CLI, run by an operator on a box. Recording
        # the SURFACE is honest; inventing a user would not be.
        actor=None,
        target_type="export",
        target_id=digest,
        detail={
            "surface": "cli",
            "exported_at": export.get("exported_at"),
            "schema_version": export.get("schema_version"),
            "replace": replace,
            "overrides": overrides,
            "counts": written,
        },
    )


def needs_source_materialize(export: dict[str, Any]) -> bool:
    """True when this export carries a site-layer alteration with authored source text.

    ADR-0089: a site-layer alteration's authored source (as opposed to its compiled
    CSS/JS, which is already live from the row itself) is not written anywhere by the
    import — it lands in the `alterations` table and stays there until someone
    materializes it to disk. This is `_main`'s check for whether to tell the operator
    that step exists, told here rather than silently, because the alternative is the
    exact thing weak-spots #8 named: a rebuilt instance that renders correctly but has
    no authored `.scss` an operator can find. Pure and DB-free so it is unit-testable
    against a hand-built export dict.
    """
    for row in export.get("alterations", []):
        if row.get("scope") != "site":
            continue
        source = (row.get("payload") or {}).get("source")
        if isinstance(source, dict) and any(k.endswith("_text") for k in source):
            return True
    return False


async def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m core.portability.importer",
        description="Import a canonical export into this instance (ADR-0053, Path P).",
    )
    parser.add_argument("--from", dest="src", required=True, help="export directory")
    parser.add_argument(
        "--replace",
        action="store_true",
        help=(
            "DESTRUCTIVE: wipe this instance's content first. "
            "Refuses a non-empty target without it."
        ),
    )
    parser.add_argument("--allow-missing-media", action="store_true")
    parser.add_argument(
        "--allow-absent-modules",
        action="store_true",
        help="proceed even though an installed module's content is not in the export",
    )
    parser.add_argument(
        "--allow-dropped-modules",
        action="store_true",
        help=(
            "DISCARD export data for a module this instance does not have. Rebuilding "
            "without a module the site used is a real choice; this is how you say you "
            "meant it."
        ),
    )
    args = parser.parse_args(argv)

    src = Path(args.src)
    try:
        export = read_export(src)
    except ImportRefused as exc:
        for reason in exc.reasons:
            print(f"  - {reason}", file=sys.stderr)
        return 2

    async with async_session_factory() as session:
        try:
            await verify_importable(
                session,
                export,
                src,
                replace=args.replace,
                allow_missing_media=args.allow_missing_media,
                allow_absent_modules=args.allow_absent_modules,
                allow_dropped_modules=args.allow_dropped_modules,
            )
        except ImportRefused as exc:
            print(
                f"IMPORT REFUSED — {len(exc.reasons)} reason(s), nothing was written:",
                file=sys.stderr,
            )
            for reason in exc.reasons:
                print(f"  - {reason}", file=sys.stderr)
            return 2

        written = await apply_import(session, export, src, replace=args.replace)
        await session.commit()
        report_accounts_without_password(export["content"].get("users") or [])  # 0540, once durable
        # AFTER the commit, deliberately — see record_import_event.
        overrides = [
            name
            for name, used in (
                ("--allow-missing-media", args.allow_missing_media),
                ("--allow-absent-modules", args.allow_absent_modules),
                ("--allow-dropped-modules", args.allow_dropped_modules),
            )
            if used
        ]
        await record_import_event(
            session, export, src, replace=args.replace, overrides=overrides, written=written
        )

    print(f"imported schema v{export['schema_version']} ← {src}")
    print(start_import_warm())  # BACKLOG-0594, detached: the import sits in deploy-box's outage
    for name, count in sorted(written.items()):
        print(f"  {name}: {count}")

    # AC-7: say what every module did, including the ones that did nothing. An upgrade
    # succeeds silently otherwise, and "the shop is empty" is a thing to be TOLD at the
    # cutover, not to find out from a client.
    outcomes = classify_modules(export)
    added = sorted(k for k, v in outcomes.items() if v == MODULE_NEW)
    dropped = sorted(k for k, v in outcomes.items() if v == MODULE_DROPPED)
    if added:
        print(
            f"  NOTE: {', '.join(added)} installed here but absent from the export — "
            f"imported EMPTY (this is an upgrade; there was no data to carry)."
        )
    if dropped:
        print(f"  NOTE: {', '.join(dropped)} present in the export, not installed here.")

    if needs_source_materialize(export):
        print(
            "  NOTE: this export carries a site-layer alteration with authored source text. "
            "Run `python -m core.materialize_alteration_source "
            "--styles-dir frontend/app/styles` on the instance host to write it back to disk."
        )
    return 0


def main() -> None:  # pragma: no cover — thin CLI wrapper
    raise SystemExit(asyncio.run(_main()))


if __name__ == "__main__":  # pragma: no cover
    main()
