"""PORT-01 — the Path P importer (ADR-0053).

Every test here is an acceptance criterion from `docs/prd/stories/PORT-01-the-importer.md`.
The theme is that the importer must REFUSE rather than approximate: a lossy import that
reports success is the failure this whole path exists to prevent (PQ-5, PP-8).
"""

from __future__ import annotations

import hashlib
import json
import uuid
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.canonical import EXPORT_SCHEMA_VERSION
from core.portability.export import CLI_OPERATOR, build_export, write_export
from core.portability.importer import (
    ImportRefused,
    apply_import,
    read_export,
    verify_importable,
)
from models.media import Media
from models.pages import Page
from models.site_settings import SiteSettings
from models.tags import Tag
from models.users import User


def _write_export_dir(tmp_path: Path, export: dict[str, Any], media: dict[str, bytes]) -> Path:
    """Build an export directory by hand, so a test can make it wrong on purpose."""
    out = tmp_path / "export"
    (out / "media").mkdir(parents=True, exist_ok=True)
    for digest, data in media.items():
        (out / "media" / digest).write_bytes(data)
    (out / "export.json").write_text(json.dumps(export, indent=2, sort_keys=True))
    return out


def _minimal_export(**overrides: Any) -> dict[str, Any]:
    """A valid, empty export for THIS instance.

    `modules` is populated from `INSTALLED_MODULES` rather than left as `{}`. An export
    that fails to mention an installed module is a refusal (AC-7) — correctly — so a
    hardcoded empty dict makes every "this should pass" test fail the moment the suite
    runs in an instance that has modules. It did: these tests were green in
    `templates/backend`, which installs none, and red in a vendored run. Green-by-absence.
    """
    from core.modules import INSTALLED_MODULES

    export: dict[str, Any] = {
        "schema_version": EXPORT_SCHEMA_VERSION,
        "exported_at": "2026-08-06T00:00:00Z",
        "content": {
            "pages": [],
            "media": [],
            "tags": [],
            "redirects": [],
            "users": [],
            "site_settings": None,
            "page_tags": [],
            "page_media": [],
        },
        "modules": {key: {} for key in INSTALLED_MODULES},
        "modules_installed": sorted(INSTALLED_MODULES),
        "media_missing_bytes": [],
    }
    export.update(overrides)
    return export


async def _counts(session: AsyncSession) -> tuple[int, int, int]:
    return (
        await session.scalar(select(func.count()).select_from(Page)) or 0,
        await session.scalar(select(func.count()).select_from(Media)) or 0,
        await session.scalar(select(func.count()).select_from(User)) or 0,
    )


# --- AC-1: unknown block types are refused, never dropped -------------------


@pytest.mark.asyncio
async def test_unknown_block_type_is_refused_and_named(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    export = _minimal_export()
    export["content"]["pages"] = [
        {
            "id": str(uuid.uuid4()),
            "slug": "about",
            "title": "About",
            "blocks": [{"type": "hologram", "content": "from a future Tailor"}],
        }
    ]
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)

    assert any("hologram" in r for r in caught.value.reasons)
    assert any("about" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_a_refused_import_writes_nothing(db_session: AsyncSession, tmp_path: Path) -> None:
    """The refusal must land before any write, not part-way through one."""
    before = await _counts(db_session)

    export = _minimal_export()
    export["content"]["pages"] = [
        {"id": str(uuid.uuid4()), "slug": "x", "title": "X", "blocks": [{"type": "nope"}]}
    ]
    export["content"]["tags"] = [{"id": str(uuid.uuid4()), "slug": "t", "name": "T"}]
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused):
        await verify_importable(db_session, export, src)

    assert await _counts(db_session) == before
    assert (await session_tag_count(db_session)) == 0


async def session_tag_count(session: AsyncSession) -> int:
    return await session.scalar(select(func.count()).select_from(Tag)) or 0


@pytest.mark.asyncio
async def test_a_known_block_type_passes(db_session: AsyncSession, tmp_path: Path) -> None:
    """The negative test is only meaningful if the positive one holds.

    `{"type": "section"}` is the minimal valid Section — `headline` is born-occupied and
    `content` may be empty at save (ADR-0024 C-1), both by default_factory. SectionBlock
    is `extra="forbid"`, so this also pins that a real block is validated by the product's
    own schema rather than by a name check that would wave anything through.
    """
    export = _minimal_export()
    export["content"]["pages"] = [
        {
            "id": str(uuid.uuid4()),
            "slug": "about",
            "title": "About",
            "blocks": [{"type": "section"}],
        }
    ]
    src = _write_export_dir(tmp_path, export, {})
    await verify_importable(db_session, export, src)  # must not raise


