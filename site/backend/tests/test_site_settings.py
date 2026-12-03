"""Tests for the Site-tab config — /api/site-settings (singleton contact info).

GET is public (the footer + structured data read it); PUT is admin-only and uses
PATCH semantics — a field absent from the wire is unchanged, a field present is
set (blank → null, trimmed). The Site tab sends a full body every time; the
site-galleries / site-feeds tabs each send a partial body containing only their
own field. The singleton is materialised on first access so a fresh instance
never 404s.
"""

from __future__ import annotations

import httpx
import pytest

from core.errors import _DEFAULT_MESSAGES

pytestmark = pytest.mark.usefixtures("seed_home")

_FIELDS = [
    "site_title",
    "contact_email",
    "contact_phone",
    "address_line1",
    "address_line2",
    "address_city",
    "address_region",
    "address_postal_code",
    "address_country",
]


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


async def test_get_is_public_and_returns_singleton(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/site-settings")
    assert resp.status_code == 200
    body = resp.json()
    # Fresh instance: every published field is null, but the record exists.
    for f in _FIELDS:
        assert body[f] is None
    assert "updated_at" in body


async def test_put_requires_admin(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.put("/api/site-settings", json={"contact_email": "x@y.com"})
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")


async def test_admin_put_updates_and_get_reflects(admin_client: httpx.AsyncClient) -> None:
    payload = {
        "contact_email": "hello@studio.example",
        "contact_phone": "+1 555 0100",
        "address_line1": "12 Maker Lane",
        "address_line2": None,
        "address_city": "Portland",
        "address_region": "OR",
        "address_postal_code": "97201",
        "address_country": "US",
    }
    async with admin_client as client:
        put = await client.put("/api/site-settings", json=payload)
        assert put.status_code == 200
        assert put.json()["contact_email"] == "hello@studio.example"
        # A public GET now reflects the published values.
        got = await client.get("/api/site-settings")
    assert got.status_code == 200
    body = got.json()
    assert body["contact_phone"] == "+1 555 0100"
    assert body["address_city"] == "Portland"
    assert body["address_line2"] is None


async def test_blank_is_trimmed_to_null(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings",
            json={"contact_email": "   ", "contact_phone": "  +1 555 0199  "},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["contact_email"] is None  # blank → null
    assert body["contact_phone"] == "+1 555 0199"  # trimmed, kept


# --- HERO-01 Part A — brand-colour palette ----------------------------------

_BRAND_DEFAULTS = {
    "brand_primary": "#1E2A38",
    "brand_secondary": "#B06B3C",
    "brand_background": "#F7F4ED",
    "brand_text": "#585C64",
}


async def test_brand_defaults_seeded_and_public(anon_client: httpx.AsyncClient) -> None:
    """AC-1 — the four brand columns exist with the Tailor defaults on a fresh
    singleton, and a public GET returns them."""
    async with anon_client as client:
        resp = await client.get("/api/site-settings")
    assert resp.status_code == 200
    body = resp.json()
    for field, default in _BRAND_DEFAULTS.items():
        assert body[field] == default


async def test_brand_palette_round_trips(admin_client: httpx.AsyncClient) -> None:
    """AC-1 — a PUT with a new valid palette persists and a GET reflects it."""
    payload = {
        "brand_primary": "#102030",
        "brand_secondary": "#a05020",
        "brand_background": "#FFFFFF",
        "brand_text": "#222222",
    }
    async with admin_client as client:
        put = await client.put("/api/site-settings", json=payload)
        assert put.status_code == 200, put.text
        assert put.json()["brand_primary"] == "#102030"
        got = await client.get("/api/site-settings")
    body = got.json()
    for field, value in payload.items():
        assert body[field] == value


async def test_brand_none_leaves_value_unchanged(admin_client: httpx.AsyncClient) -> None:
    """AC-1 — a brand field omitted/None on the wire is 'leave unchanged', never
    cleared (the columns are NOT NULL)."""
    async with admin_client as client:
        first = await client.put("/api/site-settings", json={"brand_primary": "#010203"})
        assert first.status_code == 200
        # A later PUT that omits brand_primary must not null it.
        second = await client.put("/api/site-settings", json={"address_city": None})
        assert second.status_code == 200
        got = await client.get("/api/site-settings")
    assert got.json()["brand_primary"] == "#010203"


@pytest.mark.parametrize("bad", ["red", "#12", "#1E2A3X", "navy; }", "1E2A38", "#1e2a38ff"])
async def test_brand_non_hex_is_422(admin_client: httpx.AsyncClient, bad: str) -> None:
    """AC-3 — any non-`#RRGGBB` brand value is 422 (data gate + injection defence)."""
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"brand_primary": bad})
    assert resp.status_code == 422


async def test_brand_text_background_below_aa_is_422(admin_client: httpx.AsyncClient) -> None:
    """AC-2 — a text×background pair below AA 4.5:1 is rejected with our code."""
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings",
            json={"brand_text": "#AAAAAA", "brand_background": "#FFFFFF"},  # ≈ 2.32:1
        )
    assert resp.status_code == 422
    assert resp.json() == _envelope("BRAND_TEXT_CONTRAST")


