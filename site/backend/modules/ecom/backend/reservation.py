"""No oversell — one advisory lock for the last unit and the last seat (M3c, ADR-0055).

THE GUARANTEE THAT ONLY EXISTS AT CHECKOUT. Nothing consumes a unit or a seat until
something is BOUGHT: at M2b nothing decremented `inventory_units`, at M2e nothing
decremented `capacity`, and at M2g nothing decremented a variant's count. The reservation
belongs where the transaction is, and it protects physical goods exactly as it protects
events — overselling is not event-specific, and leaving it on the event facet would have
shipped unprotected the facet Rockstar Blends actually sells.

Payment-adjacent and concurrency-critical, so the why is spelled out (pedagogical-comments
standard).

═══ HOW IT WORKS ═══

1. **The hold IS a pending transaction** (ADR-0055 / ADR-0057 §3). There is no reservation
   table: a `pending_payment` row whose `expires_at` is still in the future is holding what
   its lines name. That is what makes AC-M3c.05 answerable — an abandoned checkout releases
   when its window passes, with no sweeper to run and nothing to leak.

2. **The lock points at the row that is BOUGHT** (AC-M3c.08, ECOM-FRESH-M2g): the variant
   row where a sellable has variants, the extension row where it does not. One rule, so the
   lock site never branches on facet — units and seats are the same problem wearing
   different nouns, and AC-M3c.07 is what keeps a fourth countable facet from touching this
   file at all.

3. **`pg_advisory_xact_lock`, held to COMMIT.** Taken inside the checkout's own transaction
   and released by Postgres when it ends, so a crash between check and write cannot strand a
   lock. Two concurrent checkouts for the last shirt serialise here: the first counts 1
   available and writes its line; the second waits, then counts 0 and is refused.

4. **Locks are taken in a DETERMINISTIC ORDER** — sorted by key. Two carts holding the same
   two sellables in opposite orders would otherwise deadlock, and a deadlock in checkout is a
   500 for a buyer with their card out.

═══ WHAT THIS IS NOT ═══

SQLite has no advisory locks, so on the unit path this degrades to the arithmetic alone —
correct in a single process, and proving nothing about concurrency. That is why AC-M3c.03
requires the Postgres result to be REPORTED rather than assumed: a green in-tree run is not
evidence here, and `test_reservation.py` skips the concurrent cases honestly rather than
passing them vacuously.
"""

from __future__ import annotations

import uuid
import zlib
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import ColumnElement, case, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from .models import EcomSellableVariant, EcomTransaction, EcomTransactionLine, SellableExt


@dataclass(frozen=True)
class Countable:
    """One thing a cart wants, and how much of it.

    `key` is the identity of the row that holds the count — page id, plus the variant values
    when there are any. It is the lock key AND the aggregation key, deliberately: two cart
    lines for the same combination must be one claim (AC-M3c.04), and the thing they are one
    claim ON is the thing the lock protects.
    """

    page_id: uuid.UUID
    variant_values: tuple[str, ...]
    quantity: int
    #: What the row itself has. None means "not counted" — a service, which cannot oversell.
    available: int | None
    title: str

    @property
    def key(self) -> str:
        return "|".join((str(self.page_id), *self.variant_values))


class Oversold(Exception):
    """Raised when a claim cannot be met. Carries the title so the refusal can name it."""

    def __init__(self, title: str) -> None:
        self.title = title
        super().__init__(f"{title} is no longer available in that quantity")


def countable_for(
    *,
    page_id: uuid.UUID,
    title: str,
    quantity: int,
    row: SellableExt,
    variant: EcomSellableVariant | None,
) -> Countable:
    """What this line claims, and from which row.

    The variant's count when a variant was chosen; otherwise the facet's own column. A
    service returns `available=None` — it has no countable resource at all, which is what
    makes it the null facet, and inventing a number for it would be a fabrication.
    """
    values: tuple[str, ...] = ()
    available: int | None
    if variant is not None:
        values = tuple(v for v in (variant.option_1_value, variant.option_2_value) if v)
        available = variant.count_available
    elif row.sellable_kind == "physical_good":
        available = row.inventory_units
    elif row.sellable_kind == "event":
        available = row.capacity
    else:
        available = None
    return Countable(
        page_id=page_id,
        variant_values=values,
        quantity=quantity,
        available=available,
        title=title,
    )


