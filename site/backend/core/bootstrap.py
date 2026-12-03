"""Boot-time seed steps, run once from `main.py`'s lifespan before traffic (ADR-0026, ADR-0039).

Two idempotent, insert-if-absent seeds, both NEVER-overwrite (see each function):
  - `ensure_bootstrap_user` — the first agency user from `.env` (ADR-0026);
  - `ensure_seed_pillars`   — each installed module's declared pillar page (ADR-0039 §1),
                              e.g. Blog's `/blog` — a `no-table` module ships no migration,
                              so its one row is seeded here the same way the user is.

----- ensure_bootstrap_user (ADR-0026) -----


WHAT THIS REPLACES: AUTH-min never had a `users` table — every login compared
directly against `Settings.ADMIN_EMAIL`/`ADMIN_PASSWORD_HASH`. Now that
`core.auth.authenticate_user` reads the `users` table instead, a fresh
instance needs exactly one real row to log into on first boot. This module is
that seed step — called once from `main.py`'s startup, before the app accepts
traffic.

WHY idempotent-insert-only, NEVER an update-on-every-boot: it is tempting to
"keep the row in sync with `.env` on every restart" — but that would silently
overwrite a legitimate in-app password change (e.g. the bootstrap admin used
the self-serve reset flow) back to whatever stale hash sits in `.env`, the
next time the container restarts. `.env`'s `ADMIN_PASSWORD_HASH` is the
INITIAL seed value only. Once the row exists, it — not `.env` — is the source
of truth, exactly like any other user's row. Rotating the bootstrap admin's
password going forward means using the password-reset flow, not editing
`.env` and restarting.

WHAT THIS DOES NOT DO: there is no user-invite or user-creation endpoint yet.
`client`-role rows are not created by anything in this codebase today — that
capability is a named follow-up (ADR-0026's scope boundary). This module
exists solely to give a fresh instance one working agency login.
"""

from __future__ import annotations

import logging
import re
import uuid
from io import BytesIO
from pathlib import Path

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import Settings
from core.images import admit_image, probe_dimensions
from core.seed_pillars import seed_pillars
from core.storage import get_storage
from models import Media, Page, User

logger = logging.getLogger(__name__)


async def ensure_bootstrap_user(session: AsyncSession, settings: Settings) -> None:
    """Insert the bootstrap agency user if no row exists for `ADMIN_EMAIL` yet.

    Called once at app startup (see `main.py`'s lifespan). No-op on every
    subsequent boot once the row exists — see module docstring for why this is
    insert-only, never an update.
    """
    email_norm = settings.ADMIN_EMAIL.strip().lower()
    result = await session.execute(select(User).where(User.email == email_norm))
    existing = result.scalar_one_or_none()
    if existing is not None:
        return
    session.add(
        User(
            email=email_norm,
            # Empty string -> None (not "") so an unset name is honestly NULL
            # (models/users.py's displayName pattern falls back to the email),
            # never a visible blank in the roster.
            first_name=settings.ADMIN_FIRST_NAME or None,
            last_name=settings.ADMIN_LAST_NAME or None,
            password_hash=settings.ADMIN_PASSWORD_HASH,
            role="agency",
        )
    )
    await session.commit()


