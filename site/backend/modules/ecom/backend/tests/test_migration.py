"""Static checks on the M2b branch migration (ADR-0038 / ADR-0058). Run anywhere —
reads the migration source. Covers the branch shape, the table shape + CHECKs, the
CASCADE, the pillar mount, and the clean-uninstall contract (AC-M2b.07)."""

from __future__ import annotations

from pathlib import Path

_MIGRATION = (
    Path(__file__).resolve().parent.parent / "migrations" / "20260730_ecom01_sellable_ext.py"
).read_text()


def test_is_a_branch_root_not_a_rebase() -> None:
    # The migration is the ecom branch root: no chain onto the moving core head.
    assert 'revision = "20260730_ecom01"' in _MIGRATION
    assert "down_revision = None" in _MIGRATION
    assert 'branch_labels = ("ecom",)' in _MIGRATION


def test_depends_on_names_the_core_revisions_it_uses() -> None:
    # Declares the specific core revisions it references, so a later core seed
    # migration cannot invalidate it (ADR-0038, no rebase treadmill).
    assert 'depends_on = ("20260505_0001", "20260702_0022")' in _MIGRATION


def test_fk_cascade_to_pages() -> None:
    # AC-M2b.06 — page_id FKs pages.id ON DELETE CASCADE.
    assert 'sa.ForeignKey("pages.id", ondelete="CASCADE")' in _MIGRATION


def test_value_domain_checks_present() -> None:
    # ADR-0058 §3 — the DB CHECKs are the value-domain backstop only.
    for fragment in (
        "sellable_kind IN ('service', 'physical_good')",
        "price_cents >= 0",
        "char_length(currency) = 3",
        "inventory_units IS NULL OR inventory_units >= 0",
        "shipping_flat_cents IS NULL OR shipping_flat_cents >= 0",
        "bookable IS NULL OR bookable IN ('offered', 'paused')",
    ):
        assert fragment in _MIGRATION


def test_unbuilt_kinds_are_absent_from_the_kind_check() -> None:
    """AC-M2b.09 — at THIS revision only the two live facets are admitted.

    `event` is absent here and added by ecom02 alongside its columns — which is the
    point: admitting a kind before its columns exist creates a row no surface can
    render. `digital_good` is absent from both (reserved, ADR-0058 §6).
    """
    kind_check = _MIGRATION.split("sellable_kind IN")[1].split(")")[0]
    assert "digital_good" not in kind_check
    assert "event" not in kind_check


# ── ecom02 — the event facet migration (M2e) ─────────────────────────────────

_EVENT_MIGRATION = (
    Path(__file__).resolve().parent.parent / "migrations" / "20260730_ecom02_event_facet.py"
).read_text()


def test_event_migration_chains_onto_ecom01() -> None:
    assert 'revision = "20260730_ecom02"' in _EVENT_MIGRATION
    assert 'down_revision = "20260730_ecom01"' in _EVENT_MIGRATION


def test_event_migration_depends_on_the_site_timezone_revision() -> None:
    """An event's stored instant is only renderable against a configured zone, so the
    facet must not install without the core column that holds it."""
    assert 'depends_on = ("20260730_0038",)' in _EVENT_MIGRATION


def test_event_columns_are_nullable_and_capacity_is_its_own() -> None:
    """ADR-0058 §5's facet-addition rule, applied to its first real user.

    Only nullable columns; `capacity` is a NEW column rather than a reuse of
    `inventory_units` (rule 5 — units leave, seats are taken).
    """
    for col in ("capacity", "starts_at", "ends_at"):
        assert f'sa.Column("{col}"' in _EVENT_MIGRATION
    # Every added column is nullable — a NOT NULL would make the OTHER two facets
    # unrepresentable (§5 rule 6). Checked on the add_column CALLS, not the file text.
    added = [line for line in _EVENT_MIGRATION.splitlines() if "sa.Column(" in line]
    assert added and all("nullable=True" in line for line in added)
    # `capacity` is a NEW column, never a reuse of `inventory_units` (§5 rule 5). The
    # column list is what must be free of it — the docstring explains the rule and
    # legitimately names it.
    assert not any("inventory_units" in line for line in added)


def test_event_migration_admits_the_third_facet_and_no_more() -> None:
    assert "sellable_kind IN ('service', 'physical_good', 'event')" in _EVENT_MIGRATION
    # `digital_good` stays out of the CHECK itself (the docstring may name it to say so).
    for clause in _EVENT_MIGRATION.split("sellable_kind IN")[1:]:
        assert "digital_good" not in clause.split(")")[0]


def test_event_window_check_only_binds_when_both_present() -> None:
    """A null end is a legitimate event ('7pm tonight' often has no stated end)."""
    assert "ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at" in _EVENT_MIGRATION