def aggregate(claims: list[Countable]) -> list[Countable]:
    """Merge claims on the SAME row before checking any of them (AC-M3c.04).

    The intra-cart duplicate edge, and it needs no concurrency at all to bite: a cart holding
    1 + 1 of a last-one item passes two independent checks and oversells itself. Merging
    first is the whole fix, and doing it here — rather than at the lock site — means every
    caller gets it.
    """
    merged: dict[str, Countable] = {}
    for claim in claims:
        existing = merged.get(claim.key)
        merged[claim.key] = (
            claim
            if existing is None
            else Countable(
                page_id=claim.page_id,
                variant_values=claim.variant_values,
                quantity=existing.quantity + claim.quantity,
                available=claim.available,
                title=claim.title,
            )
        )
    # Sorted by key so every checkout takes its locks in the SAME order — see §4 of the
    # module docstring. This ordering is load-bearing, not tidiness.
    return [merged[k] for k in sorted(merged)]


def _lock_id(key: str) -> int:
    """A stable 63-bit lock id for a row identity.

    `pg_advisory_xact_lock` takes bigints, not strings. CRC32 of the key gives a stable
    number without a round trip through `hashtext` (whose value is not guaranteed stable
    across major versions). A collision costs two unrelated sellables a moment of mutual
    waiting — never a wrong answer, because the count that follows is read per row.
    """
    return zlib.crc32(key.encode("utf-8"))


async def _held(session: AsyncSession, claim: Countable, now: datetime) -> int:
    """How much of this row is already spoken for by LIVE holds.

    A hold is a `pending_payment` transaction whose window has not passed (§1). An expired
    one is not counted, which is exactly how an abandoned checkout releases what it held
    without a sweeper — AC-M3c.05, answered by a WHERE clause rather than by a promise.
    """
    conditions = [
        EcomTransactionLine.page_id == claim.page_id,
        EcomTransaction.state == "pending_payment",
        EcomTransaction.expires_at > now,
    ]
    # The variant pair is part of the identity: a hold on Small must not block Large.
    first = claim.variant_values[0] if len(claim.variant_values) > 0 else None
    second = claim.variant_values[1] if len(claim.variant_values) > 1 else None
    conditions.append(
        EcomTransactionLine.variant_1_value == first
        if first is not None
        else EcomTransactionLine.variant_1_value.is_(None)
    )
    conditions.append(
        EcomTransactionLine.variant_2_value == second
        if second is not None
        else EcomTransactionLine.variant_2_value.is_(None)
    )
    total = (
        await session.execute(
            select(func.coalesce(func.sum(EcomTransactionLine.quantity), 0))
            .select_from(EcomTransactionLine)
            .join(EcomTransaction, EcomTransaction.id == EcomTransactionLine.transaction_id)
            .where(*conditions)
        )
    ).scalar_one()
    return int(total or 0)


async def reserve(
    session: AsyncSession,
    claims: list[Countable],
    *,
    now: datetime,
) -> None:
    """Take the locks and refuse anything that cannot be met. Raises `Oversold`.

    Called INSIDE the checkout's transaction, immediately before its rows are written, so the
    check and the write are one atomic act. The caller writes the transaction; that row then
    IS the hold, which is why nothing here decrements a column: stock is a derived number
    (what the row has, minus what live holds claim), and a decrement would have to be undone
    on every abandoned checkout.
    """
    merged = aggregate(claims)
    counted = [c for c in merged if c.available is not None]
    if not counted:
        return

    is_postgres = session.bind is not None and session.bind.dialect.name == "postgresql"

    for claim in counted:
        if is_postgres:
            # Transaction-scoped: released at COMMIT or ROLLBACK by Postgres itself, so a
            # crash between this line and the write cannot strand it.
            await session.execute(
                text("SELECT pg_advisory_xact_lock(:lock_id)"), {"lock_id": _lock_id(claim.key)}
            )
        remaining = (claim.available or 0) - await _held(session, claim, now)
        if claim.quantity > remaining:
            raise Oversold(claim.title)


def _floored(
    column: InstrumentedAttribute[int] | InstrumentedAttribute[int | None], quantity: int
) -> ColumnElement[int]:
    """`column - quantity`, never below zero — in SQL both dialects speak.

    A CASE rather than `GREATEST`, which Postgres has and SQLite does not.
    """
    return case((column - quantity < 0, 0), else_=column - quantity)


