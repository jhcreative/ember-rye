"""A failed render is remembered (BACKLOG-0532), so a public request does not decode again.

Moved out of `routers/media.py` (BACKLOG-0233's length line); the media router re-exports the
names it uses. A variant the encoder refuses (WebP's 16,383 px side on an extreme-aspect source; a
save on a full disk) used to raise on EVERY public request: a 500, the original decoded again each
time, nothing cached. Now it is a refusal (the route serves the original) and the key is kept here,
so the next request skips the decode. Bounded, oldest out first, and timed: a failed save is
transient, and a key that always fails costs one render per TTL. Touched only on the event loop
(the render raises across the threadpool), so it needs no lock.
"""

from __future__ import annotations

import time
from collections import OrderedDict

FAILED_RENDERS_MAX = 1024
FAILED_RENDER_TTL_S = 600.0
_failed_renders: OrderedDict[str, float] = OrderedDict()


def _remember_failure(key: str) -> None:
    _failed_renders[key] = time.monotonic()
    _failed_renders.move_to_end(key)
    while len(_failed_renders) > FAILED_RENDERS_MAX:
        _failed_renders.popitem(last=False)


def _failed_recently(key: str) -> bool:
    at = _failed_renders.get(key)
    if at is not None and time.monotonic() - at >= FAILED_RENDER_TTL_S:
        del _failed_renders[key]
        return False
    return at is not None
