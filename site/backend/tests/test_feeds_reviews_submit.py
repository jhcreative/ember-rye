"""ECOM-REV-01 — leave a review: the public write, the gate, and the feed it joins.

The reviews feed is the store (the story's principle): these tests assert that a submission
is invisible until approved, that approval appends a `ReviewItem`-shaped record at the head
of the feed through the binding's own validation, and that the declared summary — when the
feed carries one — moves with it. Each AC of the story that names a backend test is here:

  AC-REV.03  bounds + honeypot        AC-REV.04  pending row + one notification
  AC-REV.06  reject keeps the reason  AC-REV.07  the 4th in 12 h on one page is 429
  AC-REV.05 (backend half)  approve → record in the feed, `meta` survives (0173's promise)
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import core.reviews as reviews
from core.config import Settings
from models import FeedReviewSubmission, Page, SiteSettings
from schemas.feeds import RatingSummary, ReviewItem

FEED = "reviews-widget"
ENVELOPE = {
    "source": "first_party",
    "business_name": "Widget Co",
    "rating_summary": {"average": 4.5, "total_count": 2},
}
IMPORTED = [
    {"author_name": "Dana", "rating": 5, "text": "Great.", "published_at": "2026-09-01T00:00:00Z"},
    {"author_name": "Priya", "rating": 4, "text": "Good.", "published_at": "2026-08-01T00:00:00Z"},
]


async def _seed(
    db_session: AsyncSession, *, meta: dict[str, Any] | None = ENVELOPE, place: bool = True
) -> Page:
    """A site with one reviews feed, and a published /shop/widget page that places it."""
    binding = {
        "name": FEED,
        "kind": "static",
        "feed_type": "reviews",
        "count": 6,
        "records": IMPORTED,
    }
    if meta is not None:
        binding["meta"] = meta
    db_session.add(SiteSettings(id=1, site_title="Widget Co", feeds=[binding]))
    shop = Page(
        id=uuid.uuid4(), slug="shop", title="Shop", html="", js="", scss="", status="published"
    )
    widget = Page(
        id=uuid.uuid4(),
        slug="widget",
        title="The Widget",
        html="",
        js="",
        scss="",
        status="published",
        parent_id=shop.id,
        content_mode="blocks",
        blocks=[{"type": "media", "feed_name": FEED, "placement": "inline"}] if place else [],
    )
    db_session.add_all([shop, widget])
    await db_session.commit()
    return widget


def _body(page: Page, **over: object) -> dict[str, object]:
    return {
        "page_id": str(page.id),
        "feed_name": FEED,
        "author_name": "Sam",
        "rating": 5,
        "text": "Slept through the night for the first time in a year.",
        **over,
    }


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, str]]:
    """Capture `send_email` at the seam the service uses; no network."""
    calls: list[dict[str, str]] = []
    monkeypatch.setattr(
        reviews,
        "send_email",
        lambda settings, **kw: calls.append({k: str(v) for k, v in kw.items()}),
    )
    monkeypatch.setattr(Settings, "ORDER_NOTIFY_EMAIL", "owner@example.com", raising=False)
    return calls


async def _pending(db_session: AsyncSession) -> list[FeedReviewSubmission]:
    rows = await db_session.execute(
        select(FeedReviewSubmission).order_by(FeedReviewSubmission.submitted_at)
    )
    return list(rows.scalars().all())


async def _feed(db_session: AsyncSession) -> dict[str, Any]:
    site = (await db_session.execute(select(SiteSettings).where(SiteSettings.id == 1))).scalar_one()
    await db_session.refresh(site)
    return next(f for f in site.feeds if f["name"] == FEED)


# ── AC-REV.04 — a valid submission is pending, invisible, and notifies once ────────────────


async def test_submit_is_pending_and_notifies_once(
    anon_client, db_session, sent, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", _notify_capture(sent))
    async with anon_client as c:
        r = await c.post("/api/feeds/reviews", json=_body(page))
    assert r.status_code == 202, r.text
    assert r.json() == {"status": "pending"}
    rows = await _pending(db_session)
    assert len(rows) == 1 and rows[0].status == "pending" and rows[0].author_name == "Sam"
    assert rows[0].ip_hash and "127.0.0.1" not in rows[0].ip_hash
    # Invisible: the feed's records are exactly the imported two.
    assert [r["author_name"] for r in (await _feed(db_session))["records"]] == ["Dana", "Priya"]
    # One notification, naming the page, carrying no review text.
    assert len(sent) == 1
    assert "The Widget" in sent[0]["subject"] and "Slept" not in sent[0]["text"]


def _notify_capture(calls: list[dict[str, str]]):
    def _notify(settings, *, row, page_title, site_name):
        calls.append(
            {
                "subject": f"New review to read on {page_title}",
                "text": f"{row.rating} stars from {row.author_name}",
            }
        )
        return True

    return _notify


async def test_form_encoded_submit_redirects_back_to_the_page(
    anon_client, db_session, monkeypatch
) -> None:
    """JS off: the plain <form method=post> gets a 303 to the page, #review-form."""
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        r = await c.post("/api/feeds/reviews", data=_body(page))
    assert r.status_code == 303
    assert r.headers["location"] == "/shop/widget?review=sent#review-form"
    assert len(await _pending(db_session)) == 1