async def ensure_seed_pillars(session: AsyncSession) -> None:
    """Insert each registered module SeedPillar as a `page_mode='module'` core pillar, if absent.

    Called once at app startup (see `main.py`'s lifespan), right after
    `ensure_bootstrap_user` and before the app accepts traffic. Iterates
    `core.seed_pillars.seed_pillars()` — populated as an import side-effect of every
    vendored module that registered a pillar (e.g. the Blog module, ADR-0039 §1) — and
    idempotently inserts any pillar that is not already a top-level page, by slug or by mount.

    IDEMPOTENT, INSERT-IF-ABSENT, NEVER AN OVERWRITE — the same posture and the same
    reasoning as `ensure_bootstrap_user` above. A module pillar is seeded ONCE; every
    later boot is a no-op once the row exists, so an operator's later edits to `/blog`
    (its title, its published status, its body, its child posts) SURVIVE a reboot. The
    presence check is among top-level pages (`parent_id IS NULL`), by slug or by a page
    already mounting the module: a renamed pillar is still the pillar (B-1). This also
    "adopts" a pre-existing top-level page of the same
    slug (ADR-0039 §1's "seeds OR adopts") — it leaves it untouched rather than
    duplicating or overwriting it. (In the deterministic scaffold flow this cannot
    collide: Blog is chosen at build time and seeded on FIRST boot, before any operator
    page exists — so a pre-existing `/blog` never arises in practice; the by-slug guard
    is the honest belt to the scaffold's braces.)

    A module pillar is a HEADER pillar (`nav_area='header'` by default), so once seeded it
    is counted by `routers/pages._pillar_count` exactly like any other pillar — it consumes
    one of the MAX_PILLARS slots, and subsequent operator pillar creation is gated normally
    against the reduced budget (BLOG-01 AC — "counted against MAX_PILLARS"). The seed does
    NOT itself enforce MAX_PILLARS: the pillar is the module's install contract (BLOG-02/03/04
    require `/blog` to exist), so it is GUARANTEED, not subject to the interactive-creation
    guardrail. On a fresh scaffold (1 pillar at first boot — the `services` example from core
    migration 0027) this is never in tension; the only way to exceed the cap is to hand-create
    MAX_PILLARS pillars before Blog's first boot,
    which the scaffold flow makes unreachable. See ensure logic + the report note.

    Seeded as `page_mode='module'`, `module_key=<the module>` — load-bearing downstream:
    BLOG-03 suppresses the nav-child flood by keying on module-mode pillars, and BLOG-04
    mounts the blog index through the standard module page-mount. It is NOT a plain content
    page. Its html/js/scss/blocks stay empty (a module page ignores them at render, ADR-0029)
    and `author`/`last_edited_by` are NULL — honest "system-seeded, no operator authored it".
    """
    for pillar in seed_pillars():
        # Present when a top-level page holds the slug OR already mounts the module (B-1,
        # v1.1.6 review): a pillar renamed under 0501 (`/blog` → `/portfolio`) is still the
        # module's pillar, so a slug-only check would seed a second mount on the next boot.
        existing = (
            await session.execute(
                select(Page.id)
                .where(
                    Page.parent_id.is_(None),
                    or_(
                        Page.slug == pillar.slug,
                        and_(
                            Page.page_mode == "module",
                            Page.module_key == pillar.module_key,
                        ),
                    ),
                )
                .limit(1)
            )
        ).first()
        if existing is not None:
            # Already present (seeded on an earlier boot, renamed, or an adopted page) — never
            # overwrite.
            continue

        # Append after any existing top-level, non-home pages — same next-sort rule the
        # create route uses (routers/pages.py), so the pillar lands last in the header.
        next_sort = (
            await session.execute(
                select(func.coalesce(func.max(Page.sort_order), -1)).where(
                    Page.parent_id.is_(None), Page.is_home.is_(False)
                )
            )
        ).scalar_one() + 1

        session.add(
            Page(
                slug=pillar.slug,
                title=pillar.title,
                # A module page mounts the module and ignores its own body at render
                # (ADR-0029); the buffers stay empty. content_mode keeps its 'blocks'
                # default (harmless — unused in module mode).
                page_mode="module",
                module_key=pillar.module_key,
                nav_area=pillar.nav_area,
                status=pillar.status,
                is_home=False,
                parent_id=None,
                sort_order=next_sort,
                # No operator authored a system seed — honest NULL (the column is nullable
                # for exactly this "unknown / not operator-created" case).
                author=None,
                last_edited_by=None,
            )
        )
        await session.commit()


