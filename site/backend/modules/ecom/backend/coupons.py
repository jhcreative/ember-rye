"""Coupons — one row, two independent effects (ecom08, ADR-0091 §3).

John's requirement, 2026-09-05: a flat dollar amount off the order, a percentage off the
order, free shipping, and any discount combined with free shipping. Rockstar Blends runs a
friends-and-family code today through a BigCommerce checkout script and a landing page that
adds to cart and redirects; that whole mechanism collapses into a row here.

THE ROW HAS TWO EFFECTS AND THEY ARE INDEPENDENT. `kind`/`value` say what comes off the
subtotal; `free_shipping` says whether the shipping line is waived. `kind = "none"` with
`free_shipping = true` is the free-shipping-only code; `kind = "percent"` with
`free_shipping = true` is the combined one. No stacking of two codes, no product scoping,
no buy-one-get-one — none of which any client has asked for, and each of which is a
promotion engine rather than a coupon.

────────────────────────────────────────────────────────────────────────────────────────────
WHY THE ARITHMETIC IS INTEGER AND THE ORDER IS FIXED

  discount = min(subtotal, amount)                      for kind = amount
  discount = (subtotal * value_bp + 5_000) // 10_000    for kind = percent  (half up)

`value` for a percent is BASIS POINTS — 1000 is 10.00% — for the same reason tax rates are
thousandths of a percent: this number multiplies money and must be exact. The application
order at checkout is fixed and written down (ADR-0091 §3): subtotal → discount → shipping
tier → shipping waived → tax on the DISCOUNTED base. Tax on the pre-discount base would
collect tax on money the buyer never paid.

────────────────────────────────────────────────────────────────────────────────────────────
WHY EVERY REFUSAL NAMES ITS REASON, AND WHY `uses` COUNTS ONLY PAID ORDERS

A rejected code is a `CouponInvalid` carrying one of a closed set of reasons — unknown,
disabled, not_yet_active, expired, exhausted — and the checkout shows that reason verbatim.
A silent no-op (order goes through at full price) is the worst available behaviour: the
buyer typed a code, saw no error, and paid more than they expected (DOD-5).

`uses` increments in `_mark_paid`, never at checkout creation. A checkout that is
abandoned — or a bot that opens a thousand of them — must not exhaust a code that no money
ever moved on.

THE SECURITY POSTURE (Orly reviews, ADR-0091 §3). A coupon code is a public string that
changes a price. The checkout route already carries the per-IP write limit, so code
guessing is rate-limited with everything else; codes are matched case-insensitively but
never enumerated, and "unknown" and "disabled" both come back as a refusal — the reason
differs so a merchant's own customer gets a useful message, and the timing does not,
because both are the same single indexed lookup.
"""

from __future__ import annotations

import zlib
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from .models import EcomCoupon, EcomTransaction

CouponReason = Literal["unknown", "disabled", "not_yet_active", "expired", "exhausted"]

# Basis points in 100%. The divisor for the percent arithmetic.
_BP_SCALE = 10_000

# The first key of the two-key advisory lock a capped code is checked under (BACKLOG-0530).
# Postgres keeps the two-key space apart from the one-bigint space `reservation.py` locks
# stock in, so a coupon lock can never collide with a stock lock. Any constant would do;
# this one spells "CPN0" in ASCII so it reads in pg_locks.
_COUPON_LOCK_SPACE = 0x43504E30


class CouponInvalid(Exception):
    """The code cannot be applied. `reason` is one of `CouponReason`."""

    def __init__(self, reason: CouponReason):
        super().__init__(reason)
        self.reason: CouponReason = reason


@dataclass(frozen=True)
class CouponApplied:
    """What a valid code does to THIS order — frozen onto the transaction."""

    code: str
    discount_cents: int
    free_shipping: bool


def normalize_code(value: str) -> str:
    """The stored and matched form: trimmed, upper-cased.

    A buyer typing `family2025`, `FAMILY2025 ` or `Family2025` means the same code. Stored
    upper so the unique constraint is the case-insensitive one without a functional index.
    """
    return value.strip().upper()