async def test_brand_text_background_at_aa_is_accepted(admin_client: httpx.AsyncClient) -> None:
    """AC-2 — a compliant text×background pair (the slate/cream defaults) is 200."""
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings",
            json={"brand_text": "#585C64", "brand_background": "#F7F4ED"},  # ≈ 6.11:1
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["brand_text"] == "#585C64"
    assert body["brand_background"] == "#F7F4ED"


async def test_brand_contrast_checked_against_unchanged_side(
    admin_client: httpx.AsyncClient,
) -> None:
    """AC-2 — changing only one of the pair is still checked against the existing
    (unchanged) other side: a pale text on the default cream background fails."""
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"brand_text": "#DDDDDD"})
    assert resp.status_code == 422
    assert resp.json() == _envelope("BRAND_TEXT_CONTRAST")


# ---- Site-level feed/gallery bindings (BIND-01, 2026-08-17) -----------------
#
# Configure once, place on any page — the same full-replace / unchanged-on-None /
# no-duplicate-name contract social_links already established for its own list;
# these two follow it exactly, just for a different content type.

_FEED = {"name": "news", "kind": "rss", "url": "https://feeds.example.com/x", "count": 5}
_GALLERY = {"name": "event-recap", "layout": "slide", "lightbox": True, "items": []}


async def test_feeds_and_galleries_default_to_empty_list(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/site-settings")
    assert resp.status_code == 200
    body = resp.json()
    assert body["feeds"] == []
    assert body["galleries"] == []


async def test_feeds_and_galleries_round_trip(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        put = await client.put(
            "/api/site-settings", json={"feeds": [_FEED], "galleries": [_GALLERY]}
        )
        assert put.status_code == 200
        got = await client.get("/api/site-settings")
    body = got.json()
    assert [f["name"] for f in body["feeds"]] == ["news"]
    assert [g["name"] for g in body["galleries"]] == ["event-recap"]


async def test_feeds_and_galleries_none_leaves_unchanged(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await client.put("/api/site-settings", json={"feeds": [_FEED]})
        # A PUT that omits `feeds` entirely (None) must not clear the list already set.
        resp = await client.put("/api/site-settings", json={"contact_email": "x@y.com"})
        assert resp.status_code == 200
        got = await client.get("/api/site-settings")
    assert [f["name"] for f in got.json()["feeds"]] == ["news"]


async def test_feeds_and_galleries_empty_list_explicitly_clears(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        await client.put("/api/site-settings", json={"feeds": [_FEED]})
        resp = await client.put("/api/site-settings", json={"feeds": []})
        assert resp.status_code == 200
        got = await client.get("/api/site-settings")
    assert got.json()["feeds"] == []


async def test_duplicate_feed_name_is_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings", json={"feeds": [_FEED, {**_FEED, "url": "https://x.example/2"}]}
        )
    assert resp.status_code == 422


async def test_duplicate_gallery_name_is_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings", json={"galleries": [_GALLERY, {**_GALLERY, "title": "Again"}]}
        )
    assert resp.status_code == 422


async def test_feeds_over_cap_is_422(admin_client: httpx.AsyncClient) -> None:
    from schemas.site_settings import MAX_SITE_FEEDS

    too_many = [
        {**_FEED, "name": f"feed-{i}", "url": f"https://feeds.example.com/{i}"}
        for i in range(MAX_SITE_FEEDS + 1)
    ]
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"feeds": too_many})
    assert resp.status_code == 422