# ----- ensure_seed_media (ALBUM-07) -----------------------------------------
#
# Give the REFERENCE instance real photographs on its album cards, so the feature can
# be evaluated against actual images instead of typographic placeholders.
#
# WHAT THIS IS NOT: it is not a client feature. These images NEVER ship in client work
# (John, 2026-07-26) — a generated client instance gets an EMPTY `seed_media/` directory
# and this function no-ops on its first boot and every boot after. The bytes reach an
# instance only when the scaffold is run with `--seed-media`, which is a JHC
# reference/demo build. Client instances render the typographic covers ALBUM-03 ships,
# and client tests run on their own data.
#
# WHY THIS IS NOT A MIGRATION — the mistake this design avoids. Setting
# `pages.thumbnail_media_id` from a migration would run in EVERY instance, including
# every client one, pointing each seeded child at a media row whose bytes do not exist
# there. That is a broken image on a client's live site: strictly worse than the
# typographic cover it replaced, and invisible until someone loads the page. The
# thumbnail assignment therefore lives HERE, in the same gated step as the bytes, so
# the pointer cannot outlive the thing it points at.
#
# IDEMPOTENT, INSERT-IF-ABSENT, NEVER AN OVERWRITE — the same posture as the two seeds
# above. Presence is keyed on the deterministic media id, so a second boot is a no-op;
# an operator who deletes a seeded image, replaces it, or clears a child's cover keeps
# that change across reboots (PP-8: a seed never regresses finished work).

#: Namespace for the deterministic seed-media UUIDs. A fixed namespace + the filename
#: yields the SAME id on every boot and every instance, which is what makes both the
#: presence check and the thumbnail mapping stable without storing extra state.
_SEED_MEDIA_NAMESPACE = uuid.UUID("6f9619ff-8b86-d011-b42d-00c04fc964ff")

#: Which seeded child gets which image, by page slug → seed filename. Two of the four
#: album children are covered; the other two are deliberately left coverless so the
#: reference instance also demonstrates the constant-form typographic cover (Jony,
#: ALBUM-03) — both are real editorial states and the default shows both.
_SEED_COVERS: dict[str, str] = {
    "billie-night": "gallery_2_hermann.webp",
    "the-band-sessions": "gallery_6_band.webp",
}


def _seed_media_id(filename: str) -> uuid.UUID:
    """The stable id for a seed image — same input, same id, every boot."""
    return uuid.uuid5(_SEED_MEDIA_NAMESPACE, filename)