def discount_for(subtotal_cents: int, kind: str, value: int) -> int:
    """The cents off a subtotal — never more than the subtotal, never negative.

    Half-up rounding for the percent case, stated the same way `tax.tax_for` states it.
    """
    if subtotal_cents <= 0:
        return 0
    if kind == "amount":
        return min(subtotal_cents, max(0, value))
    if kind == "percent":
        return min(subtotal_cents, (subtotal_cents * value + _BP_SCALE // 2) // _BP_SCALE)
    return 0


def allocate_discount(line_totals: list[int], discount_cents: int) -> list[int]:
    """Spread an order-level discount across its lines, in cents, summing exactly.

    WHY THIS EXISTS. Tax is computed per line (a t-shirt and a ticket carry different rates
    and can answer to different states), so an order-level discount has to be expressed as
    per-line reductions before tax can be taken on the DISCOUNTED base. Taxing the full
    subtotal would collect tax on money the buyer never paid.

    Proportional by line total, largest-remainder so the parts sum to the whole and no line
    goes below zero. Deterministic: ties on the remainder go to the earlier line, so the
    same cart always allocates the same way.
    """
    total = sum(line_totals)
    if total <= 0 or discount_cents <= 0:
        return [0 for _ in line_totals]
    discount_cents = min(discount_cents, total)
    raw = [(lt * discount_cents, i) for i, lt in enumerate(line_totals)]
    floors = [n // total for n, _ in raw]
    short = discount_cents - sum(floors)
    order = sorted(range(len(raw)), key=lambda i: (-(raw[i][0] % total), i))
    for i in order[:short]:
        floors[i] += 1
    return floors


def _aware(value: datetime | None, now: datetime) -> datetime | None:
    """A stored timestamp compared against an aware `now`.

    SQLite (the default test path) hands back naive datetimes; Postgres hands back aware.
    A naive value is read in `now`'s own zone rather than the comparison being loosened.
    """
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=now.tzinfo)


def check_coupon(row: EcomCoupon | None, *, now: datetime, holds: int = 0) -> None:
    """Raise `CouponInvalid` with the first reason that applies; return on a usable row.

    Pure, so the reasons can be unit-tested without a session. Order matters and is
    deliberate: a disabled code says "disabled" even if it is also expired, because
    disabling is the merchant's most recent and most intentional act.

    `holds` is the number of LIVE pending checkouts already carrying this code. They count
    toward `max_uses` here (Cesar's review, 2026-09-08): two buyers who each open a checkout
    inside the 30-minute hold would otherwise both pass a one-use cap and both settle.
    """
    if row is None:
        raise CouponInvalid("unknown")
    if not row.enabled:
        raise CouponInvalid("disabled")
    starts = _aware(row.active_from, now)
    if starts is not None and now < starts:
        raise CouponInvalid("not_yet_active")
    ends = _aware(row.active_to, now)
    if ends is not None and now > ends:
        raise CouponInvalid("expired")
    if row.max_uses is not None and row.uses + holds >= row.max_uses:
        raise CouponInvalid("exhausted")


def _code_lock_key(tenant_id: str, normalized: str) -> int:
    """A stable signed 32-bit key for tenant + code (the two-key lock takes two int4s).

    CRC32, as `reservation._lock_id` uses, never `hashtext` (not stable across majors). A
    collision costs two codes a moment of mutual waiting, never a wrong answer: the count that
    follows is read per code.
    """
    crc = zlib.crc32(f"{tenant_id}\x00{normalized}".encode())
    return crc - (1 << 32) if crc >= (1 << 31) else crc


async def resolve_coupon(
    session: AsyncSession,
    *,
    tenant_id: str,
    code: str,
    subtotal_cents: int,
    now: datetime,
) -> CouponApplied:
    """Look the code up, check it, and price its effect on this subtotal.

    THE CAP IS CHECKED UNDER A LOCK HELD TO THE CHECKOUT'S COMMIT (BACKLOG-0530). Security-
    and money-critical, so the why. WHAT THIS DEFENDS AGAINST: `max_uses` counts settled uses
    plus live holds (`check_coupon`), and a hold is the pending row the checkout writes at its
    COMMIT. Read without a lock, every checkout in flight saw the same count, so five
    concurrent checkouts with a one-use code all passed and all five held it (Orly, measured
    on Postgres 16, 2026-12-02). HOW: a transaction-scoped advisory lock on tenant + code,
    taken BEFORE the row and the holds are read, released by Postgres at the checkout's COMMIT
    or ROLLBACK. The next checkout for the same code waits here, then reads the committed hold
    (READ COMMITTED takes a fresh snapshot per statement) and is refused by name.

    WHY AN ADVISORY LOCK, NOT `SELECT … FOR UPDATE` ON THE ROW. The settle path updates this
    row (`count_use`) after taking stock; a checkout holding the row lock while it waits on a
    stock lock (`reservation.reserve`) is the other half of a lock cycle. The advisory lock is
    taken only by checkouts, so a settlement never waits on one, and every checkout takes it
    before any stock lock, so the order is the same everywhere. Every code takes it, capped or
    not: whether a code is capped is read from the row the lock guards, and reading it first
    would reopen the race. An uncapped code waits only behind checkouts for the same code, for
    the few milliseconds to their commit. SQLite has no advisory locks and one shared connection
    in the tests, so nothing can interleave there.
    """
    normalized = normalize_code(code)
    bind = session.bind
    if bind is not None and bind.dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:space, :key)"),
            {"space": _COUPON_LOCK_SPACE, "key": _code_lock_key(tenant_id, normalized)},
        )
    row = (
        await session.execute(
            select(EcomCoupon).where(
                EcomCoupon.tenant_id == tenant_id, EcomCoupon.code == normalized
            )
        )
    ).scalar_one_or_none()
    holds = 0
    if row is not None and row.max_uses is not None:
        holds = int(
            (
                await session.execute(
                    select(func.count()).where(
                        EcomTransaction.tenant_id == tenant_id,
                        EcomTransaction.coupon_code == row.code,
                        EcomTransaction.state == "pending_payment",
                        EcomTransaction.expires_at > now,
                    )
                )
            ).scalar_one()
        )
    check_coupon(row, now=now, holds=holds)
    assert row is not None  # check_coupon raised otherwise; narrows for the type checker
    return CouponApplied(
        code=row.code,
        discount_cents=discount_for(subtotal_cents, row.kind, row.value),
        free_shipping=row.free_shipping,
    )