async def consume_stock(session: AsyncSession, transaction_id: uuid.UUID) -> None:
    """Permanently remove what a PAID transaction took (found live, 2026-08-02).

    ═══ THE BUG THIS FIXES ═══

    `reserve` deliberately decrements nothing: a `pending_payment` row IS the hold, so stock
    is derived (what the row has, minus what live holds claim) and an abandoned checkout
    releases itself. That is right — for the PENDING half.

    Nothing ever handled the other half. The moment a transaction became `paid` it left
    `pending_payment`, `_held` stopped counting it, and no column had ever moved — so **the
    stock came back**. A shop could sell the same three glasses forever, and the page went on
    advertising them. Measured on a live instance: two paid t-shirt orders, `inventory_units`
    still 24.

    ═══ WHY DECREMENT HERE AND NOT AT RESERVE ═══

    The objection in `reserve` — "a decrement would have to be undone on every abandoned
    checkout" — is an argument about RESERVE time, and it holds. It does not apply here.
    `paid` is TERMINAL: it cannot be abandoned and it cannot expire. So the two halves each
    get the mechanism that suits them — pending is derived and self-releasing, paid is
    permanent and written down.

    It also makes the two numbers agree. `derive_availability` reads `inventory_units`
    straight, so the page said "3 left" while checkout refused — the contradiction that made
    this visible. After this, the column means what the author thinks it means: how many are
    left to sell.

    ═══ WHAT THIS DEFENDS AGAINST ═══

    The arithmetic is done BY POSTGRES (`col = col - :qty`), never read into Python and
    written back. Two buyers paying at the same moment for the same row would otherwise both
    read 3, both write 2, and one unit would be sold twice with no error anywhere — the
    classic lost update, and the one place it would cost real goods.

    The floor is a CASE, not `GREATEST`: `greatest()` is Postgres-only and SQLite has no such
    function, so it would have worked in production and failed only in the test suite — the
    worst direction for a dialect difference to point. A count must never go negative; if it
    ever would have, the oversell already happened upstream and a negative column would only
    make the page lie in a new direction.

    Idempotency is the CALLER's: calling it twice for one transaction would double-consume.
    Its one caller, `_mark_paid`, runs it only after winning the conditional claim
    (`UPDATE … WHERE state = 'pending_payment'`, BACKLOG-0306 / ADR-0110) and in the same
    transaction. A READ of the state is not a guard — two requests can both read
    `pending_payment` — which is how one payment once consumed stock five times.
    """
    # NO AUTOFLUSH. Every `session.execute` here would otherwise flush whatever else the
    # caller has pending — at the charge site that includes the email module's mirror job,
    # queued moments earlier by the same request. Consuming stock has no business forcing
    # another module's write, and doing so made these statements fail on a session whose
    # other pending object could not be flushed yet. The caller commits; that is when
    # everything lands, together, as one transaction.
    with session.no_autoflush:
        lines = (
            (
                await session.execute(
                    select(EcomTransactionLine).where(
                        EcomTransactionLine.transaction_id == transaction_id
                    )
                )
            )
            .scalars()
            .all()
        )

        for line in lines:
            if line.quantity <= 0:
                continue
            # The row that is BOUGHT holds the count — the same rule `countable_for` applies, so
            # a fourth countable facet changes one function rather than two.
            if line.variant_1_value is not None:
                await session.execute(
                    update(EcomSellableVariant)
                    .where(
                        EcomSellableVariant.page_id == line.page_id,
                        EcomSellableVariant.option_1_value == line.variant_1_value,
                        EcomSellableVariant.option_2_value == line.variant_2_value,
                        EcomSellableVariant.count_available.is_not(None),
                    )
                    .values(
                        count_available=_floored(EcomSellableVariant.count_available, line.quantity)
                    )
                )
            elif line.sellable_kind == "physical_good":
                await session.execute(
                    update(SellableExt)
                    .where(
                        SellableExt.page_id == line.page_id,
                        SellableExt.inventory_units.is_not(None),
                    )
                    .values(inventory_units=_floored(SellableExt.inventory_units, line.quantity))
                )
            elif line.sellable_kind == "event":
                # Seats, same rule as units. A sold seat is gone from the room.
                await session.execute(
                    update(SellableExt)
                    .where(SellableExt.page_id == line.page_id, SellableExt.capacity.is_not(None))
                    .values(capacity=_floored(SellableExt.capacity, line.quantity))
                )
            # A service has no countable resource — nothing to consume, and inventing one would
            # be a fabrication (the null facet, per `countable_for`).