async def ensure_seed_media(session: AsyncSession, settings: Settings) -> None:
    """Seed the reference instance's cover images, if any are present. No-op otherwise.

    Called once at app startup (see `main.py`'s lifespan), after the pillar seed. Reads
    `SEED_MEDIA_DIR`; a missing or empty directory — every client instance — returns
    immediately, so the lifespan stays byte-identical in effect for client builds.

    Never raises. A seed image that cannot be read, sniffed, or stored is skipped with a
    log line and the boot continues: an instance that will not start is far worse than
    one showing typographic covers (Orly, ALBUM-07). The whole function is wrapped for
    the same reason — this is a cosmetic seed, and it must never be able to take down
    an instance.
    """
    try:
        seed_dir = Path(settings.SEED_MEDIA_DIR)
        if not seed_dir.is_dir():
            return
        # Sorted for determinism: the same directory always seeds in the same order.
        files = sorted(p for p in seed_dir.iterdir() if p.is_file() and not p.name.startswith("."))
        if not files:
            return  # the client-instance path — an empty directory is the default

        storage = get_storage(settings)
        seeded: dict[str, uuid.UUID] = {}

        for path in files:
            media_id = _seed_media_id(path.name)
            existing = (
                await session.execute(
                    select(Media.storage_key).where(Media.id == media_id)
                )
            ).scalar_one_or_none()
            if existing is not None:
                # The ROW is already seeded, so this is not a first boot: never insert
                # again, never touch the covers (deliberately not added to `seeded`).
                #
                # But the BYTES are a separate question from the row, and conflating the
                # two is a bug this cost us a truth-pass to find. `docker compose down -v`
                # wipes the media volume while the database — a bind mount locally, and a
                # separately-restored volume in production — survives. The rows then point
                # at files that no longer exist and every cover 404s, which is exactly the
                # broken-image state this story exists to avoid (AC-A7.03).
                #
                # So: if the row's file is missing, restore it. Absent-file, not
                # absent-row, is the right presence check for the bytes.
                if not storage.exists(existing):
                    # Through the same door as the first seed (BACKLOG-0514): stripped.
                    restored = admit_image(path.read_bytes())
                    if restored is not None:
                        storage.save(existing, BytesIO(restored[0]), restored[1])
                        logger.info("restored missing seed media bytes for %s", path.name)
                continue

            admitted = admit_image(path.read_bytes())
            if admitted is None:
                # Not a raster image we accept, or one the metadata strip cannot walk. Skip it
                # rather than store bytes upload would refuse: the same door (BACKLOG-0514).
                logger.warning("seed media %s is not a supported image; skipped", path.name)
                continue
            data, content_type, ext = admitted

            # Same storage-key shape the upload path produces (`media/{slug}-{uuid}.{ext}`),
            # so a seeded row is indistinguishable from an uploaded one to the library,
            # the picker, and the crop route — that is the whole point of seeding rows
            # rather than special-casing a "seed image" anywhere downstream.
            slug = _slugify_seed(path.stem)
            storage_key = f"media/{slug}-{media_id}.{ext}" if slug else f"media/{media_id}.{ext}"
            storage.save(storage_key, BytesIO(data), content_type)
            seed_dims = probe_dimensions(data)
            session.add(
                Media(
                    id=media_id,
                    filename=path.name,
                    content_type=content_type,
                    size_bytes=len(data),
                    storage_key=storage_key,
                    width=seed_dims[0] if seed_dims else None,
                    height=seed_dims[1] if seed_dims else None,
                )
            )
            seeded[path.name] = media_id

        await session.commit()

        # A reference build also carries the DEMO PAGES the covers hang on. Migration 0035
        # removed them from the client seed (they were JHC's own service list, published
        # in a client's header nav); they belong to the demo instance, not to client work.
        # Recreated here, behind the same gate as the images, so "demonstrate the feature
        # in seed data" stays true on the instance whose job is demonstrating it.
        await _ensure_reference_pages(session)

        # Point the seeded children at their covers — ONLY for images created on THIS
        # boot (`seeded` holds exactly those). The media row's existence is the
        # "already seeded" marker, so the assignment happens once, on the first boot,
        # and never again.
        #
        # Keying on the PAGE's current cover instead would be wrong, and subtly: an
        # author who clears a cover (choosing the typographic card — a real editorial
        # decision) would find the photograph back after the next restart. That is the
        # PP-8 regression this whole seed posture exists to prevent, and it is what an
        # earlier draft of this function actually did until a test caught it.
        for slug, filename in _SEED_COVERS.items():
            cover_id = seeded.get(filename)
            if cover_id is None:
                continue
            # Scoped to the demo pillar's CHILDREN, not "any page with this slug".
            # Slugs are unique per parent, not globally (UPM-01), so a by-slug lookup
            # can legitimately match more than one row — and `scalar_one_or_none` raises
            # on that. A cosmetic seed must not be the thing that breaks on a client's
            # page happening to be called `web-design`.
            page = (
                await session.execute(
                    select(Page).where(
                        Page.slug == slug,
                        Page.thumbnail_media_id.is_(None),
                        Page.parent_id.in_(
                            select(Page.id).where(
                                Page.slug == _REFERENCE_PILLAR[0],
                                Page.parent_id.is_(None),
                            )
                        ),
                    )
                )
            ).scalar_one_or_none()
            if page is None:
                # No such page, or the author already gave it a cover. Either way,
                # nothing here is ours to change.
                continue
            page.thumbnail_media_id = str(cover_id)
        await session.commit()
    except Exception:  # a cosmetic seed must never break a boot
        logger.exception("seed media step failed; continuing without seeded covers")