async def test_galleries_over_cap_is_422(admin_client: httpx.AsyncClient) -> None:
    from schemas.site_settings import MAX_SITE_GALLERIES

    too_many = [{**_GALLERY, "name": f"gallery-{i}"} for i in range(MAX_SITE_GALLERIES + 1)]
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"galleries": too_many})
    assert resp.status_code == 422


# ---- Partial-body PATCH semantics (BIND-01 follow-up fix, 2026-08-21) -------
#
# The site-galleries / site-feeds workbench tabs each autosave a body containing
# ONLY their own field (e.g. `{"galleries": [...]}`), never the full contact set.
# The handler must treat a field ABSENT from the wire as "leave unchanged" — a
# regression here previously read the missing fields back as Pydantic's default
# `None` and nulled site_title/contact/address/timezone on every partial save.

_CONTACT_SEED = {
    "site_title": "Bloom Studio",
    "contact_email": "hello@bloom.example",
    "contact_phone": "+1 555 0100",
    "address_line1": "12 Maker Lane",
    "address_city": "Portland",
    "address_region": "OR",
    "address_postal_code": "97201",
    "address_country": "US",
    "site_timezone": "America/Los_Angeles",
}


async def test_galleries_only_put_leaves_contact_fields_unchanged(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        seed = await client.put("/api/site-settings", json=_CONTACT_SEED)
        assert seed.status_code == 200, seed.text

        partial = await client.put("/api/site-settings", json={"galleries": [_GALLERY]})
        assert partial.status_code == 200, partial.text

        got = await client.get("/api/site-settings")
    body = got.json()
    for field, value in _CONTACT_SEED.items():
        assert body[field] == value, f"{field} was clobbered by a galleries-only PUT"
    assert [g["name"] for g in body["galleries"]] == ["event-recap"]


async def test_feeds_only_put_leaves_contact_fields_unchanged(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        seed = await client.put("/api/site-settings", json=_CONTACT_SEED)
        assert seed.status_code == 200, seed.text

        partial = await client.put("/api/site-settings", json={"feeds": [_FEED]})
        assert partial.status_code == 200, partial.text

        got = await client.get("/api/site-settings")
    body = got.json()
    for field, value in _CONTACT_SEED.items():
        assert body[field] == value, f"{field} was clobbered by a feeds-only PUT"
    assert [f["name"] for f in body["feeds"]] == ["news"]


# ---- GA measurement ID (GA-01, 2026-08-26) ---------------------------------
#
# Same trust level as contact_email/site_timezone (not a secret, no encryption), but
# shape-validated at the edge like site_timezone's IANA check and gallery-name's
# SLUG_REGEX — an invalid ID must never persist (PQ-21).


async def test_ga_measurement_id_defaults_to_null(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/site-settings")
    assert resp.status_code == 200
    assert resp.json()["ga_measurement_id"] is None


async def test_ga_measurement_id_valid_round_trips(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        put = await client.put("/api/site-settings", json={"ga_measurement_id": "G-ABC1234DEF"})
        assert put.status_code == 200, put.text
        assert put.json()["ga_measurement_id"] == "G-ABC1234DEF"
        got = await client.get("/api/site-settings")
    assert got.json()["ga_measurement_id"] == "G-ABC1234DEF"


@pytest.mark.parametrize(
    "bad",
    [
        "G-ABC1234DE",  # 9 chars after G- (too short)
        "G-ABC1234DEFG",  # 11 chars after G- (too long)
        "GABC1234DEF",  # missing the hyphen
        "g-abc1234def",  # lowercase
        "UA-12345678-1",  # legacy Universal Analytics shape, not GA4
        "G-ABC 234DEF",  # embedded space
    ],
)
async def test_ga_measurement_id_invalid_shape_is_422(
    admin_client: httpx.AsyncClient, bad: str
) -> None:
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"ga_measurement_id": bad})
        assert resp.status_code == 422
        # No partial write on a rejected shape — a later GET still reflects null.
        got = await client.get("/api/site-settings")
    assert got.json()["ga_measurement_id"] is None


async def test_ga_measurement_id_empty_string_stores_as_null(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        seed = await client.put("/api/site-settings", json={"ga_measurement_id": "G-ABC1234DEF"})
        assert seed.status_code == 200, seed.text
        cleared = await client.put("/api/site-settings", json={"ga_measurement_id": ""})
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["ga_measurement_id"] is None
        got = await client.get("/api/site-settings")
    assert got.json()["ga_measurement_id"] is None


async def test_ga_measurement_id_omitted_leaves_value_unchanged(
    admin_client: httpx.AsyncClient,
) -> None:
    async with admin_client as client:
        seed = await client.put("/api/site-settings", json={"ga_measurement_id": "G-ABC1234DEF"})
        assert seed.status_code == 200, seed.text
        # A PUT that omits ga_measurement_id entirely must not clear it.
        other = await client.put("/api/site-settings", json={"contact_email": "x@y.com"})
        assert other.status_code == 200
        got = await client.get("/api/site-settings")
    assert got.json()["ga_measurement_id"] == "G-ABC1234DEF"


async def test_explicit_null_still_clears_a_contact_field(
    admin_client: httpx.AsyncClient,
) -> None:
    """A field genuinely OMITTED is left alone (above), but a field explicitly sent
    as `null` must still clear — `exclude_unset` must not make fields un-clearable."""
    async with admin_client as client:
        seed = await client.put("/api/site-settings", json=_CONTACT_SEED)
        assert seed.status_code == 200, seed.text

        resp = await client.put("/api/site-settings", json={"site_title": None})
        assert resp.status_code == 200, resp.text

        got = await client.get("/api/site-settings")
    body = got.json()
    assert body["site_title"] is None
    # Every other seeded field is untouched by the explicit-null PUT.
    for field, value in _CONTACT_SEED.items():
        if field == "site_title":
            continue
        assert body[field] == value, f"{field} was clobbered by an unrelated explicit-null PUT"


# ── FOOT-01 — footer fine print ──────────────────────────────────────────────────────
_FINE_PRINT = {
    "title": "The Fine Print",
    "columns": [
        ["Based on currently available science, topical is safest."],
        ["Responses vary."],
        ["Consult a professional."],
    ],
    "lines": ["Made by an exempt manufacturer.", "Not evaluated by the FDA."],
}


@pytest.mark.asyncio
async def test_footer_text_round_trips_and_null_clears(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        r = await client.put("/api/site-settings", json={"footer_text": _FINE_PRINT})
        assert r.status_code == 200, r.text
        assert r.json()["footer_text"] == _FINE_PRINT
        r = await client.put(
            "/api/site-settings", json={"site_title": "Unrelated"}
        )  # absent → unchanged
        assert r.json()["footer_text"] == _FINE_PRINT
        r = await client.get("/api/site-settings")
        assert r.json()["footer_text"] == _FINE_PRINT
        r = await client.put("/api/site-settings", json={"footer_text": None})
        assert r.status_code == 200 and r.json()["footer_text"] is None


@pytest.mark.asyncio
async def test_footer_text_caps_422_and_name_the_field(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        r = await client.put("/api/site-settings", json={"footer_text": {"columns": [["x"]] * 5}})
        assert r.status_code == 422 and "columns" in r.text
        r = await client.put("/api/site-settings", json={"footer_text": {"columns": [["y" * 601]]}})
        assert r.status_code == 422 and "600" in r.text
        r = await client.put("/api/site-settings", json={"footer_text": {"title": "t" * 121}})
        assert r.status_code == 422 and "title" in r.text
        r = await client.put(
            "/api/site-settings",
            json={"footer_text": {"columns": [["  a  ", ""]], "lines": [" b "]}},
        )
        assert r.status_code == 200 and r.json()["footer_text"] == {
            "title": None,
            "columns": [["a"]],
            "lines": ["b"],
        }


# ── BACKLOG-0191 — a social channel can carry more than one profile ────────────────────────


async def test_two_profiles_on_one_platform_with_labels_are_accepted(
    admin_client: httpx.AsyncClient,
) -> None:
    """Rockstar's two Instagrams: distinct URLs + a label each → 200, both kept in order;
    `label` reads back."""
    links = [
        {
            "platform": "instagram",
            "url": "https://instagram.com/rockstarblends",
            "label": "@rockstarblends",
        },
        {
            "platform": "instagram",
            "url": "https://instagram.com/heather",
            "label": "Heather on Instagram",
        },
        {"platform": "facebook", "url": "https://facebook.com/rockstarblends"},
    ]
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"social_links": links})
        assert resp.status_code == 200, resp.text
        got = (await client.get("/api/site-settings")).json()["social_links"]
    assert [(g["platform"], g["url"], g.get("label")) for g in got] == [
        (link["platform"], link["url"], link.get("label")) for link in links
    ]


async def test_same_url_twice_is_422(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings",
            json={
                "social_links": [
                    {"platform": "instagram", "url": "https://instagram.com/a", "label": "A"},
                    {"platform": "instagram", "url": "https://instagram.com/a", "label": "B"},
                ]
            },
        )
    assert resp.status_code == 422


async def test_two_on_one_platform_without_labels_is_422(admin_client: httpx.AsyncClient) -> None:
    """Two icons with one accessible name is the 0158 defect; refused at the source."""
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings",
            json={
                "social_links": [
                    {"platform": "instagram", "url": "https://instagram.com/a", "label": "A"},
                    {"platform": "instagram", "url": "https://instagram.com/b"},
                ]
            },
        )
        assert resp.status_code == 422
        # A single link per platform still needs no label (older exports carry none).
        ok = await client.put(
            "/api/site-settings",
            json={"social_links": [{"platform": "instagram", "url": "https://instagram.com/a"}]},
        )
    assert ok.status_code == 200


# ── BACKLOG-0522 — Social adds YouTube; a platform carries at most two profiles ────────────
# John, 2026-11-29: "add YouTube to supported sites and allow user to add two of each
# supported type"; "1 cap 2".


async def test_youtube_is_a_supported_platform(admin_client: httpx.AsyncClient) -> None:
    links = [{"platform": "youtube", "url": "https://www.youtube.com/@rockstarblends"}]
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"social_links": links})
        assert resp.status_code == 200, resp.text
        got = (await client.get("/api/site-settings")).json()["social_links"]
    assert [(g["platform"], g["url"]) for g in got] == [("youtube", links[0]["url"])]


async def test_two_youtube_channels_with_labels_are_accepted(
    admin_client: httpx.AsyncClient,
) -> None:
    links = [
        {"platform": "youtube", "url": "https://www.youtube.com/@a", "label": "A"},
        {"platform": "youtube", "url": "https://www.youtube.com/@b", "label": "B"},
    ]
    async with admin_client as client:
        resp = await client.put("/api/site-settings", json={"social_links": links})
    assert resp.status_code == 200, resp.text


async def test_a_third_profile_on_one_platform_is_422(admin_client: httpx.AsyncClient) -> None:
    """The cap is two per platform; the message names the platform."""
    async with admin_client as client:
        resp = await client.put(
            "/api/site-settings",
            json={
                "social_links": [
                    {"platform": "instagram", "url": f"https://instagram.com/{n}", "label": n}
                    for n in ("a", "b", "c")
                ]
            },
        )
    assert resp.status_code == 422
    assert "instagram" in resp.text and "two" in resp.text
