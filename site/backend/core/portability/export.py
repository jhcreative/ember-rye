"""Build a canonical export of this instance's content (ADR-0053, Path P).

Produces a directory (or a tarball) containing:

    export.json          canonical content, version-stamped
    media/<sha256>       the bytes of every media row, content-addressed
    site/<sha256>        the bytes of every site asset (icon set, logo variants), keyed in
                         export.json's `site_assets` map by their storage key

Media is content-addressed rather than stored under its original filename because
import dedup keys on the exact filename: two different images legitimately called
`hero.jpg` must not collide, and the same image exported twice must not duplicate.
The filename travels as metadata inside `export.json`, where it belongs.

Run it from inside the instance's backend container:

    docker compose exec -T backend python -m core.portability.export --out /tmp/export
    docker compose exec -T backend python -m core.portability.export --out /tmp/x.tar.gz --tar
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import shutil
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.alterations import ALTERATION_COLUMNS
from core.audit import record_event
from core.auth import ROLES_AGENCY_TIER
from core.db import async_session_factory
from core.modules import INSTALLED_MODULES
from core.portability.canonical import EXPORT_SCHEMA_VERSION, canon_row, sort_rows
from core.portability.data_steps import current_heads
from core.portability.dev_host import normalize_dev_host_media
from core.portability.modules import module_exporters
from core.storage import get_storage
from models.alterations import Alteration
from models.audit_log import AuditLog
from models.feed_review_submission import FeedReviewSubmission
from models.media import Media, page_media
from models.pages import Page
from models.redirects import Redirect
from models.site_documents import SiteDocument
from models.site_settings import SiteSettings
from models.tags import Tag, page_tags
from models.users import VALID_ROLES, User

# --- What counts as content -------------------------------------------------
#
# Explicit per table, and the omissions are as deliberate as the inclusions:
#
#   user_sessions, password_resets  — ephemeral by design; a rebuilt site should
#                                     not resurrect a live session or a reset token
#   (audit_log IS exported — BACKLOG-0312, John 2026-10-01. It used to be omitted as "the
#   history of THIS instance", but a slug-swap deploy builds every new instance from an export,
#   so the live site's trail started empty at each deploy: on rockstarblends.com, 7 paid orders
#   and no `payment.settled` row anywhere, and ADR-0110's fallback for pre-ecom18 orders had
#   nothing to read. The trail is the SITE's history, not the container's. The importer MERGES it
#   by id and never deletes (append-only), and compare_exports reads it as a superset.)
#   analytics_events (GA-06)        — the record of
#                                     what happened on THIS deployment (every pageview a
#                                     visitor fired against this box), not authored
#                                     content. Carrying it to a rebuild would misattribute
#                                     one instance's traffic history to another's. It
#                                     resets per-deployment like login_failures,
#                                     not like site_settings/pages.
#   traffic_hourly, traffic_broken_referrers, traffic_daily, traffic_cursor,
#   traffic_statements (BACKLOG-0265, Orly O-12)
#                                   — the Traffic Ledger. Same reasoning as analytics_events:
#                                     THIS deployment's server traffic, not content. A rebuilt
#                                     site carrying them would attribute one instance's traffic
#                                     (and its closed statements) to another. The raw access log
#                                     is never in an export or a backup at all (ADR-0103).
#
# Path R (the nightly pg_dump) still captures the tables above, so nothing is lost — it is
# simply not *portable* content.

PAGE_COLUMNS = [
    "id",
    "slug",
    "title",
    "parent_id",
    "html",
    "js",
    "scss",
    "feeds",
    "galleries",
    "blocks",
    "content_mode",
    "layout",
    "nav_area",
    "page_mode",
    "module_key",
    "hero_layout",
    "hero_media_id",
    "hero_focal_x",
    "hero_focal_y",
    "hero_text",
    "structured_data",
    "thumbnail_media_id",
    "thumbnail_focal_x",
    "thumbnail_focal_y",
    "search_phrase",
    "meta_description",
    "og_title",
    "subtitle",
    "card_aspect",  # BACKLOG-0499 — a pillar's card crop; NULL (4:3) on an older export
    "sort_order",
    "is_home",
    "status",
    "author",
    "last_edited_by",
    # BACKLOG-0209 — the reader-facing byline, separate from the owner (`author`). Real,
    # deliberately-set content: a rebuild without it would re-byline every such post.
    "byline",
    "created_at",
    "updated_at",
    "published_at",
    # BACKLOG-0259 — whether the page has ever been public. A rebuild without it would treat a
    # once-public placeholder post as new, and its next publish would move a live address.
    # Additive, no bump: an older export's rows get the migration's rule on import.
    "first_published_at",
]

# `width`/`height` ride along (MEDIA-DIM, 2026-09-04) so a rebuilt instance keeps the
# provenance instead of re-deriving it — and, on an instance whose bytes came across but
# whose backfill has not run yet, so the logo wall reserves boxes from the first boot.
#
# NO `EXPORT_SCHEMA_VERSION` BUMP, deliberately, and it is compatible in both directions:
# `decanon_row` drops keys the target model does not have (new export -> older Tailor, the
# fields are simply discarded) and leaves absent keys unset (old export -> newer Tailor,
# the rows land NULL and the startup backfill then fills them). The version constant tracks
# the FORMAT, and the format has not changed — a nullable column added to a row dict is
# exactly the case that mechanism already exists to absorb.
MEDIA_COLUMNS = [
    "id",
    "filename",
    "content_type",
    "size_bytes",
    "storage_key",
    "width",
    "height",
    # BACKLOG-0251 — the library's alt travels; same additive, no-bump reasoning as the pair
    # above (an older export imports with it NULL, an older Tailor drops the key).
    "alt",
    # BACKLOG-0342 — the caption and credit travel too; same additive, no-bump reasoning.
    "caption",
    "credit",
    "credit_url",
    # BACKLOG-0511 — the stable name travels, so a rebuilt site's Alterations still resolve;
    # same additive, no-bump reasoning (an older export imports it NULL, an older Tailor drops it).
    "alias",
    "created_at",
]
# BACKLOG-0155 — a site document's row. Its bytes travel under `documents/<sha256>` (see
# write_export), exactly as a media row's do; `name` is the URL, so it must survive verbatim.
DOCUMENT_COLUMNS = [
    "id",
    "name",
    "title",
    "content_type",
    "size_bytes",
    "storage_key",
    "created_at",
]
# BACKLOG-0403 — `feature_layout` travels: it decides which template a post renders, so a
# rebuild without it would quietly unfold every podcast post. Additive key, no schema bump —
# an older export (v1.0.8 and before) lacks it and the tag imports with it NULL (= off; the
# instance re-flags its feature tags, the 0064 rollout note); an older Tailor drops the key.
TAG_COLUMNS = [
    "id",
    "slug",
    "name",
    "color",
    "description",
    "feature_layout",
    "feature_lightbox",  # BACKLOG-0503, additive like feature_layout (older export: NULL = on)
    "feature_variant",  # BACKLOG-0505, the same (older export: NULL = text-led)
    "created_at",
    "updated_at",
]

# BACKLOG-0182 — the review INBOX. An approved on-site review lives in two stores: its record
# in the feed (`site_settings.feeds`, which travels) and its row here (who decided, when, the
# note — which did not). After a rebuild the review was on the page and in the rating and
# absent from the Reviews tab; a pending one was simply gone, with the visitor told "we'll
# read it". Every column travels, `ip_hash` included: it is the per-visitor pending ceiling's
# key (ECOM-REV-01 §Orly) and is already a one-way hash. Additive key, no schema bump — the
# same reasoning as `width`/`height` above: an older Tailor's `decanon_row` has no model to
# hand these rows to and the importer skips the key; an older export simply lacks it.
REVIEW_SUBMISSION_COLUMNS = [
    "id",
    "feed_name",
    "page_id",
    "author_name",
    "rating",
    "text",
    "submitted_at",
    "ip_hash",
    "status",
    "decided_at",
    "decided_by",
    "decision_note",
    "verified",
]
REDIRECT_COLUMNS = ["id", "old_path", "new_path", "created_at", "updated_at"]

# BACKLOG-0312. Every column: an audit row is evidence, and a partial copy of it is not. `actor_ip`
# included — the encrypted export already carries password hashes and buyer addresses, so it adds
# no new class of data, and an investigation needs it (John, 2026-10-01).
AUDIT_COLUMNS = [
    "id",
    "occurred_at",
    "action",
    "actor",
    "actor_ip",
    "target_type",
    "target_id",
    "tenant",
    "request_id",
    "detail",
]

# password_hash IS exported. John's requirement is "everything ports cleanly, no
# manual bridging", and a re-invite flow on the rebuilt site is manual bridging.
# A bcrypt hash is content, not a secret to be regenerated — it is already a
# one-way function of a password we never see. JWT_SECRET, by contrast, never
# leaves .env: it is instance identity, not content.
USER_COLUMNS = [
    "id",
    "email",
    "first_name",
    "last_name",
    "password_hash",
    "role",
    "status",
    "created_at",
    "updated_at",
]

# BACKLOG-0540 (John, 2026-12-02: "leave them out"). Constraint 4 above holds for the top of the
# ladder, and is bounded below it: an export carries no hash above its caller's own tier. An
# admin's export carries its own hash, its peers' and every tier below, never the agency's; the
# account itself still ports, its hash null, and its owner sets a password through reset on the
# rebuilt site.
#
# What it defends against: an admin session (or a stolen one, with its password) carrying the
# operator's credential out of the site for offline cracking. An admin cannot sign in as the agency
# account here, so the export must not hand them what they would need to do it elsewhere.
#
# Keyed by caller role. `CLI_OPERATOR` is the operator's CLI on the box (shell access is above
# every tier), and `agency` is the top: both carry every hash. Anything else (an editor, an author,
# a role invented later, a missing role) carries none, so a new door to this function fails closed.
# The CLI's key is a marker no account can hold, never None: a caller that lost its role must not
# read as the operator (Cesar's cold review, 2026-12-02).
CLI_OPERATOR = "cli-operator"
_HASH_TIERS_KEPT: dict[str, frozenset[str] | None] = {
    CLI_OPERATOR: None,  # every hash
    "agency": None,
    "admin": frozenset(VALID_ROLES) - ROLES_AGENCY_TIER,
}


def _user_row(user: User, kept: frozenset[str] | None) -> dict[str, Any]:
    row = canon_row(user, USER_COLUMNS)
    if kept is not None and user.role not in kept:
        row["password_hash"] = None
    return row


def report_accounts_without_password(users: list[dict[str, Any]]) -> None:
    """Name, on stderr, every account an import brings in with no password hash.

    An admin's export leaves the agency's hash at home (BACKLOG-0540), so on the rebuilt site that
    account cannot sign in until its owner resets it. The operator running the import is the one
    who can tell them; a count would leave them guessing whom.
    """
    names = sorted(str(u.get("email")) for u in users if u.get("password_hash") is None)
    if names:
        print(
            f"  NO PASSWORD — {len(names)} account(s) arrived without a hash; each sets one "
            "through reset on this site: " + ", ".join(names),
            file=sys.stderr,
        )


SITE_SETTINGS_COLUMNS = [
    "id",
    "site_title",
    "site_subtitle",
    # BACKLOG-0270 — the <title> tail. Dropped, a rebuilt site's every title silently grows
    # back to the full name. An older export has no key and imports as null (decanon_row).
    "title_suffix",
    # BACKLOG-0048. The one column on this table that was missing, and the only one whose
    # absence CHANGES WHAT A PAGE SAYS rather than dropping a field: an event stores
    # `starts_at` as a timestamptz — an absolute instant — so rendering "7pm" requires knowing
    # whose 7pm. Without this, `event-time.ts` falls back to UTC and a 7pm Pacific class shows
    # as 2am, on the public page and in its `Event.startDate` structured data. Silently: no
    # error, no warning, no empty field.
    #
    # Added to the model three weeks AFTER this list was written, which is the whole mechanism —
    # a hand-enumerated column list is right for security (`password_hash` deliberately in,
    # `JWT_SECRET` unreachable) and blind to completeness unless something counts. Something
    # counts now: `test_portable_column_coverage.py`.
    "site_timezone",
    # BACKLOG-0209 — the byline operator-owned posts resolve to; dropped, they fall back
    # to the Organization on the rebuilt site.
    "default_byline",
    # BACKLOG-0101 — client wordmark styling is data now, so a rebuild keeps it.
    "wordmark_case",
    "wordmark_tracking_em",
    "contact_email",
    "contact_phone",
    "address_line1",
    "address_line2",
    "address_city",
    "address_region",
    "address_postal_code",
    "address_country",
    "area_served",  # BACKLOG-0500 — the Organization's areaServed; NULL on an older export
    "footer_image_media_id",  # BACKLOG-0511 — the footer's photograph; NULL on an older export
    "not_found_media_id",  # BACKLOG-0559 — the 404 page's picture; NULL on an older export
    "brand_primary",
    "brand_secondary",
    "brand_background",
    "brand_text",
    "hero_scrim_shape",  # BACKLOG-0546 — NULL on an older export (today's full wash)
    "hero_scrim_strength",
    "hero_column_title",  # BACKLOG-0546 — NULL on an older export (the title shown)
    "drop_cap",  # BACKLOG-0549 — NULL on an older export (the drop cap on)
    "heading_align",  # BACKLOG-0554 — NULL on an older export (centred)
    "link_color",  # BACKLOG-0577 — NULL on an older export (the accessible blue)
    "blog_lead_card",  # BACKLOG-0577 — NULL on an older export (no lead card)
    "logo_header_1x",
    "logo_header_2x",
    "logo_favicon",
    "logo_source",
    "logo_alt",
    "logo_source_width",
    "logo_source_height",
    "icon_mark",
    "icon_mark_mime",
    "favicon_ico",
    "favicon_svg",
    "apple_touch_png",
    "icon_alt",
    "social_links",
    # Site-level feed/gallery bindings (BIND-01, 2026-08-17). Same reasoning as
    # `social_links`: real, author-configured content — omitting it would silently drop
    # every feed and gallery on a rebuild, the exact BACKLOG-0048 failure mode the comment
    # above this list documents. Formerly `pages.feeds`/`pages.galleries` (still exported
    # there via PAGE_COLUMNS, unchanged — those columns are inert now, not removed).
    "feeds",
    "galleries",
    # GA4 measurement ID (GA-01, 2026-08-26). Real, author-configured content — omitting it
    # would silently drop a client's analytics wiring on a rebuild, the BACKLOG-0048 failure
    # mode the comment atop this list documents (site_timezone was the first instance of it).
    "ga_measurement_id",
    "footer_text",  # FOOT-01 (0.9.52) — the footer fine print rides with the row
    "created_at",
    "updated_at",
]

# The `site_settings` columns that hold a STORAGE KEY rather than a value. Their bytes live
# under the `site/` prefix (`routers/site_settings.py:_ICON_PREFIX`), which is deliberately
# distinct from `media/` — and which is exactly why they were invisible here until 0.9.12.
#
# BACKLOG-0067: the byte-copying loop below walked `content.media` and nothing else, so these
# columns exported their NAME and not their FILE. A rebuilt instance therefore carried a
# `<link rel="icon">` pointing at a 404 — on every page, in every tab, in every bookmark the
# client already had. A dangling pointer is worse than a null: a null renders a fallback.
#
# Keep this list in step with the model. `icon_mark_mime`, `icon_alt`, `logo_alt` and the
# `logo_source_*` dimensions are NOT here: they are values, not keys.
SITE_ASSET_KEY_COLUMNS = [
    "icon_mark",
    "favicon_ico",
    "favicon_svg",
    "apple_touch_png",
    "logo_header_1x",
    "logo_header_2x",
    "logo_favicon",
    "logo_source",
]


async def build_export(session: AsyncSession, *, caller_role: str) -> dict[str, Any]:
    """The canonical content of this instance, as a plain dict.

    Separate from any file writing so the round-trip test (DEPLOY-10) can compare
    two of these directly, without a tarball in the middle.

    `caller_role` is the role of the person the export is for: the HTTP route passes the
    caller's current role, and the CLI on the box passes `CLI_OPERATOR`. It decides which
    password hashes travel (BACKLOG-0540, `_HASH_TIERS_KEPT`); required, so no caller gets a
    default it did not choose.
    """
    kept = _HASH_TIERS_KEPT.get(caller_role, frozenset())
    pages = (await session.execute(select(Page))).scalars().all()
    media = (await session.execute(select(Media))).scalars().all()
    tags = (await session.execute(select(Tag))).scalars().all()
    redirects = (await session.execute(select(Redirect))).scalars().all()
    documents = (await session.execute(select(SiteDocument))).scalars().all()
    users = (await session.execute(select(User))).scalars().all()
    alterations = (await session.execute(select(Alteration))).scalars().all()
    submissions = (await session.execute(select(FeedReviewSubmission))).scalars().all()
    audit_rows = (await session.execute(select(AuditLog))).scalars().all()
    settings_row = (await session.execute(select(SiteSettings))).scalars().first()

    # The join tables. Easy to forget precisely because they have no model class —
    # and losing them loses every tag assignment and every page's attached images
    # while every page and every tag still exports perfectly.
    page_tag_rows = [
        {"page_id": str(r.page_id).lower(), "tag_id": str(r.tag_id).lower()}
        for r in (await session.execute(select(page_tags))).all()
    ]
    page_media_rows = [
        {
            "page_id": str(r.page_id).lower(),
            "media_id": str(r.media_id).lower(),
            "sort_order": getattr(r, "sort_order", 0),
        }
        for r in (await session.execute(select(page_media))).all()
    ]

    export: dict[str, Any] = {
        "schema_version": EXPORT_SCHEMA_VERSION,
        "exported_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "content": {
            "pages": sort_rows([canon_row(p, PAGE_COLUMNS) for p in pages]),
            "media": sort_rows([canon_row(m, MEDIA_COLUMNS) for m in media]),
            "tags": sort_rows([canon_row(t, TAG_COLUMNS) for t in tags]),
            "redirects": sort_rows([canon_row(r, REDIRECT_COLUMNS) for r in redirects]),
            # BACKLOG-0155. Absent from an export taken before it — the importer reads that as
            # "no documents", never as corruption.
            "site_documents": sort_rows([canon_row(d, DOCUMENT_COLUMNS) for d in documents]),
            "users": sort_rows([_user_row(u, kept) for u in users]),
            # ALT-01. Sorted by `key`, not by `id`: the id is regenerated on the target, so
            # ordering by it would put two exports of the same alterations in different
            # orders and make a byte comparison of the manifest meaningless. `key` is the
            # identity that survives a rebuild, which is exactly what a stable sort needs.
            #
            # ALTERATION_COLUMNS deliberately omits `applied_at` — see core/alterations.py.
            # Carrying it would overwrite the target's record of when IT applied the
            # alteration with the source's, which is a different fact about a different
            # machine.
            "alterations": sort_rows(
                [canon_row(a, ALTERATION_COLUMNS) for a in alterations], key="key"
            ),
            "site_settings": canon_row(settings_row, SITE_SETTINGS_COLUMNS)
            if settings_row
            else None,
            "page_tags": sorted(page_tag_rows, key=lambda r: (r["page_id"], r["tag_id"])),
            "page_media": sorted(page_media_rows, key=lambda r: (r["page_id"], r["media_id"])),
            "feed_review_submissions": sort_rows(
                [canon_row(r, REVIEW_SUBMISSION_COLUMNS) for r in submissions]
            ),
            # BACKLOG-0312 — the site's security and payment trail travels with its data.
            "audit_log": sort_rows([canon_row(r, AUDIT_COLUMNS) for r in audit_rows]),
        },
        "modules": {},
    }

    # Module content rides the same seam `providers` proves and `ecom` will reuse
    # when ECOM-FRESH's schema lands (ADR-0053, decision 6). A module that ships no
    # exporter contributes nothing and is RECORDED as such — an instance that
    # silently exported none of its module data would look complete.
    for key, exporter in module_exporters().items():
        export["modules"][key] = await exporter(session)
    export["modules_installed"] = sorted(INSTALLED_MODULES)

    # BACKLOG-0215 — the same rewrite the importer applies, here so the source's export and a
    # rebuilt instance's export stay deep-equal (see core/portability/dev_host.py for why both
    # ends). The lines are recorded IN the export, so the file itself says what it changed
    # relative to the instance it came from, and `write_export` prints them.
    export["dev_host_media_rewrites"] = [r.line() for r in normalize_dev_host_media(export)]

    # BACKLOG-0304 (ADR-0109) — which migrations these rows have been through, so the importer
    # re-runs only the data steps they have NOT been through. Absent where Alembic never ran
    # (the test suite builds its schema with create_all); the importer reads absent as unknown.
    heads = await current_heads(session)
    if heads:
        export["migration_heads"] = heads

    return export


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def write_export(session: AsyncSession, out_dir: Path, *, caller_role: str) -> dict[str, Any]:
    """Write export.json + the media bytes into `out_dir`. Returns the export dict.

    `caller_role` as in `build_export`: `CLI_OPERATOR` carries every hash."""
    out_dir.mkdir(parents=True, exist_ok=True)

    # Refuse an unwritable target BEFORE querying anything (BACKLOG-0065). This used to die on
    # the first media byte with a raw `pathlib` PermissionError — twelve frames of traceback
    # whose actual meaning is "this directory belongs to another user", which an operator can
    # only decode by knowing the container runs as uid 1000 and that `docker cp` writes as the
    # host's uid. The realistic way to meet it is a `/tmp/export` left behind by a previous
    # IMPORT into this same instance, i.e. on the second rebuild of any site.
    probe = out_dir / ".tailor-write-probe"
    try:
        probe.touch()
        probe.unlink()
    except OSError as exc:
        raise SystemExit(
            f"export: cannot write to {out_dir} ({exc.strerror}).\n"
            f"  The directory exists and belongs to another user — most likely it was created "
            f"by a `docker cp` during a previous import into this instance.\n"
            f"  Export to a fresh path instead: --out /tmp/export-$(date -u +%Y%m%dT%H%M%SZ)"
        ) from exc

    media_dir = out_dir / "media"
    media_dir.mkdir(exist_ok=True)

    export = await build_export(session, caller_role=caller_role)

    storage = get_storage()
    missing: list[str] = []
    for row in export["content"]["media"]:
        key = row["storage_key"]
        try:
            with storage.open(key) as fh:
                data = fh.read()
        except (FileNotFoundError, OSError):
            # A media row whose bytes are gone is a REAL data problem, and the
            # export is where it becomes visible. Recorded and reported at the end
            # rather than raised here, so one broken row does not hide the rest.
            missing.append(f"{row['id']} ({row['filename']}, key={key})")
            continue
        digest = _sha256(data)
        row["sha256"] = digest
        (media_dir / digest).write_bytes(data)

    export["media_missing_bytes"] = missing

    # Site assets — the icon set and the dormant logo variants. Content-addressed into their
    # own `site/` directory for the same reason media is: the key is server-generated and
    # carries a uuid, so two exports of the same bytes must land on one blob.
    #
    # `site_assets` maps STORAGE KEY → digest rather than digest alone, because the importer
    # has to put each file back under the exact key `site_settings` names. Media can rebuild
    # that mapping from its own rows; these columns are the only record there is.
    site_dir = out_dir / "site"
    site_dir.mkdir(exist_ok=True)
    site_assets: dict[str, str] = {}
    site_missing: list[str] = []
    settings_row = export["content"].get("site_settings") or {}
    for column in SITE_ASSET_KEY_COLUMNS:
        key = settings_row.get(column)
        if not key:
            continue
        try:
            with storage.open(key) as fh:
                data = fh.read()
        except (FileNotFoundError, OSError):
            # Same rule as a media row with no bytes: recorded, reported, and left for the
            # import to refuse on. Not raised here, so one dead key cannot hide the others.
            site_missing.append(f"{column} (key={key})")
            continue
        digest = _sha256(data)
        site_assets[key] = digest
        (site_dir / digest).write_bytes(data)

    export["site_assets"] = site_assets
    export["site_assets_missing_bytes"] = site_missing

    # Site documents (BACKLOG-0155) — the same content-addressed carry as media, into their
    # own `documents/` directory. A row whose bytes are gone is recorded, not raised, and the
    # import refuses on it: a rebuilt site that links a document it cannot serve is the exact
    # 404 this table exists to end.
    documents_dir = out_dir / "documents"
    documents_dir.mkdir(exist_ok=True)
    documents_missing: list[str] = []
    for row in export["content"]["site_documents"]:
        try:
            with storage.open(row["storage_key"]) as fh:
                data = fh.read()
        except (FileNotFoundError, OSError):
            documents_missing.append(f"{row['name']} (key={row['storage_key']})")
            continue
        digest = _sha256(data)
        row["sha256"] = digest
        (documents_dir / digest).write_bytes(data)
    export["site_documents_missing_bytes"] = documents_missing

    (out_dir / "export.json").write_text(json.dumps(export, indent=2, sort_keys=True))

    rewrites = export.get("dev_host_media_rewrites") or []
    if rewrites:
        print(
            f"NOTE: {len(rewrites)} dev-host media URL(s) made relative in this export "
            "(BACKLOG-0215) — the SOURCE instance still carries them; fix it there too:",
            file=sys.stderr,
        )
        for line in rewrites:
            print(f"  - {line}", file=sys.stderr)

    if site_missing:
        print(
            f"WARNING: {len(site_missing)} site asset(s) named in site_settings have no "
            f"bytes in storage:",
            file=sys.stderr,
        )
        for m in site_missing:
            print(f"  - {m}", file=sys.stderr)

    if missing:
        print(
            f"WARNING: {len(missing)} media row(s) have no bytes in storage:",
            file=sys.stderr,
        )
        for m in missing:
            print(f"  - {m}", file=sys.stderr)
        print(
            "  The export records them so the import can refuse rather than "
            "silently produce a site with broken images.",
            file=sys.stderr,
        )

    return export


def _tar(src_dir: Path, dest: Path) -> None:
    with tarfile.open(dest, "w:gz") as tf:
        tf.add(src_dir, arcname=".")


async def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m core.portability.export",
        description="Export this instance's content for rebuild on a newer Tailor.",
    )
    parser.add_argument(
        "--out", required=True, help="output directory (or .tar.gz path with --tar)"
    )
    parser.add_argument("--tar", action="store_true", help="write a .tar.gz instead of a directory")
    args = parser.parse_args(argv)

    out = Path(args.out)
    work = out.with_suffix(".tmp") if args.tar else out

    async with async_session_factory() as session:
        export = await write_export(session, work, caller_role=CLI_OPERATOR)

        # BACKLOG-0063 item 2. The ADMIN-download path (routers/portability.py) has always
        # recorded `portability.export`; this CLI path recorded nothing, so the audit log was a
        # PARTIAL record of one operation rather than a record of it. Two surfaces, one action,
        # one event key — otherwise "was this site ever exported?" depends on which door the
        # operator used, which is not a question anyone can answer from the log.
        #
        # Same post-write placement as the import, for a weaker version of the same reason:
        # `record_event` rolls back on its own failure, and this session has just produced the
        # export dict this function still needs.
        await record_event(
            session,
            action="portability.export",
            actor=None,
            detail={
                "surface": "cli",
                "schema_version": export.get("schema_version"),
                "exported_at": export.get("exported_at"),
                "out": str(out),
                "tar": bool(args.tar),
            },
        )

    if args.tar:
        _tar(work, out)
        shutil.rmtree(work)

    counts = {k: (len(v) if isinstance(v, list) else 1) for k, v in export["content"].items() if v}
    print(f"export schema v{export['schema_version']} → {out}")
    for name, n in sorted(counts.items()):
        print(f"  {name}: {n}")
    if export["modules_installed"]:
        print(f"  modules: {', '.join(export['modules_installed'])}")
    return 0


def main() -> None:  # pragma: no cover — thin CLI wrapper
    raise SystemExit(asyncio.run(_main()))


if __name__ == "__main__":  # pragma: no cover
    main()