#: The demo pillar + children a reference build shows the album card grid with. Slugs
#: match `_SEED_COVERS` above. Client instances never see these (migration 0035).
#:
#: These are EMBER & RYE pages, not JHC's own service list. Until 2026-07-29 this seeded
#: `services` + web-design / brand-identity / seo-content — the agency's services, on the
#: instance whose job is to demonstrate a restaurant. Worse, `tools/showcase/seed_showcase.py`
#: opened by DELETING all four before authoring the real site, so two seeds fought over the
#: same page tree and the loser left cruft behind if the seeder never ran. One reference
#: brand, seeded once: the slugs below are exactly the album the showcase seeder authors,
#: so bootstrap and the seeder now agree instead of undoing each other.
_REFERENCE_PILLAR = ("our-story", "Our Story", "A supper club with a house band.")
_REFERENCE_CHILDREN = [
    (
        "billie-night",
        "Billie Night and the Fantabulous Blue bottles",
        "The long-title card — it exercises the two-line clamp on the album grid.",
    ),
    ("miles-after-hours", "Miles After Hours", "Late sets, low light, the second pour."),
    ("the-band-sessions", "The Band Sessions", "Thursday nights, the regulars, the room."),
    ("winter-sessions", "Winter Sessions", "Short days, long dinners, the hearth lit."),
]


#: The Text Hero demo page (HERO-02). A reference build is where feature demonstration
#: lives — migration 0035 is emphatic that a CLIENT instance must not boot carrying JHC's
#: copy, and a hero is the most visible page on a site, so this is the last place to put
#: a demo on client work.
#:
#: It fills all five slots so the layout is exercised end to end: kicker, display
#: headline, two paragraphs, a button, and a panel beside the copy. The panel is HTML +
#: SCSS and deliberately NO JavaScript — the slot's js buffer is the one we hand the CSP
#: nonce, and there is no reason for a seed to demonstrate that particular capability
#: when the box renders identically without it.
_REFERENCE_TEXT_HERO_SLUG = "from-the-founder"
_REFERENCE_TEXT_HERO = {
    "eyebrow": "From the founder",
    "headline": "Every site we build is made to be handed over.",
    "body": (
        "Small businesses are handed sites they cannot edit, on platforms they do not "
        "control, by agencies they cannot reach. We think that is backwards.\n\n"
        "So the work ships with its own editor, its own backups, and a page you can "
        "change on a Tuesday afternoon without calling anyone."
    ),
    "cta": {"type": "cta", "label": "See how we work", "href": "/services"},
    "code": {
        "type": "code",
        "html": (
            '<div class="panel">'
            "<p class=\"panel__kicker\">What you get</p>"
            "<ul><li>Your own editor</li><li>Nightly backups</li>"
            "<li>Pages that load in under a second</li></ul>"
            "</div>"
        ),
        "js": "",
        "scss": (
            ".panel { background: rgba(255,255,255,0.1); border-radius: 6px; "
            "padding: 1.5rem; backdrop-filter: blur(6px); "
            ".panel__kicker { margin: 0 0 0.75rem; font-weight: 600; "
            "letter-spacing: 0.06em; } "
            "ul { margin: 0; padding-left: 1.1rem; line-height: 1.9; } }"
        ),
    },
}


def _demo_blocks(heading: str, body: str) -> list[dict[str, object]]:
    """One Panels Section — the same shape the editor emits, so a demo page is a normal
    page an author can edit, not a special case."""
    return [
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": heading}]},
            "content": [{"type": "p", "inlines": [{"text": body}]}],
        }
    ]


