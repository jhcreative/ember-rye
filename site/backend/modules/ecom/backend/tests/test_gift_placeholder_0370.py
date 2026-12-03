"""BACKLOG-0370 — the gift card box's placeholder is the shop's to set (Shipping & Tax).

Vendored-instance context, like every module test. NULL reads as the default; a PUT that omits the
field leaves it (BACKLOG-0220's rule); "" or null resets it; it is one line and at most 80 chars.
"""

from __future__ import annotations

from pathlib import Path

from httpx import AsyncClient
from sqlalchemy import String

from modules.ecom.backend.portability import CONFIG_COLUMNS
from modules.ecom.backend.shop_words import GIFT_PLACEHOLDER_DEFAULT

SHIPPING = "/api/modules/ecom/shipping"
STOREFRONT = "/api/modules/ecom/storefront"

_ECOM20 = (
    Path(__file__).resolve().parent.parent / "migrations" / "20261005_ecom20_gift_placeholder.py"
).read_text()


def test_the_default_is_johns_words() -> None:
    assert GIFT_PLACEHOLDER_DEFAULT == "Add text for hand written note"


async def test_placeholder_round_trips_and_reads_as_the_default_when_unset_AC5(
    editor_client: AsyncClient, anon_client: AsyncClient
) -> None:
    fresh = await editor_client.get(SHIPPING)
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["gift_placeholder"] is None
    assert (await anon_client.get(STOREFRONT)).json()[
        "gift_placeholder"
    ] == GIFT_PLACEHOLDER_DEFAULT

    put = await editor_client.put(SHIPPING, json={"gift_placeholder": "  Write   your card\nhere "})
    assert put.status_code == 200, put.text
    assert put.json()["gift_placeholder"] == "Write your card here"  # one line, collapsed
    assert (await anon_client.get(STOREFRONT)).json()["gift_placeholder"] == "Write your card here"

    # Omitted (the bands-only client, and the gift toggle alone) leaves it.
    tiers = await editor_client.put(
        SHIPPING, json={"tiers": [{"min_items": 1, "max_items": None, "cents": 600}]}
    )
    assert tiers.json()["gift_placeholder"] == "Write your card here"
    assert (await editor_client.put(SHIPPING, json={"gift_enabled": True})).json()[
        "gift_placeholder"
    ] == "Write your card here"

    # "" and null both reset to the default.
    for reset in ("", None, "   "):
        r = await editor_client.put(SHIPPING, json={"gift_placeholder": reset})
        assert r.status_code == 200, r.text
        assert r.json()["gift_placeholder"] is None
        assert (await anon_client.get(STOREFRONT)).json()[
            "gift_placeholder"
        ] == GIFT_PLACEHOLDER_DEFAULT
        await editor_client.put(SHIPPING, json={"gift_placeholder": "x"})


async def test_placeholder_is_capped_at_80_AC5(editor_client: AsyncClient) -> None:
    assert (
        await editor_client.put(SHIPPING, json={"gift_placeholder": "x" * 80})
    ).status_code == 200
    assert (
        await editor_client.put(SHIPPING, json={"gift_placeholder": "x" * 81})
    ).status_code == 422


def test_placeholder_travels_with_the_config() -> None:
    assert "gift_placeholder" in CONFIG_COLUMNS


def test_ecom20_chains_onto_ecom19_with_its_cap_and_no_data_step() -> None:
    assert 'revision = "20261005_ecom20"' in _ECOM20
    assert 'down_revision = "20261002_ecom19"' in _ECOM20
    assert 'sa.Column("gift_placeholder", sa.String(length=80), nullable=True)' in _ECOM20
    assert "op.execute" not in _ECOM20, "ecom20 has no data step (ADR-0109)"
    assert (
        'op.drop_column("mod_ecom_config", "gift_placeholder")'
        in _ECOM20.split("def downgrade()")[1]
    )


def test_ecom20_column_matches_the_model() -> None:
    from modules.ecom.backend.models import EcomConfig

    col = EcomConfig.__table__.columns["gift_placeholder"]
    assert isinstance(col.type, String) and col.type.length == 80 and col.nullable


async def test_placeholder_is_cleaned_before_its_length_is_judged(
    editor_client: AsyncClient,
) -> None:
    """0369's cold review, N2: a NUL would make Postgres raise (a 500 on an editor route), and text
    that collapses to 80 or fewer must not be refused for its raw length."""
    nul = await editor_client.put(SHIPPING, json={"gift_placeholder": "Write\x00 it\x07 here"})
    assert nul.status_code == 200, nul.text
    assert nul.json()["gift_placeholder"] == "Write it here"
    spaced = "word " * 16  # 80 characters once collapsed and trimmed (79), 160 raw with doubles
    roomy = await editor_client.put(SHIPPING, json={"gift_placeholder": spaced.replace(" ", "  ")})
    assert roomy.status_code == 200, roomy.text
    assert len(roomy.json()["gift_placeholder"]) <= 80