# ── AC-REV.03 — the refusals ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "over",
    [
        {"author_name": ""},
        {"author_name": "x" * 81},
        {"rating": 0},
        {"rating": 6},
        {"text": "too short"},
        {"text": "x" * 601},
    ],
    ids=["no-name", "name-81", "rating-0", "rating-6", "text-9", "text-601"],
)
async def test_out_of_bounds_is_422_and_stores_nothing(anon_client, db_session, over) -> None:
    page = await _seed(db_session)
    async with anon_client as c:
        r = await c.post("/api/feeds/reviews", json=_body(page, **over))
    assert r.status_code == 422, r.text
    assert await _pending(db_session) == []


async def test_honeypot_answers_exactly_like_success_and_stores_nothing(
    anon_client, db_session, sent
) -> None:
    # Orly: a 204 was one bit a bot could read to find the honeypot. Same status, same body.
    page = await _seed(db_session)
    async with anon_client as c:
        r = await c.post("/api/feeds/reviews", json=_body(page, website="http://spam.example"))
    assert r.status_code == 202 and r.json() == {"status": "pending"}
    assert await _pending(db_session) == []
    assert sent == []


async def test_honeypot_form_post_redirects_like_success(anon_client, db_session, sent) -> None:
    page = await _seed(db_session)
    async with anon_client as c:
        r = await c.post("/api/feeds/reviews", data=_body(page, website="x"))
    assert r.status_code == 303 and r.headers["location"].endswith("#review-form")
    assert await _pending(db_session) == [] and sent == []


async def test_page_that_does_not_place_the_feed_is_422(anon_client, db_session) -> None:
    page = await _seed(db_session, place=False)
    async with anon_client as c:
        r = await c.post("/api/feeds/reviews", json=_body(page))
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "FEED_NOT_PLACED"


async def test_unknown_page_and_unknown_feed_are_404(anon_client, db_session) -> None:
    page = await _seed(db_session)
    async with anon_client as c:
        r1 = await c.post("/api/feeds/reviews", json=_body(page, page_id=str(uuid.uuid4())))
        r2 = await c.post("/api/feeds/reviews", json=_body(page, feed_name="nope"))
    assert r1.status_code == 404 and r1.json()["error"]["code"] == "UNKNOWN_PAGE"
    assert r2.status_code == 404 and r2.json()["error"]["code"] == "UNKNOWN_FEED"


async def test_a_draft_page_cannot_be_reviewed(anon_client, db_session) -> None:
    page = await _seed(db_session)
    page.status = "draft"
    await db_session.commit()
    async with anon_client as c:
        r = await c.post("/api/feeds/reviews", json=_body(page))
    assert r.status_code == 404


async def test_the_owner_is_mailed_once_per_queue_not_once_per_row(
    anon_client, db_session, sent, monkeypatch
) -> None:
    """Orly: with per-row mail, a script rotating IPv6 addresses is an email flood. The first
    pending review on a page mails; anything arriving before the queue is cleared does not."""
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", _notify_capture(sent))
    async with anon_client as c:
        for _ in range(3):
            assert (await c.post("/api/feeds/reviews", json=_body(page))).status_code == 202
    assert len(await _pending(db_session)) == 3
    assert len(sent) == 1