async def _ensure_reference_pages(session: AsyncSession) -> None:
    """Create the demo pillar and its children if absent. Insert-if-absent, never an
    overwrite — the same posture as every other seed here, so a demo instance whose
    pages have been edited keeps those edits across reboots."""
    slug, title, blurb = _REFERENCE_PILLAR
    pillar = (
        await session.execute(
            select(Page).where(Page.slug == slug, Page.parent_id.is_(None))
        )
    ).scalar_one_or_none()
    if pillar is None:
        next_sort = (
            await session.execute(
                select(func.coalesce(func.max(Page.sort_order), -1)).where(
                    Page.parent_id.is_(None), Page.is_home.is_(False)
                )
            )
        ).scalar_one() + 1
        pillar = Page(
            slug=slug,
            title=title,
            html="",
            js="",
            scss="",
            content_mode="blocks",
            blocks=_demo_blocks(title, blurb),
            nav_area="header",
            status="published",
            is_home=False,
            parent_id=None,
            sort_order=next_sort,
        )
        session.add(pillar)
        await session.flush()

    for i, (child_slug, child_title, child_blurb) in enumerate(_REFERENCE_CHILDREN):
        exists = (
            await session.execute(
                select(Page.id).where(Page.slug == child_slug, Page.parent_id == pillar.id)
            )
        ).scalar_one_or_none()
        if exists is not None:
            continue
        session.add(
            Page(
                slug=child_slug,
                title=child_title,
                html="",
                js="",
                scss="",
                content_mode="blocks",
                blocks=_demo_blocks(child_title, child_blurb),
                status="published",
                is_home=False,
                parent_id=pillar.id,
                sort_order=i,
            )
        )

    # The Text Hero demo (HERO-02). Same insert-if-absent posture as everything above:
    # an edited demo page keeps its edits across reboots, and a client instance — which
    # never reaches this function at all — never sees it.
    hero_exists = (
        await session.execute(
            select(Page.id).where(
                Page.slug == _REFERENCE_TEXT_HERO_SLUG, Page.parent_id.is_(None)
            )
        )
    ).scalar_one_or_none()
    if hero_exists is None:
        next_sort = (
            await session.execute(
                select(func.coalesce(func.max(Page.sort_order), -1)).where(
                    Page.parent_id.is_(None), Page.is_home.is_(False)
                )
            )
        ).scalar_one() + 1
        session.add(
            Page(
                slug=_REFERENCE_TEXT_HERO_SLUG,
                title="From the Founder",
                html="",
                js="",
                scss="",
                content_mode="blocks",
                # The hero is the arrival; the page still carries a normal Panels body
                # below it, which is what a real Text Hero page looks like.
                blocks=_demo_blocks(
                    "How the handover works",
                    "You get the keys, the backups, and a walkthrough. Then it is yours.",
                ),
                hero_layout="text_hero",
                hero_text=_REFERENCE_TEXT_HERO,
                nav_area="header",
                status="published",
                is_home=False,
                parent_id=None,
                sort_order=next_sort,
            )
        )
    await session.commit()


def _slugify_seed(stem: str) -> str:
    """`gallery_2_hermann` → `gallery-2-hermann`: the path-safe half of a storage key.

    Deliberately narrow — seed filenames are ours, not user input — but it still
    strips to `[a-z0-9-]` so a key can never carry a path separator.
    """
    return re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")


