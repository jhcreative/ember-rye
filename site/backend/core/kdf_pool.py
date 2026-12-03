"""The bcrypt pool: where password KDFs run, how many at once, when one is refused (BACKLOG-0529).

Split out of `core/auth.py` (BACKLOG-0233, the 800-line review limit) on its own seam: this module
knows nothing about passwords. It runs whatever callable it is handed on a small thread pool and
bounds the queue. The KDFs themselves, and their async wrappers `verify_password_async` and
`hash_password_async`, stay in `core/auth.py` beside the narrative that justifies them, so the 0529
guard (`tests/test_bcrypt_off_loop_0529.py`) still finds the only sanctioned sync callers there.

The pool's state lives here and only here. Read it as `kdf_pool.bcrypt_pending()`, not through a
copied name: a module-level counter imported by value is a stale copy.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

from fastapi import status

from core.errors import AppError
from core.request_context import REQUEST_ROUTE

_log = logging.getLogger(__name__)

# BACKLOG-0529: how many bcrypt KDFs may run at once in this process, and where they run.
#
# What it defends against: an instance is ONE uvicorn process with one event loop, and the
# login limiter is per key. When the KDF (~200 ms at cost 12) ran inline on the loop, N admitted
# logins from N addresses held the loop for N x 200 ms and every request on the site waited,
# `/api/health` included (Orly, audit run 1, L-02: 50 logins pushed health to 5.75 s, past
# Caddy's 5 s health timeout).
#
# The pool's worker count IS the global semaphore: at most this many KDFs run at once, the rest
# queue, and the loop never runs one. bcrypt releases the GIL while it hashes (measured: a
# main-thread counter ran at full rate while two threads hashed), so a worker costs the loop only
# its scheduling. Two, not cpu_count(): the boxes are 1-2 vCPU, and more workers would buy login
# throughput with CPU taken from the loop, which is the thing being protected. A thread pool
# rather than an asyncio.Semaphore because a module-level semaphore binds to the first loop that
# contends for it.
#
# What would break if removed: route a KDF back onto the loop (call `verify_password` or
# `hash_password` from a request handler) and the stall returns.
# `tests/test_bcrypt_off_loop_0529.py` fails on any such call in a backend or a module backend.
#
# The queue is bounded too. Past `BCRYPT_MAX_PENDING` jobs (running plus waiting) the next one is
# refused with RATE_LIMITED before it queues: at ~10 verifies a second, 16 is under two seconds of
# work, and a login that would wait longer is better told to retry than left holding a request
# open. A 429 says nothing about any account (T-I5); unknown and known emails meet it alike.
# The count is touched only on the event loop's thread, so it needs no lock.
BCRYPT_CONCURRENCY = 2
BCRYPT_MAX_PENDING = 16
# What a person reads when the queue is full. The pool serves sign-in, reset-accept and the
# export re-auth, so it names the site, not one of them. The frontends branch on Retry-After.
BCRYPT_BUSY_MESSAGE = "The site is busy right now. Try again in a few seconds."
BCRYPT_RETRY_AFTER_SECONDS = 1
_bcrypt_pool: ThreadPoolExecutor | None = None
_bcrypt_pending = 0
# BACKLOG-0572 O3: refusals since the process started. A full queue answers 429, and without a
# record an operator cannot tell a load spike from a fault; this count and the log line in
# `run_kdf` are that record. Touched on the event loop's thread only, like `_bcrypt_pending`.
_bcrypt_refusals = 0


def _pool() -> ThreadPoolExecutor:
    """The bcrypt pool, made on first use (and again after a shutdown, for a re-entered app)."""
    global _bcrypt_pool
    if _bcrypt_pool is None:
        _bcrypt_pool = ThreadPoolExecutor(
            max_workers=BCRYPT_CONCURRENCY, thread_name_prefix="bcrypt"
        )
    return _bcrypt_pool


def bcrypt_pending() -> int:
    """KDF jobs running or waiting on the pool right now."""
    return _bcrypt_pending


def bcrypt_refusals() -> int:
    """KDF jobs refused because the queue was full, since the process started."""
    return _bcrypt_refusals


def shutdown_bcrypt_pool() -> None:
    """Close the pool at app shutdown: queued KDFs are cancelled, running ones finish alone."""
    global _bcrypt_pool
    if _bcrypt_pool is not None:
        _bcrypt_pool.shutdown(wait=False, cancel_futures=True)
        _bcrypt_pool = None


async def run_kdf[T](fn: Callable[..., T], *args: str) -> T:
    """Run one KDF on the bcrypt pool, or refuse it with 429 when the queue is full."""
    global _bcrypt_pending, _bcrypt_refusals
    if _bcrypt_pending >= BCRYPT_MAX_PENDING:
        _bcrypt_refusals += 1
        # One structured line per refusal (O3): the route, the pool's size and the wait it
        # advised. Nothing about the caller: no address, no account, so the record is about load.
        _log.warning(
            "bcrypt pool full: route=%s workers=%d pending=%d max_pending=%d retry_after_s=%d "
            "refusals=%d",
            REQUEST_ROUTE.get() or "-",
            BCRYPT_CONCURRENCY,
            _bcrypt_pending,
            BCRYPT_MAX_PENDING,
            BCRYPT_RETRY_AFTER_SECONDS,
            _bcrypt_refusals,
        )
        # Retry-After (PQ-5, BACKLOG-0239): the pool clears ~10 KDFs a second, so a full queue
        # of 16 has room again within about a second.
        #
        # The message is overridden because this refusal is the SITE's load, not the person's
        # attempts: a flood from other addresses refuses a first sign-in with the right password
        # (Cesar's R2, 2026-12-01). RATE_LIMITED's registry text ("try again in a few minutes")
        # would blame them and name a wait sixty times the header's. The override is safe at an
        # auth raise site (errors.py's T-I5 rule): it is one constant, raised the same way on the
        # known and the unknown branch, whatever the lookup returned, so known and unknown emails
        # still meet byte-identical bodies.
        raise AppError(
            "RATE_LIMITED",
            status=status.HTTP_429_TOO_MANY_REQUESTS,
            message=BCRYPT_BUSY_MESSAGE,
            headers={"Retry-After": str(BCRYPT_RETRY_AFTER_SECONDS)},
        )
    _bcrypt_pending += 1
    try:
        return await asyncio.get_running_loop().run_in_executor(_pool(), fn, *args)
    finally:
        _bcrypt_pending -= 1