def test_event_downgrade_states_its_data_loss() -> None:
    """Event rows cannot survive the narrowed CHECK, so the deletion is explicit rather
    than discovered as a constraint violation mid-downgrade."""
    assert "DELETE FROM sellable_ext WHERE sellable_kind = 'event'" in _EVENT_MIGRATION


def test_facet_conditional_columns_are_nullable() -> None:
    """ADR-0058 §3 — the DB cannot express 'NOT NULL only when kind = X'.

    Every facet-conditional column is nullable here; the Pydantic union is what makes
    them required per facet. A NOT NULL on any of them would make the OTHER facet
    unrepresentable.
    """
    for col in ("bookable", "inventory_units", "shipping_flat_cents", "sku", "gtin"):
        assert f'sa.Column("{col}"' in _MIGRATION
    # the only NOT NULLs are the common spine + timestamps
    assert 'sa.Column("price_cents", sa.Integer(), nullable=False)' in _MIGRATION
    assert 'sa.Column("sellable_kind", sa.String(), nullable=False)' in _MIGRATION


def test_no_json_blob_column() -> None:
    """ADR-0058 §5 rule 7 / ADR-0057 — no facet may hide in a blob.

    E7 stored feed-shaped shipping as JSONB; that is exactly what the export posture
    forbids, and it is why shipping is now a flat integer-cents column.
    """
    assert "JSONB" not in _MIGRATION
    assert "sa.JSON" not in _MIGRATION


def test_seeds_the_storefront_pillar_idempotently() -> None:
    # Sellables gather under one pillar; the mount never clobbers a client's own page.
    assert "INSERT INTO pages" in _MIGRATION
    assert "'shop'" in _MIGRATION and "'ecom'" in _MIGRATION
    assert "WHERE NOT EXISTS" in _MIGRATION


def test_downgrade_drops_table_and_pillar_explicitly() -> None:
    """AC-M2b.07 — uninstall is an explicit DROP, never a prefix scan.

    `pages` is untouched beyond removing the module's own mount, so a former sellable
    reverts to a plain core page (ADR-0040 §A3).
    """
    assert 'op.drop_table("sellable_ext")' in _MIGRATION
    assert "DELETE FROM pages WHERE page_mode = 'module' AND module_key = 'ecom'" in _MIGRATION


# ── ecom19 — the order's SKU, the buyer's note and the gift card (v1.0.2 S0) ─────────────

_ECOM19 = (
    Path(__file__).resolve().parent.parent / "migrations" / "20261002_ecom19_order_notes_gift.py"
).read_text()


def test_ecom19_chains_onto_ecom18() -> None:
    assert 'revision = "20261002_ecom19"' in _ECOM19
    assert 'down_revision = "20261001_ecom18"' in _ECOM19


def test_ecom19_adds_the_five_columns_with_their_caps_and_defaults() -> None:
    """The lengths are the contract's caps held by Postgres too; the booleans default false so
    every existing order is not a gift and every shop does not offer one (no data step)."""
    for fragment in (
        '"mod_ecom_transaction_line", sa.Column("sku", sa.String(), nullable=True)',
        'sa.Column("buyer_note", sa.String(length=500), nullable=True)',
        'sa.Column("is_gift", sa.Boolean(), nullable=False, server_default=sa.false())',
        'sa.Column("gift_message", sa.String(length=200), nullable=True)',
        'sa.Column("gift_enabled", sa.Boolean(), nullable=False, server_default=sa.false())',
    ):
        assert fragment in _ECOM19
    assert "op.execute" not in _ECOM19, "ecom19 has no data step (ADR-0109)"


def test_ecom19_downgrade_drops_all_five_and_says_it_is_lossy() -> None:
    downgrade = _ECOM19.split("def downgrade()")[1]
    for table, column in (
        ("mod_ecom_config", "gift_enabled"),
        ("mod_ecom_transaction", "gift_message"),
        ("mod_ecom_transaction", "is_gift"),
        ("mod_ecom_transaction", "buyer_note"),
        ("mod_ecom_transaction_line", "sku"),
    ):
        assert f'op.drop_column("{table}", "{column}")' in downgrade
    assert "LOSSY" in _ECOM19 and "backup restore" in _ECOM19


def test_ecom19_columns_match_the_models() -> None:
    """The migration and the mixins say the same thing, so `create_all` (SQLite tests) and
    `alembic upgrade` (every instance) build the same columns."""
    from modules.ecom.backend.models import EcomConfig, EcomTransaction, EcomTransactionLine

    txn = EcomTransaction.__table__.columns
    assert txn["buyer_note"].type.length == 500 and txn["buyer_note"].nullable
    assert txn["gift_message"].type.length == 200 and txn["gift_message"].nullable
    assert not txn["is_gift"].nullable and txn["is_gift"].server_default is not None
    assert EcomTransactionLine.__table__.columns["sku"].nullable
    gift_enabled = EcomConfig.__table__.columns["gift_enabled"]
    assert not gift_enabled.nullable and gift_enabled.server_default is not None