async def backfill_media_dimensions(session: AsyncSession, settings: Settings) -> dict[str, int]:
    """Populate `media.width`/`height` for rows that have none (MEDIA-DIM).

    Idempotent, bounded, and it never raises. Selects only `WHERE width IS NULL`, so it
    is a no-op on every boot after the first. Measured on a real 122-image library:
    ~20 ms for the whole library, header-only.

    IT COMMITS ITS OWN WORK, like every other seed in this file (Orly, F-1). It used to
    ride on the lifespan's single trailing `session.commit()`, four steps later — which
    made "resumes cleanly if interrupted" false: an interrupted boot committed nothing and
    the next boot repeated the entire library. On a large library over the network storage
    backend that is a boot loop which never makes progress.

    "Zero work on later boots" holds for rows that POPULATED. A row whose bytes are
    missing or undecodable keeps NULL by design, so it is re-read on every boot,
    permanently — in a DR scenario where the media volume is lost, that is N storage reads
    per boot for the life of the instance. Honest, and the alternative (a "tried and
    failed" marker) would be a second piece of state to keep true.

    Runs from TWO callers, deliberately: the startup lifespan, which is how every
    already-deployed client instance gets its existing rows populated on its next deploy
    with no operator step and no runbook anybody has to remember; and
    `scripts/backfill_media_dimensions.py`, for an operator who wants it now without a
    restart and wants the counts on stdout.

    Three honest per-row outcomes, all counted, none fatal:

      populated   — bytes read, header decoded, pair written.
      missing     — storage has no bytes for that key. Leaves NULL. This is a real
                    condition the portability exporter already models as
                    `media_missing_bytes`, not a hypothetical.
      undecodable — bytes present but `probe_dimensions` refused them (bomb bound,
                    format allowlist, or a corrupt header). Leaves NULL.

    A NULL row renders with NO width/height attributes — today's markup exactly. Never a
    guessed default: a wrong ratio on a logo wall visibly squashes a wordmark on first
    paint, which is worse than the reflow it was meant to fix (PQ-5).

    Follows the rule the seed block above it already states: a provenance backfill must
    not be able to stop an instance from starting, so storage or decode failures are
    logged and counted rather than propagated.
    """
    counts = {"populated": 0, "missing": 0, "undecodable": 0}
    try:
        rows = (
            await session.execute(select(Media).where(Media.width.is_(None)))
        ).scalars().all()
    except Exception:  # pragma: no cover — a query failure must not stop boot
        logger.exception("media dimension backfill could not read the media table; skipped")
        return counts
    if not rows:
        return counts

    storage = get_storage(settings)
    for record in rows:
        try:
            with storage.open(record.storage_key) as handle:
                data = handle.read()
        except FileNotFoundError:
            counts["missing"] += 1
            logger.warning(
                "media %s has no stored bytes (%s); dimensions left unknown",
                record.id,
                record.storage_key,
            )
            continue
        except Exception:
            # NOT no-cover (Orly, F-7): this is the branch a path-traversing `storage_key`
            # takes — `LocalStorage._resolve` raises ValueError for a key that escapes
            # MEDIA_ROOT, including through a symlink. Foreseeable, defensive, and tested
            # in tests/test_media_dimensions_hardening.py, not a backend quirk.
            counts["missing"] += 1
            logger.exception(
                "media %s could not be read from storage; dimensions left unknown", record.id
            )
            continue
        dimensions = probe_dimensions(data)
        if dimensions is None:
            counts["undecodable"] += 1
            logger.warning(
                "media %s (%s) is not a decodable image; dimensions left unknown",
                record.id,
                record.filename,
            )
            continue
        record.width, record.height = dimensions
        counts["populated"] += 1

    if counts["populated"]:
        # Commit HERE rather than leaving it to the lifespan's trailing commit — see the
        # docstring. Failure to persist must not be fatal either: the next boot simply
        # redoes the pass.
        try:
            await session.commit()
        except Exception:  # pragma: no cover — a commit failure must not stop boot
            logger.exception("media dimension backfill could not commit; will retry next boot")
            await session.rollback()
            counts["populated"] = 0

    if any(counts.values()):
        logger.info(
            "media dimension backfill: %d populated, %d missing bytes, %d undecodable",
            counts["populated"],
            counts["missing"],
            counts["undecodable"],
        )
    return counts