# ── AC-REV.07 — the durable per-visitor-per-page cap ──────────────────────────────────────


def test_visitor_key_groups_ipv6_by_64_and_leaves_ipv4_alone() -> None:
    # Orly: a residential IPv6 allocation is 2^64 addresses; per-address keying is no key.
    assert reviews.visitor_key("2001:db8:abcd:12::1") == "2001:db8:abcd:12::/64"
    assert reviews.visitor_key("2001:db8:abcd:12:ffff:ffff:ffff:ffff") == "2001:db8:abcd:12::/64"
    assert reviews.visitor_key("2001:db8:abcd:13::1") != reviews.visitor_key("2001:db8:abcd:12::1")
    assert reviews.visitor_key("203.0.113.9") == "203.0.113.9"
    assert reviews.visitor_key("testclient") == "unknown"  # one fail-closed bucket (0308)


async def test_rotating_inside_one_ipv6_64_does_not_escape_the_cap(
    anon_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    codes = []
    async with anon_client as c:
        for n in range(4):
            r = await c.post(
                "/api/feeds/reviews",
                json=_body(page),
                headers={"X-Forwarded-For": f"2001:db8:abcd:12::{n + 1}"},
            )
            codes.append(r.status_code)
    assert codes == [202, 202, 202, 429]


async def test_a_page_takes_no_more_at_the_pending_ceiling(
    anon_client, db_session, monkeypatch
) -> None:
    """The wall no address rotation gets past: at REVIEW_PENDING_CEILING pending rows on a
    page, the next one is 429 whoever sends it."""
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    monkeypatch.setattr(reviews, "REVIEW_PENDING_CEILING", 2)
    async with anon_client as c:
        a = await c.post(
            "/api/feeds/reviews", json=_body(page), headers={"X-Forwarded-For": "198.51.100.1"}
        )
        b = await c.post(
            "/api/feeds/reviews", json=_body(page), headers={"X-Forwarded-For": "198.51.100.2"}
        )
        d = await c.post(
            "/api/feeds/reviews", json=_body(page), headers={"X-Forwarded-For": "198.51.100.3"}
        )
    assert (a.status_code, b.status_code, d.status_code) == (202, 202, 429)
    assert len(await _pending(db_session)) == 2


async def test_garbage_bodies_are_client_errors_not_500s(anon_client, db_session) -> None:
    page = await _seed(db_session)
    async with anon_client as c:
        not_json = await c.post(
            "/api/feeds/reviews", content=b"hello", headers={"content-type": "text/plain"}
        )
        fat = await c.post(
            "/api/feeds/reviews",
            content=b"{}",
            headers={"content-type": "application/json", "content-length": str(64 * 1024)},
        )
        multipart = await c.post("/api/feeds/reviews", files={"page_id": (None, str(page.id))})
    assert not_json.status_code == 422
    assert fat.status_code == 413
    # multipart is not the form's encoding; it is read as JSON and refused as such.
    assert multipart.status_code == 422
    assert await _pending(db_session) == []


async def test_fourth_submission_on_one_page_inside_12h_is_429(
    anon_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        codes = [
            (await c.post("/api/feeds/reviews", json=_body(page))).status_code for _ in range(4)
        ]
    assert codes == [202, 202, 202, 429]
    assert len(await _pending(db_session)) == 3


async def test_the_cap_is_per_page_and_expires(anon_client, db_session, monkeypatch) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        for _ in range(3):
            assert (await c.post("/api/feeds/reviews", json=_body(page))).status_code == 202
        # Age the three past the window: the 4th is welcome again.
        for row in await _pending(db_session):
            row.submitted_at = datetime.now(UTC) - timedelta(hours=13)
        await db_session.commit()
        assert (await c.post("/api/feeds/reviews", json=_body(page))).status_code == 202


# ── AC-REV.05 (backend) / AC-REV.06 — the decision ────────────────────────────────────────


async def test_approve_appends_the_record_and_folds_the_declared_summary(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        assert (await c.post("/api/feeds/reviews", json=_body(page))).status_code == 202
    (row,) = await _pending(db_session)

    listed = await admin_client.get("/api/feeds/reviews/submissions")
    assert listed.status_code == 200
    assert listed.json()["pending_by_feed"] == {FEED: 1}
    assert listed.json()["items"][0]["text"].startswith("Slept")
    r = await admin_client.post(
        f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
    )
    assert r.status_code == 200, r.text
    body = r.json()["submission"]
    assert body["status"] == "approved" and body["decided_by"] and body["decided_at"]
    # The binding as it now stands rides along, so the Feeds editor can re-seed its row
    # instead of overwriting the appended record on its next autosave.
    assert r.json()["feed"]["records"][0]["author_name"] == "Sam"
    assert r.json()["feed"]["meta"]["rating_summary"] == {"average": 4.67, "total_count": 3}

    feed = await _feed(db_session)
    head = feed["records"][0]
    # The record every reader already reads: ReviewItem's six fields + on-site provenance.
    assert head["author_name"] == "Sam" and head["rating"] == 5 and head["source"] == "on-site"
    assert head["id"] == str(row.id)
    # Same instant. Parsed, not string-compared: SQLite hands the refreshed row back naive
    # (no "Z"); Postgres hands it back aware. The feed record is always aware.
    published = datetime.fromisoformat(head["published_at"].replace("Z", "+00:00"))
    decided = datetime.fromisoformat(body["decided_at"].replace("Z", "+00:00"))
    assert published == (decided if decided.tzinfo else decided.replace(tzinfo=UTC))
    assert [r["author_name"] for r in feed["records"]] == ["Sam", "Dana", "Priya"]
    # 0173's promise, from the other side: the envelope survived the save…
    assert feed["meta"]["source"] == "first_party" and feed["meta"]["business_name"] == "Widget Co"
    # …and the declared summary moved with the review: (4.5·2 + 5)/3.
    assert feed["meta"]["rating_summary"] == {"average": 4.67, "total_count": 3}
    # Pending is empty now; the decided row is listed under status=all.
    assert (await admin_client.get("/api/feeds/reviews/submissions")).json()[
        "pending_by_feed"
    ] == {}
    every = (
        await admin_client.get("/api/feeds/reviews/submissions", params={"status": "all"})
    ).json()
    assert [i["status"] for i in every["items"]] == ["approved"]


async def test_approve_on_an_undeclared_feed_leaves_meta_absent(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    """No envelope → none is invented; 0153's derivation at read covers the stars."""
    page = await _seed(db_session, meta=None)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    async with admin_client as c:
        r = await c.post(f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"})
    assert r.status_code == 200
    feed = await _feed(db_session)
    assert feed.get("meta") is None and feed["records"][0]["author_name"] == "Sam"


async def test_reject_keeps_the_reason_and_changes_nothing_public(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    async with admin_client as c:
        no_reason = await c.post(
            f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "reject"}
        )
        r = await c.post(
            f"/api/feeds/reviews/submissions/{row.id}",
            json={"decision": "reject", "note": "Not about the product."},
        )
        again = await c.post(
            f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
        )
    assert no_reason.status_code == 422
    assert r.status_code == 200 and r.json()["submission"]["status"] == "rejected"
    assert r.json()["submission"]["decision_note"] == "Not about the product."
    assert [x["author_name"] for x in r.json()["feed"]["records"]] == ["Dana", "Priya"]
    assert again.status_code == 409  # terminal
    assert [r["author_name"] for r in (await _feed(db_session))["records"]] == ["Dana", "Priya"]
    assert (await _feed(db_session))["meta"] == ENVELOPE


async def test_decisions_are_editor_gated(anon_client, db_session) -> None:
    async with anon_client as c:
        assert (await c.get("/api/feeds/reviews/submissions")).status_code == 401
        assert (
            await c.post(
                f"/api/feeds/reviews/submissions/{uuid.uuid4()}", json={"decision": "approve"}
            )
        ).status_code == 401


def test_fold_into_declared_is_the_mean_over_n_plus_one() -> None:
    folded = reviews.fold_into_declared(RatingSummary(average=4.8, total_count=27), 5)
    assert folded == RatingSummary(average=4.81, total_count=28)
    assert reviews.fold_into_declared(
        RatingSummary(average=5.0, total_count=1), 1
    ) == RatingSummary(average=3.0, total_count=2)


# ── ECOM-REV-02 — the per-sellable Reviews tab: page_id filter + delete ─────────────────────


async def test_list_filters_by_page_id(anon_client, admin_client, db_session, monkeypatch) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        assert (await c.post("/api/feeds/reviews", json=_body(page))).status_code == 202
    mine = await admin_client.get(
        "/api/feeds/reviews/submissions", params={"page_id": str(page.id), "status": "all"}
    )
    assert mine.status_code == 200 and len(mine.json()["items"]) == 1
    other = await admin_client.get(
        "/api/feeds/reviews/submissions", params={"page_id": str(uuid.uuid4()), "status": "all"}
    )
    assert other.status_code == 200 and other.json()["items"] == []


async def test_delete_pending_row_simply_goes(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    before = await _feed(db_session)
    r = await admin_client.delete(f"/api/feeds/reviews/submissions/{row.id}")
    assert r.status_code == 204
    assert await _pending(db_session) == []
    # Nothing public moved: the feed is byte-for-byte what it was.
    assert await _feed(db_session) == before
    # A second delete is an honest 404, not a silent 204.
    again = await admin_client.delete(f"/api/feeds/reviews/submissions/{row.id}")
    assert again.status_code == 404


async def test_delete_approved_row_leaves_the_feed_and_unfolds_the_summary(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    approved = await admin_client.post(
        f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
    )
    assert approved.status_code == 200
    folded = (await _feed(db_session))["meta"]["rating_summary"]
    assert folded == {"average": 4.67, "total_count": 3}

    r = await admin_client.delete(f"/api/feeds/reviews/submissions/{row.id}")
    assert r.status_code == 204
    feed = await _feed(db_session)
    # The record it became is gone; the two imported ones are untouched, in order.
    assert [x["author_name"] for x in feed["records"]] == ["Dana", "Priya"]
    # The declared summary moved BACK by exactly the one rating approval folded in: (4.67·3 − 5)/2.
    assert feed["meta"]["rating_summary"] == {"average": 4.5, "total_count": 2}
    # The envelope survived (0173, from the delete side).
    assert feed["meta"]["source"] == "first_party"
    every = (
        await admin_client.get("/api/feeds/reviews/submissions", params={"status": "all"})
    ).json()
    assert every["items"] == []


async def test_delete_is_editor_gated(anon_client) -> None:
    async with anon_client as c:
        assert (await c.delete(f"/api/feeds/reviews/submissions/{uuid.uuid4()}")).status_code == 401


def test_unfold_from_declared_is_the_inverse_of_fold() -> None:
    folded = reviews.fold_into_declared(RatingSummary(average=4.5, total_count=2), 5)
    assert reviews.unfold_from_declared(folded, 5) == RatingSummary(average=4.5, total_count=2)
    # The last review leaving leaves no summary — a summary of nothing is not one.
    assert reviews.unfold_from_declared(RatingSummary(average=5.0, total_count=1), 5) is None


# ── ECOM-REV-02 (pm) — the whole dataset: imported + on-site, one read, one delete ─────────


def test_stamp_record_ids_is_idempotent_and_touches_only_reviews_feeds() -> None:
    feeds: list[dict[str, object]] = [
        {
            "name": "r",
            "kind": "static",
            "feed_type": "reviews",
            "records": [dict(x) for x in IMPORTED],
        },
        {"name": "e", "kind": "static", "feed_type": "events", "records": [{"title": "x"}]},
        {"name": "rss", "kind": "rss", "url": "https://example.com/feed"},
    ]
    stamped, n = reviews.stamp_record_ids(feeds)
    assert n == 2
    ids = [r["id"] for r in cast(list[dict[str, object]], stamped[0]["records"])]
    assert all(isinstance(i, str) and len(i) == 36 for i in ids)
    assert stamped[1] == feeds[1] and stamped[2] == feeds[2]
    # The migration's frozen copy applies the same rule.
    from importlib import import_module

    mig = import_module("migrations.versions.20260918_0050_review_record_ids")
    again, m = mig._stamp(stamped)
    assert m == 0 and again == stamped
    _, k = mig._stamp(feeds)
    assert k == 2


def test_review_item_gets_an_id_when_validated_without_one() -> None:
    item = ReviewItem.model_validate(IMPORTED[0])
    assert len(item.id) == 36
    kept = ReviewItem.model_validate({**IMPORTED[0], "id": "bc-123"})
    assert kept.id == "bc-123"


async def test_dataset_lists_imported_and_on_site_once_each(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        # Anonymous is 401 — checked first, on the one client context the fixture allows.
        assert (
            await c.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
        ).status_code == 401
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    r = await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
    assert r.status_code == 200
    items = r.json()["items"]
    # Newest first: the submission (now) ahead of the two imported (Sep, Aug).
    assert [(i["kind"], i["status"], i["author_name"]) for i in items] == [
        ("on-site", "pending", "Sam"),
        ("imported", "imported", "Dana"),
        ("imported", "imported", "Priya"),
    ]
    # Imported records carry ids (the schema's default — the fixture had none).
    assert all(len(i["id"]) >= 32 for i in items)
    # Approve, then the dataset still lists Sam ONCE — from the submissions side, decided.
    await admin_client.post(
        f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
    )
    items = (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
    ).json()["items"]
    sams = [i for i in items if i["author_name"] == "Sam"]
    assert len(sams) == 1 and sams[0]["status"] == "approved" and sams[0]["decided_by"]
    assert len(items) == 3
    # An unknown page is 404.
    assert (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(uuid.uuid4())})
    ).status_code == 404
    # The ids the read stamped on the id-less fixture records were PERSISTED — the same
    # ids come back on the next read (an invented-per-read id is what the delete could
    # never find).
    again = (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
    ).json()["items"]
    assert [i["id"] for i in again] == [i["id"] for i in items]


async def test_dataset_delete_removes_an_imported_record_and_unfolds(
    admin_client, db_session
) -> None:
    page = await _seed(db_session)
    items = (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
    ).json()["items"]
    dana = next(i for i in items if i["author_name"] == "Dana")
    r = await admin_client.delete(
        f"/api/feeds/reviews/dataset/{dana['id']}", params={"page_id": str(page.id)}
    )
    assert r.status_code == 204
    feed = await _feed(db_session)
    assert [x["author_name"] for x in feed["records"]] == ["Priya"]
    # (4.5·2 − 5)/1 = 4.0 over the one that remains.
    assert feed["meta"]["rating_summary"] == {"average": 4.0, "total_count": 1}
    assert feed["meta"]["source"] == "first_party"
    # Gone from the dataset; a second delete is 404.
    items = (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
    ).json()["items"]
    assert [i["author_name"] for i in items] == ["Priya"]
    again = await admin_client.delete(
        f"/api/feeds/reviews/dataset/{dana['id']}", params={"page_id": str(page.id)}
    )
    assert again.status_code == 404


async def test_dataset_delete_resolves_a_submission_by_id_too(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    await admin_client.post(
        f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
    )
    r = await admin_client.delete(
        f"/api/feeds/reviews/dataset/{row.id}", params={"page_id": str(page.id)}
    )
    assert r.status_code == 204
    feed = await _feed(db_session)
    assert [x["author_name"] for x in feed["records"]] == ["Dana", "Priya"]
    assert feed["meta"]["rating_summary"] == {"average": 4.5, "total_count": 2}
    assert await _pending(db_session) == []


async def test_dataset_delete_enforces_the_page_scope_the_url_names(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    """BACKLOG-0181 #1 — a submission id under another page's `page_id` is a 404, not a
    delete: the route promises one review OF A PAGE, on both stores."""
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    other = Page(slug="other-page", title="Other", status="published")
    db_session.add(other)
    await db_session.commit()
    r = await admin_client.delete(
        f"/api/feeds/reviews/dataset/{row.id}", params={"page_id": str(other.id)}
    )
    assert r.status_code == 404
    assert len(await _pending(db_session)) == 1
    r = await admin_client.delete(
        f"/api/feeds/reviews/dataset/{row.id}", params={"page_id": str(page.id)}
    )
    assert r.status_code == 204
    assert await _pending(db_session) == []


async def test_delete_of_an_approved_row_whose_feed_is_gone_still_goes(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    """BACKLOG-0181 #2 — the author removed the whole reviews feed on the Feeds tab; the
    approved submission must still be deletable (nothing to remove FROM is not a refusal)."""
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    approved = await admin_client.post(
        f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
    )
    assert approved.status_code == 200
    # The feed leaves the registry entirely.
    site = (await db_session.execute(select(SiteSettings).where(SiteSettings.id == 1))).scalar_one()
    site.feeds = [b for b in (site.feeds or []) if b.get("name") != row.feed_name]
    await db_session.commit()
    r = await admin_client.delete(f"/api/feeds/reviews/submissions/{row.id}")
    assert r.status_code == 204, r.text
    every = (
        await admin_client.get("/api/feeds/reviews/submissions", params={"status": "all"})
    ).json()
    assert every["items"] == []


async def test_dataset_delete_is_editor_gated(anon_client) -> None:
    async with anon_client as c:
        assert (
            await c.delete(
                f"/api/feeds/reviews/dataset/{uuid.uuid4()}", params={"page_id": str(uuid.uuid4())}
            )
        ).status_code == 401


# ── BACKLOG-0185 — the orphan: an on-site record whose submission row is gone ──────────────
#
# Measured on rsb-987, 2026-09-21: `feed_review_submissions` did not travel through four
# rebuilds (0182), so an approved review was PUBLIC, COUNTED in the summary, and UNLISTED in
# the workbench — and the dataset DELETE 500'd on it because `ReviewItem` refused the
# `source` the approval path itself writes. The 500 is a regression test here, not a memory.


def _orphan(**over: object) -> dict[str, object]:
    """A record exactly as `append_to_feed` writes it, with no submission row behind it."""
    return {
        "id": str(uuid.uuid4()),
        "author_name": "John (test)",
        "rating": 4,
        "text": "Almost perfect in every way ;)",
        "published_at": "2026-09-18T00:00:00Z",
        "source_url": None,
        "image_url": None,
        "source": "on-site",
        **over,
    }


def test_review_item_admits_the_record_the_approval_path_writes() -> None:
    """AC-0185.4 — `source` is DECLARED: `model_validate` on an approved record round-trips it;
    an imported record has none; a made-up provenance is still refused (extra="forbid" stands
    for everything else)."""
    item = ReviewItem.model_validate(_orphan())
    assert item.source == "on-site"
    assert ReviewItem.model_validate(IMPORTED[0]).source is None
    with pytest.raises(ValueError):
        ReviewItem.model_validate(_orphan(source="google"))
    with pytest.raises(ValueError):
        ReviewItem.model_validate({**_orphan(), "provenance": "x"})


async def test_dataset_lists_an_orphan_on_site_record_as_no_submission(
    admin_client, db_session
) -> None:
    """AC-0185.1 — no submission rows; the feed carries one on-site record: it is listed,
    from the feed side, as on-site · approved · submission_missing — never hidden."""
    page = await _seed(db_session)
    site = (await db_session.execute(select(SiteSettings).where(SiteSettings.id == 1))).scalar_one()
    orphan = _orphan()
    feeds = list(site.feeds)
    feeds[0] = {**feeds[0], "records": [orphan, *feeds[0]["records"]]}
    site.feeds = feeds
    await db_session.commit()
    assert await _pending(db_session) == []

    items = (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
    ).json()["items"]
    assert [(i["kind"], i["status"], i["submission_missing"]) for i in items] == [
        ("on-site", "approved", True),
        ("imported", "imported", False),
        ("imported", "imported", False),
    ]
    listed = items[0]
    assert listed["id"] == orphan["id"]
    assert listed["author_name"] == "John (test)" and listed["rating"] == 4
    assert listed["decided_by"] is None and listed["decided_at"] is None


async def test_dataset_delete_removes_an_orphan_and_unfolds_the_summary(
    admin_client, db_session
) -> None:
    """AC-0185.2 — the 500 of 2026-09-21. The dataset DELETE on the orphan is 204; the record
    leaves the feed, the declared summary moves by exactly its rating, the event names the
    path it took."""
    page = await _seed(db_session)
    site = (await db_session.execute(select(SiteSettings).where(SiteSettings.id == 1))).scalar_one()
    orphan = _orphan()
    feeds = list(site.feeds)
    # The fixture summary (4.5 / 2) describes the two imported; fold the orphan in the way
    # approval did on rsb-987 → (4.5·2 + 4)/3 = 4.33 / 3.
    feeds[0] = {
        **feeds[0],
        "records": [orphan, *feeds[0]["records"]],
        "meta": {**ENVELOPE, "rating_summary": {"average": 4.33, "total_count": 3}},
    }
    site.feeds = feeds
    await db_session.commit()

    r = await admin_client.delete(
        f"/api/feeds/reviews/dataset/{orphan['id']}", params={"page_id": str(page.id)}
    )
    assert r.status_code == 204, r.text
    feed = await _feed(db_session)
    assert [x["author_name"] for x in feed["records"]] == ["Dana", "Priya"]
    # (4.33·3 − 4)/2 = 4.5 — back to the two imported.
    assert feed["meta"]["rating_summary"] == {"average": 4.5, "total_count": 2}
    items = (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page.id)})
    ).json()["items"]
    assert [i["author_name"] for i in items] == ["Dana", "Priya"]

    from models import AuditLog

    ev = (
        await db_session.execute(select(AuditLog).where(AuditLog.target_id == orphan["id"]))
    ).scalar_one()
    assert ev.action == "feed.review.delete"
    assert ev.detail == {"kind": "on-site", "feed_name": FEED, "submission_missing": True}


async def test_dataset_delete_of_an_on_site_record_with_a_row_takes_the_submissions_path(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    """AC-0185.3 — with the submission row present the delete goes through the submissions
    path: row AND record removed, the summary unfolded ONCE (not twice), the event says so."""
    page = await _seed(db_session)
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page))
    (row,) = await _pending(db_session)
    await admin_client.post(
        f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
    )
    assert (await _feed(db_session))["meta"]["rating_summary"]["total_count"] == 3

    r = await admin_client.delete(
        f"/api/feeds/reviews/dataset/{row.id}", params={"page_id": str(page.id)}
    )
    assert r.status_code == 204
    feed = await _feed(db_session)
    assert [x["author_name"] for x in feed["records"]] == ["Dana", "Priya"]
    assert feed["meta"]["rating_summary"] == {"average": 4.5, "total_count": 2}
    assert await _pending(db_session) == []

    from models import AuditLog

    # The approve logged an event on this id too; the delete's is the one under test.
    ev = (
        await db_session.execute(
            select(AuditLog).where(
                AuditLog.target_id == str(row.id), AuditLog.action == "feed.review.delete"
            )
        )
    ).scalar_one()
    assert ev.detail["kind"] == "on-site" and "submission_missing" not in ev.detail


async def test_a_review_approved_on_one_page_is_not_an_orphan_on_another_page_sharing_the_feed(
    anon_client, admin_client, db_session, monkeypatch
) -> None:
    """Cesar's cold read (2026-09-21): a reviews feed is a site-level binding two products may
    share. A review approved on product A must not read as `no submission` from product B's
    Reviews tab — its delete there would take the record path and strand A's row."""
    page_a = await _seed(db_session)
    page_b = Page(
        id=uuid.uuid4(),
        slug="widget-b",
        title="The Other Widget",
        html="",
        js="",
        scss="",
        status="published",
        parent_id=page_a.parent_id,
        content_mode="blocks",
        blocks=[{"type": "media", "feed_name": FEED, "placement": "inline"}],
    )
    db_session.add(page_b)
    await db_session.commit()
    monkeypatch.setattr(reviews, "notify", lambda *a, **k: True)
    async with anon_client as c:
        await c.post("/api/feeds/reviews", json=_body(page_a))
    (row,) = await _pending(db_session)
    await admin_client.post(
        f"/api/feeds/reviews/submissions/{row.id}", json={"decision": "approve"}
    )
    items = (
        await admin_client.get("/api/feeds/reviews/dataset", params={"page_id": str(page_b.id)})
    ).json()["items"]
    # B lists the two imported records only; A's approved review is A's to list and delete.
    assert [i["author_name"] for i in items] == ["Dana", "Priya"]
    assert not any(i.get("submission_missing") for i in items)