# --- AC-9: schema_version ---------------------------------------------------


@pytest.mark.asyncio
async def test_an_export_from_the_future_is_refused(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    export = _minimal_export(schema_version=EXPORT_SCHEMA_VERSION + 1)
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)

    assert any("newer than this Tailor" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_a_missing_schema_version_is_refused(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    export = _minimal_export()
    del export["schema_version"]
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)

    assert any("schema_version" in r for r in caught.value.reasons)


# --- AC-3 / AC-5: media bytes ----------------------------------------------


@pytest.mark.asyncio
async def test_media_missing_its_bytes_is_refused(db_session: AsyncSession, tmp_path: Path) -> None:
    export = _minimal_export()
    export["content"]["media"] = [
        {
            "id": str(uuid.uuid4()),
            "filename": "hero.jpg",
            "content_type": "image/jpeg",
            "size_bytes": 3,
            "storage_key": "media/hero.jpg",
            "sha256": hashlib.sha256(b"abc").hexdigest(),
        }
    ]
    src = _write_export_dir(tmp_path, export, {})  # no bytes written

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)

    assert any("missing its bytes" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_corrupt_media_is_refused(db_session: AsyncSession, tmp_path: Path) -> None:
    """The file is present but is not what it claims to be."""
    digest = hashlib.sha256(b"the original").hexdigest()
    export = _minimal_export()
    export["content"]["media"] = [
        {
            "id": str(uuid.uuid4()),
            "filename": "hero.jpg",
            "content_type": "image/jpeg",
            "size_bytes": 9,
            "storage_key": "media/hero.jpg",
            "sha256": digest,
        }
    ]
    src = _write_export_dir(tmp_path, export, {digest: b"something else entirely"})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)

    assert any("corrupt" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_export_recorded_missing_bytes_is_refused(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The export already knew. The import is where that knowledge has to bite."""
    export = _minimal_export(media_missing_bytes=["abc (ghost.jpg, key=media/ghost.jpg)"])
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("already gone at export time" in r for r in caught.value.reasons)

    # ...and the escape hatch is explicit, never the default.
    await verify_importable(db_session, export, src, allow_missing_media=True)


# --- AC-8: a non-empty target is refused ------------------------------------


@pytest.mark.asyncio
async def test_non_empty_target_is_refused_without_replace(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    db_session.add(Page(slug="existing", title="Existing", status="draft", blocks=[]))
    await db_session.commit()

    export = _minimal_export()
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("not empty" in r for r in caught.value.reasons)

    # --replace is the only way through, and it is explicit.
    await verify_importable(db_session, export, src, replace=True)


# --- AC-2 / AC-6: what actually lands ---------------------------------------


@pytest.mark.asyncio
async def test_round_trip_preserves_uuids_and_password_hashes(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The narrow, in-process version of PORT-02's proof.

    Not a substitute for it — that one crosses two real instances — but it pins the two
    properties that silently break everything if they drift: ids are not remapped, and a
    user arrives able to log in.
    """
    page_id = uuid.uuid4()
    user_id = uuid.uuid4()
    db_session.add(Page(id=page_id, slug="about", title="About", status="published", blocks=[]))
    db_session.add(
        User(
            id=user_id,
            email="editor@example.com",
            first_name="E",
            last_name="D",
            password_hash="$2b$12$notarealhashbutthecorrectshapeforatest000000000000000000",
            role="editor",
            status="active",
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)

    # Wipe, then import back into the same (now empty) database.
    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()

    page = await db_session.get(Page, page_id)
    user = await db_session.get(User, user_id)
    assert page is not None, "the page did not come back under its own id"
    assert page.slug == "about"
    assert user is not None, "the user did not come back under its own id"
    # `password_hash` is nullable by design (a provisioned-but-not-yet-activated account
    # is `NULL` — models/users.py). Round-tripping an ACTIVE user must bring the hash
    # back, so a None here is a genuine import failure, not a typing formality.
    assert user.password_hash is not None, "the user came back with no password hash"
    assert user.password_hash.startswith("$2b$"), "the bcrypt hash did not survive"
    assert user.role == "editor"


@pytest.mark.asyncio
async def test_tag_feature_variant_travels(db_session: AsyncSession, tmp_path: Path) -> None:
    """BACKLOG-0505 — an image-led tag stays image-led through an export and import."""
    tag_id = uuid.uuid4()
    db_session.add(
        Tag(
            id=tag_id,
            slug="pieces",
            name="Pieces",
            feature_layout=True,
            feature_variant="image-led",
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    rows = {t["slug"]: t for t in export["content"]["tags"]}
    assert rows["pieces"]["feature_variant"] == "image-led"

    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    back = await db_session.get(Tag, tag_id)
    assert back is not None and back.feature_variant == "image-led"


@pytest.mark.asyncio
async def test_card_aspect_and_area_served_travel(db_session: AsyncSession, tmp_path: Path) -> None:
    """v1.1.6 review m-3 — BACKLOG-0499's card_aspect and 0500's area_served, carried through a
    real export and import. Both are changed in the database after the export, so the values
    read back can only have come from the import."""
    page_id = uuid.uuid4()
    db_session.add(Page(id=page_id, slug="films", title="Films", card_aspect="16:9"))
    db_session.add(SiteSettings(id=1, site_title="Site", area_served="Worldwide"))
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    page = await db_session.get(Page, page_id)
    settings = await db_session.get(SiteSettings, 1)
    assert page is not None and settings is not None
    page.card_aspect, settings.area_served = "1:1", "Nowhere"
    await db_session.commit()

    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    back = await db_session.get(Page, page_id)
    assert back is not None and back.card_aspect == "16:9"
    back_settings = await db_session.get(SiteSettings, 1)
    assert back_settings is not None and back_settings.area_served == "Worldwide"


@pytest.mark.asyncio
async def test_tag_feature_lightbox_travels_and_an_older_export_imports_it_null(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """BACKLOG-0503 — a tag's lightbox-off travels; an export without the key imports NULL,
    which the API reads as on (the default), never a refusal."""
    tag_id = uuid.uuid4()
    db_session.add(
        Tag(id=tag_id, slug="notes", name="Notes", feature_layout=True, feature_lightbox=False)
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    rows = {t["slug"]: t for t in export["content"]["tags"]}
    assert rows["notes"]["feature_lightbox"] is False

    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    back = await db_session.get(Tag, tag_id)
    assert back is not None and back.feature_lightbox is False

    older = json.loads(json.dumps(export))
    for row in older["content"]["tags"]:
        row.pop("feature_lightbox")
    await apply_import(db_session, older, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    again = await db_session.get(Tag, tag_id)
    assert again is not None and again.feature_lightbox is None


@pytest.mark.asyncio
async def test_tag_feature_layout_travels_and_an_older_export_imports_it_null(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """BACKLOG-0403 — the flag decides which template a post renders, so it travels: the export
    carries it and the import brings it back. A v1.0.8 export has no such key on its tag rows;
    that still imports, with the flag NULL (= off, ADR-0109) — never a refusal and never a
    guessed true."""
    flagged_id, plain_id = uuid.uuid4(), uuid.uuid4()
    db_session.add(Tag(id=flagged_id, slug="podcast", name="Podcast", feature_layout=True))
    db_session.add(Tag(id=plain_id, slug="events", name="Events"))
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    rows = {t["slug"]: t for t in export["content"]["tags"]}
    assert rows["podcast"]["feature_layout"] is True
    assert rows["events"]["feature_layout"] is None

    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    flagged = await db_session.get(Tag, flagged_id)
    assert flagged is not None and flagged.feature_layout is True

    # An older export: the tag rows simply lack the key.
    older = json.loads(json.dumps(export))
    for row in older["content"]["tags"]:
        row.pop("feature_layout")
    await apply_import(db_session, older, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    back = await db_session.get(Tag, flagged_id)
    assert back is not None, "the tag did not come back under its own id"
    assert back.feature_layout is None


@pytest.mark.asyncio
async def test_review_submissions_round_trip_and_older_exports_still_import(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """BACKLOG-0182 — the review INBOX travels. An approved on-site review is in two stores:
    its feed record (in `site_settings.feeds`, which travelled) and its submission row (who
    decided, when, the note — which did not), so a rebuild put it on the page and lost it from
    the Reviews tab; a pending one was gone outright. AC-0182.1/.2: the export carries N rows,
    the import brings N back with every column equal. AC-0182.4: an export from before the
    table travelled (no key) still imports and reports `absent in source`, not 0. An orphan
    (a submission whose page is not in the export) is reported and skipped, never a FK error.
    """
    from datetime import UTC, datetime

    from models.feed_review_submission import FeedReviewSubmission

    page_id = uuid.uuid4()
    db_session.add(Page(id=page_id, slug="oil", title="Oil", status="published", blocks=[]))
    # FeedReviewSubmission has a FK to pages but no relationship(), so the unit of work does not
    # order the two INSERTs. SQLite never enforced the FK; Postgres refused (BACKLOG-0260).
    await db_session.flush()
    approved_id, pending_id = uuid.uuid4(), uuid.uuid4()
    decided = datetime(2026, 9, 20, 15, 0, tzinfo=UTC)
    db_session.add(
        FeedReviewSubmission(
            id=approved_id,
            feed_name="reviews",
            page_id=page_id,
            author_name="Dana",
            rating=5,
            text="Great.",
            ip_hash="h1",
            status="approved",
            decided_at=decided,
            decided_by="editor@example.com",
            decision_note="lovely",
            verified=True,
        )
    )
    db_session.add(
        FeedReviewSubmission(
            id=pending_id,
            feed_name="reviews",
            page_id=page_id,
            author_name="Priya",
            rating=4,
            text="Good.",
            ip_hash="h2",
            status="pending",
            verified=False,
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    rows = export["content"]["feed_review_submissions"]
    assert len(rows) == 2, "AC-0182.1 — both submissions are in the export"

    written = await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    assert written["feed_review_submissions"] == 2
    back = await db_session.get(FeedReviewSubmission, approved_id)
    assert back is not None and back.status == "approved"
    assert back.decided_by == "editor@example.com" and back.decision_note == "lovely"
    assert back.decided_at is not None and back.decided_at.replace(tzinfo=UTC) == decided
    assert back.verified is True
    assert (await db_session.get(FeedReviewSubmission, pending_id)) is not None

    # AC-0182.4 — an older export has no such key: import proceeds and says so in words.
    content_without = {k: v for k, v in export["content"].items() if k != "feed_review_submissions"}
    older = {**export, "content": content_without}
    written = await apply_import(db_session, older, tmp_path / "out", replace=True)
    await db_session.commit()
    assert "feed_review_submissions" not in written
    assert written["feed_review_submissions: absent in source"] == 0
    assert (await db_session.get(FeedReviewSubmission, approved_id)) is None

    # An orphan is skipped and counted out, not a FK error.
    orphaned = json.loads(json.dumps(export))
    orphaned["content"]["feed_review_submissions"][0]["page_id"] = str(uuid.uuid4())
    written = await apply_import(db_session, orphaned, tmp_path / "out", replace=True)
    await db_session.commit()
    assert written["feed_review_submissions"] == 1


@pytest.mark.asyncio
async def test_a_blank_source_export_preserves_the_targets_site_settings(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """BACKLOG-0102. `site_settings` is a singleton (`CHECK (id = 1)`), not a collection — an
    export whose own `site_settings` is null (because ITS source instance had none at export
    time, upstream in a rebuild chain) must not blank a target that already has one filled in.
    This is the exact shape of loss John traced on bih-28: not a single bad import, but a null
    that, once introduced anywhere in a chain, propagates forward silently and is
    indistinguishable from "nobody ever filled this in".

    Reachable in ordinary use, not just by fault injection: the test DB itself starts with
    ZERO `site_settings` rows (`Base.metadata.create_all` does not run the migration's seed
    INSERT — `conftest.py`), so any export built from an instance that never had one — a
    fresh scaffold nobody has opened `/api/site-settings` on yet — carries exactly this null.
    """
    db_session.add(
        SiteSettings(
            id=1,
            site_title="Bloom Integrated Health",
            contact_email="hello@bloomhealth.example",
            contact_phone="555-0100",
            address_line1="123 Main St",
            address_city="Portland",
            address_region="OR",
            address_postal_code="97201",
            address_country="US",
            brand_primary="#0C4777",
        )
    )
    await db_session.commit()

    export = _minimal_export()  # "site_settings": None by construction — see _minimal_export
    src = _write_export_dir(tmp_path, export, {})

    await verify_importable(db_session, export, src, replace=True)
    written = await apply_import(db_session, export, src, replace=True)
    await db_session.commit()

    assert written["site_settings"] == 0, (
        "a blank source export must report 0 site_settings written, not silently claim success"
    )

    row = (await db_session.execute(select(SiteSettings))).scalars().first()
    assert row is not None, "the target's site_settings row was deleted and never replaced"
    assert row.site_title == "Bloom Integrated Health"
    assert row.contact_email == "hello@bloomhealth.example"
    assert row.address_city == "Portland"
    assert row.brand_primary == "#0C4777"


@pytest.mark.asyncio
async def test_site_settings_round_trips_when_the_export_carries_it(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The other half of BACKLOG-0102: replacing a target's site_settings in place must keep
    working exactly as before — the fix stops the blank case without weakening the normal one.
    """
    db_session.add(
        SiteSettings(
            id=1,
            site_title="Old Name",
            contact_email="old@example.com",
            brand_primary="#111111",
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "src", caller_role=CLI_OPERATOR)

    # A rebuild target is scaffolded fresh, not an empty table — give it DIFFERENT settings
    # before importing, so "the export's value landed" and "nothing changed" are distinguishable.
    await db_session.execute(delete(SiteSettings))
    db_session.add(SiteSettings(id=1, site_title="Placeholder", brand_primary="#1E2A38"))
    await db_session.commit()

    written = await apply_import(db_session, export, tmp_path / "src", replace=True)
    await db_session.commit()

    assert written["site_settings"] == 1
    row = (await db_session.execute(select(SiteSettings))).scalars().first()
    assert row is not None
    assert row.site_title == "Old Name"
    assert row.contact_email == "old@example.com"
    assert row.brand_primary == "#111111"


@pytest.mark.asyncio
async def test_an_on_site_review_record_keeps_its_source_through_a_round_trip(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-0185.4 — the record `append_to_feed` writes carries `source: "on-site"`; the
    site_settings row is one jsonb column, so it must come back byte-for-byte after an
    export → --replace import, or the rebuilt instance would list the review as imported
    (and 0185's delete would take the wrong path)."""
    record = {
        "id": "9f1c2e4a-0000-4000-8000-000000000185",
        "author_name": "John (test)",
        "rating": 4,
        "text": "Almost perfect in every way ;)",
        "published_at": "2026-09-18T00:00:00Z",
        "source_url": None,
        "image_url": None,
        "source": "on-site",
    }
    feed = {
        "name": "reviews-woman",
        "kind": "static",
        "feed_type": "reviews",
        "count": 6,
        "records": [record],
        "meta": {"source": "first_party", "rating_summary": {"average": 4.0, "total_count": 1}},
    }
    db_session.add(SiteSettings(id=1, site_title="Rockstar", feeds=[feed]))
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "src", caller_role=CLI_OPERATOR)
    await db_session.execute(delete(SiteSettings))
    db_session.add(SiteSettings(id=1, site_title="Placeholder"))
    await db_session.commit()

    await apply_import(db_session, export, tmp_path / "src", replace=True)
    await db_session.commit()

    row = (await db_session.execute(select(SiteSettings))).scalars().first()
    assert row is not None and row.feeds is not None
    stored = cast(list[dict[str, Any]], row.feeds)
    assert stored[0]["records"][0] == record


@pytest.mark.asyncio
async def test_media_dedup_keys_on_exact_filename(db_session: AsyncSession, tmp_path: Path) -> None:
    """Two distinct images legitimately called hero.jpg must both survive.

    Content-addressing in the export exists for this case; the import must not collapse
    them back together on the way in.
    """
    storage_a, storage_b = "media/a-hero.jpg", "media/b-hero.jpg"
    for key in (storage_a, storage_b):
        db_session.add(
            Media(
                filename="hero.jpg",
                content_type="image/jpeg",
                size_bytes=len(key),
                storage_key=key,
            )
        )
    await db_session.commit()

    export = await build_export(db_session, caller_role=CLI_OPERATOR)
    assert len([m for m in export["content"]["media"] if m["filename"] == "hero.jpg"]) == 2


# --- AC-7: an absent module exporter is a question, not a fact --------------


@pytest.mark.asyncio
async def test_absent_module_marker_is_refused_when_that_module_is_installed(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", ["ecom"])
    export = _minimal_export(modules={"ecom": {"__exporter__": "absent"}})
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("ecom" in r and "exported no" in r for r in caught.value.reasons)

    await verify_importable(db_session, export, src, allow_absent_modules=True)


@pytest.mark.asyncio
async def test_a_module_that_declares_it_owns_nothing_is_accepted(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`none-owned` is a declaration; `absent` is silence. Only silence refuses.

    Blog owns no tables — its posts are core `pages` (ADR-0039) — so it exports nothing
    forever, and that is correct. Treating it like a missing ecom exporter blocked every
    blog instance on PORT-03's first module round trip.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", ["blog"])
    export = _minimal_export(modules={"blog": {"__exporter__": "none-owned"}})
    src = _write_export_dir(tmp_path, export, {})

    await verify_importable(db_session, export, src)  # must not raise


@pytest.mark.asyncio
async def test_module_missing_entirely_is_refused_only_when_the_export_claimed_it(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """SUPERSEDED BY PORT-07, and kept because half of it is still load-bearing.

    This asserted that a module installed here and unmentioned by the export was refused,
    full stop. That single rule covered two different situations and refused both, which is
    what made a module UPGRADE — the paid tier change the price list sells — impossible.

    `modules_installed` is what tells them apart:

      the export DECLARED it and shipped no block  → truncated file → still refused, here
      the export never declared it                 → the source never had it → an upgrade

    The upgrade half now lives in `test_portability_permutations.py`, across all 64 pairs.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", ["ecom"])
    export = _minimal_export(modules={}, modules_installed=["ecom"])
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("carries no block for it" in r for r in caught.value.reasons)

    # The same shape WITHOUT the claim is an upgrade, and imports.
    export = _minimal_export(modules={}, modules_installed=[])
    src = _write_export_dir(tmp_path, export, {})
    await verify_importable(db_session, export, src)


# --- refusals are reported together -----------------------------------------


@pytest.mark.asyncio
async def test_every_reason_is_reported_at_once(db_session: AsyncSession, tmp_path: Path) -> None:
    """Fix-one-rerun-discover-the-next turns an import into a guessing game."""
    export = _minimal_export(schema_version=EXPORT_SCHEMA_VERSION + 1)
    export["content"]["pages"] = [
        {"id": str(uuid.uuid4()), "slug": "x", "title": "X", "blocks": [{"type": "nope"}]}
    ]
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)

    assert len(caught.value.reasons) >= 2


# --- page ordering: the bug PORT-02's first run caught ----------------------


def test_pages_are_ordered_parents_before_children() -> None:
    """`pages_updated_at_trigger` re-dates any row an UPDATE touches.

    So a parentless insert plus a second UPDATE pass for the links silently re-dates
    every page that has a parent — which is what the first round trip found. Inserting in
    dependency order means the trigger never fires.
    """
    from core.portability.importer import _ordered_pages

    # Annotated because the literal mixes `str` and `None` values: mypy joins them to
    # `object` and the row type then no longer matches `_ordered_pages`. The real rows are
    # decoded JSON, which is exactly `dict[str, Any]`.
    rows: list[dict[str, Any]] = [
        {"id": "c", "slug": "grandchild", "parent_id": "b"},
        {"id": "a", "slug": "root", "parent_id": None},
        {"id": "b", "slug": "child", "parent_id": "a"},
    ]
    order = [r["id"] for r in _ordered_pages(rows)]
    assert order.index("a") < order.index("b") < order.index("c")


def test_a_parent_outside_the_export_is_refused() -> None:
    """An incomplete hierarchy must not surface as an opaque FK error mid-import."""
    from core.portability.importer import _ordered_pages

    with pytest.raises(ImportRefused) as caught:
        _ordered_pages([{"id": "b", "slug": "orphan", "parent_id": "missing"}])
    assert any("not in this export" in r for r in caught.value.reasons)


def test_a_cycle_is_refused_and_names_the_pages() -> None:
    from core.portability.importer import _ordered_pages

    with pytest.raises(ImportRefused) as caught:
        _ordered_pages(
            [
                {"id": "a", "slug": "alpha", "parent_id": "b"},
                {"id": "b", "slug": "beta", "parent_id": "a"},
            ]
        )
    assert any("cycle" in r and "alpha" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_a_non_tailor_directory_is_refused(db_session: AsyncSession, tmp_path: Path) -> None:
    empty = tmp_path / "not-an-export"
    empty.mkdir()
    with pytest.raises(ImportRefused):
        read_export(empty)


# --- AC-5 (PORT-05): dropping a module must not lose its data silently ------


@pytest.mark.asyncio
async def test_dropping_a_module_with_data_is_refused(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The rebuild-on-a-different-config case, and the worst one.

    Rebuilding a shop without `ecom` used to import cleanly and leave every sellable,
    order and line item behind — exit 0, nothing said. The check only ever walked the
    TARGET's module list, so a module the export had and the target did not was never
    looked at.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", ["email"])
    export = _minimal_export(
        modules={
            "email": {"config": [], "consent": []},
            "ecom": {
                "transactions": [{"id": "1"}, {"id": "2"}],
                "sellable_ext": [{"page_id": "p"}],
            },
        }
    )
    src = _write_export_dir(tmp_path, export, {})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("3 row(s) of 'ecom'" in r for r in caught.value.reasons)
    assert any("--allow-dropped-modules" in r for r in caught.value.reasons)

    # Deliberate is fine. Silent is not.
    await verify_importable(db_session, export, src, allow_dropped_modules=True)


@pytest.mark.asyncio
async def test_dropping_a_module_that_carried_nothing_is_not_a_refusal(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nothing is lost, so there is nothing to warn about.

    A refusal that fires when no data is at stake teaches people to pass the override
    reflexively, which is how the override stops meaning anything.
    """
    monkeypatch.setattr("core.portability.importer.INSTALLED_MODULES", ["email"])
    export = _minimal_export(
        modules={
            "email": {"config": [], "consent": []},
            "blog": {"__exporter__": "none-owned"},
            "ecom": {"transactions": [], "sellable_ext": []},
        }
    )
    src = _write_export_dir(tmp_path, export, {})
    await verify_importable(db_session, export, src)  # must not raise


# --- Orly's BP-6 pass, 2026-08-06: an export is attacker-influenced input ---


def _png_bytes() -> bytes:
    """A real 1x1 PNG, so the sniffer has something legitimate to recognise."""
    import base64

    return base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )


def _media_row(data: bytes, **over: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "filename": "hero.png",
        "content_type": "image/png",
        "size_bytes": len(data),
        "storage_key": "media/hero.png",
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    row.update(over)
    return row


@pytest.mark.asyncio
async def test_a_lying_content_type_is_refused(db_session: AsyncSession, tmp_path: Path) -> None:
    """Stored XSS via a crafted export.

    The upload path never trusts a declared content type — it sniffs the bytes and refuses
    what it does not recognise. The serve path returns the STORED type as the response
    `media_type`, and `nosniff` cannot save you there: nosniff stops a browser sniffing
    AWAY from a declared type, and the declared type is the attack. So an import that
    believed `export.json` would put `text/html` in the database and serve it same-origin.
    """
    png = _png_bytes()
    export = _minimal_export()
    export["content"]["media"] = [_media_row(png, content_type="text/html")]
    src = _write_export_dir(tmp_path, export, {hashlib.sha256(png).hexdigest(): png})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("content_type" in r and "image/png" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_bytes_that_are_not_an_image_at_all_are_refused(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    payload = b"<html><script>alert(document.domain)</script></html>"
    export = _minimal_export()
    export["content"]["media"] = [_media_row(payload, content_type="image/png")]
    src = _write_export_dir(tmp_path, export, {hashlib.sha256(payload).hexdigest(): payload})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("not a recognised image" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_a_genuine_image_passes(db_session: AsyncSession, tmp_path: Path) -> None:
    """The refusals above mean nothing if the honest case does not get through."""
    png = _png_bytes()
    export = _minimal_export()
    export["content"]["media"] = [_media_row(png)]
    src = _write_export_dir(tmp_path, export, {hashlib.sha256(png).hexdigest(): png})
    await verify_importable(db_session, export, src)  # must not raise


@pytest.mark.parametrize(
    "key",
    [
        "../../../etc/cron.d/pwn",
        "media/../../etc/passwd",
        "/etc/passwd",
        "media/sub/dir/file.png",
        "",
    ],
)
@pytest.mark.asyncio
async def test_an_unsafe_storage_key_is_refused_BEFORE_any_write(
    db_session: AsyncSession, tmp_path: Path, key: str
) -> None:
    """`LocalStorage._resolve` refuses a key that escapes MEDIA_ROOT — but it refuses at
    WRITE time, which is after the database rows are added. That is a real escape prevented
    and the module's one rule broken: every refusal happens before any write.
    """
    png = _png_bytes()
    export = _minimal_export()
    export["content"]["media"] = [_media_row(png, storage_key=key)]
    src = _write_export_dir(tmp_path, export, {hashlib.sha256(png).hexdigest(): png})

    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("storage_key" in r for r in caught.value.reasons)


# --- BACKLOG-0063: the destructive half of portability is now audited ---------
# Export was recorded on ONE of its two surfaces and import on NEITHER, so the operation that
# replaces every page, user and module row in the database left no trace. These assert the row
# exists and — the part that matters at a cutover — that it names the DESTRUCTIVE CHOICES.


async def _audit_rows(session: AsyncSession, action: str) -> list[Any]:
    from models.audit_log import AuditLog

    return list(
        (await session.execute(select(AuditLog).where(AuditLog.action == action))).scalars()
    )


@pytest.mark.asyncio
async def test_an_import_records_its_overrides_and_counts(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """BACKLOG-0063 item 4. `--allow-dropped-modules` permanently discards a client's sellables
    and orders on a human's say-so. The row has to name it, or the decision is reconstructable
    only from whoever ran the command remembering."""
    from core.portability.importer import record_import_event

    export = await build_export(db_session, caller_role=CLI_OPERATOR)
    src = _write_export_dir(tmp_path, export, {})

    await record_import_event(
        db_session,
        export,
        src,
        replace=True,
        overrides=["--allow-dropped-modules"],
        written={"pages": 26, "users": 1},
    )

    rows = await _audit_rows(db_session, "portability.import")
    assert len(rows) == 1, "an import wrote no audit row — the state BACKLOG-0063 was filed about"
    detail = rows[0].detail
    assert detail["replace"] is True, "the flag that empties the target first is not recorded"
    assert "--allow-dropped-modules" in detail["overrides"], (
        "the override that PERMANENTLY DISCARDS a client's ecom data is not named in the row"
    )
    assert detail["counts"]["pages"] == 26, (
        "the counts that separate a partial import from a complete one are missing"
    )
    assert detail["exported_at"] == export["exported_at"], (
        "the row cannot answer 'which export is this site running' — the question it exists for"
    )
    assert rows[0].target_id, (
        "no digest of export.json, so two exports taken minutes apart are indistinguishable"
    )


@pytest.mark.asyncio
async def test_an_import_with_no_overrides_records_an_empty_list_not_a_missing_key(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """A clean import must be distinguishable from an unrecorded one. An absent key reads as
    'this predates auditing'; an empty list reads as 'nothing was overridden', which is a
    different and much stronger statement."""
    from core.portability.importer import record_import_event

    export = await build_export(db_session, caller_role=CLI_OPERATOR)
    src = _write_export_dir(tmp_path, export, {})
    await record_import_event(
        db_session, export, src, replace=False, overrides=[], written={"pages": 1}
    )

    rows = await _audit_rows(db_session, "portability.import")
    assert rows[0].detail["overrides"] == []
    assert rows[0].detail["replace"] is False


# --- BACKLOG-0312: the audit trail travels, and is merged, never replaced ----------------------


@pytest.mark.asyncio
async def test_the_audit_trail_travels_and_merges_by_id(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """A slug-swap deploy builds the new instance from an export. Without this, the live site's
    trail started empty at every deploy (rockstarblends.com, 2026-10-01: 7 paid orders, no
    `payment.settled` row anywhere), and ADR-0110's fallback for pre-ecom18 orders read nothing."""
    from core.audit import record_event
    from models.audit_log import AuditLog

    await record_event(
        db_session,
        action="payment.settled",
        actor_ip="203.0.113.7",
        target_type="order",
        target_id="o-1",
        detail={"provider_ref": "60012345"},
    )
    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    rows = export["content"]["audit_log"]
    settled = [r for r in rows if r["action"] == "payment.settled"]
    assert len(settled) == 1, "the settled row is in the export"
    assert settled[0]["actor_ip"] == "203.0.113.7" and settled[0]["detail"] == {
        "provider_ref": "60012345"
    }, "every column travels: an audit row is evidence, and a partial copy is not"

    # The target's own history: wipe the source's row, then log something the target did itself.
    await db_session.execute(delete(AuditLog))
    await record_event(db_session, action="auth.login", actor="create@johnhiemstra.com")

    written = await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    assert written["audit_log"] == len(rows)
    actions = sorted(
        a for a in (await db_session.execute(select(AuditLog.action))).scalars().all()
    )
    assert actions.count("payment.settled") == 1, "the source's row arrived"
    assert "auth.login" in actions, "--replace never deletes the target's own audit rows"

    # Re-importing the same export adds nothing: merge by id is idempotent.
    written = await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    assert written["audit_log"] == 0
    assert written["audit_log: already present"] == len(rows)
    count = (await db_session.execute(select(func.count()).select_from(AuditLog))).scalar_one()
    assert count == len(rows) + 1

    # An export from before 1.0.1 carries no trail: import proceeds and says so in words.
    older = {**export, "content": {k: v for k, v in export["content"].items() if k != "audit_log"}}
    written = await apply_import(db_session, older, tmp_path / "out", replace=True)
    await db_session.commit()
    assert "audit_log" not in written
    assert written["audit_log: absent in source"] == 0
    count_after = (
        await db_session.execute(select(func.count()).select_from(AuditLog))
    ).scalar_one()
    assert count_after == count, "an export without a trail never erases the target's"