@dataclass(frozen=True)
class OverCap:
    """A settlement that took a code past its cap: what the audit row records."""

    code: str
    uses: int
    max_uses: int


async def count_use(session: AsyncSession, *, tenant_id: str, code: str | None) -> OverCap | None:
    """Increment `uses` for a settled payment. Called from `_mark_paid`, nowhere else, and only
    by the request that won the settlement claim (BACKLOG-0306) — once per payment.

    A code that was deleted between checkout and payment simply has nothing to increment;
    the transaction still records the code it was sold under.

    PAST THE CAP, IT COUNTS AND SAYS SO (BACKLOG-0530). The checkout lock keeps live holds
    within the cap, but a hold that lapsed can still be paid (the claim matches any
    `pending_payment` row), after another order took its slot. By then the processor has the
    money, so refusing here would strand a charge, and skipping the count would make `uses`
    under-report paid orders. So the use is counted and the overrun returned, for `_mark_paid`
    to write one `coupon.over_cap` audit row. Never silent, never a lie in the counter.
    """
    if not code:
        return None
    # An atomic `uses = uses + 1` in the database, not a read-modify-write in Python: two
    # settlements interleaving would otherwise both read 0 and both write 1. RETURNING reads
    # the count this statement wrote, so the over-cap test sees no other request's write.
    counted = (
        await session.execute(
            update(EcomCoupon)
            .where(EcomCoupon.tenant_id == tenant_id, EcomCoupon.code == code)
            .values(uses=EcomCoupon.uses + 1)
            .returning(EcomCoupon.uses, EcomCoupon.max_uses)
        )
    ).one_or_none()
    if counted is None:
        return None
    uses, max_uses = counted
    if max_uses is not None and uses > max_uses:
        return OverCap(code=code, uses=uses, max_uses=max_uses)
    return None
