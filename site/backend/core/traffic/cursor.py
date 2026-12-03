"""The raw access log as one ordered byte stream across Caddy's rolls (BACKLOG-0265 S2, §2.6).

CONTAINMENT (Orly O-4). This package is the only code that touches the log directory. It reads
ONLY regular files named `access.log` or `access-<stamp>.log.gz`: never a symlink (a symlink
planted in the directory could point the backend at any file its group can read), never another
name. It never writes there (the mount is read-only anyway), and nothing it reads leaves this
package except parsed, classified counts.

HOW A FILE IS FOLLOWED THROUGH A ROLL (Orly I-2). Caddy renames a full `access.log` to
`access-<stamp>.log`, gzips that to a NEW inode, and removes the original. So a cursor holds the
sha256 of the file's FIRST line, not just its inode: the first line survives the rename and the
gzip, and the decompressed byte offset inside the `.gz` is the same offset it had in the live
file. Rolled files sort by name, which is by time, and the live file is always last.

Two honest states come out of this, never a silent zero:
- the cursor's file is between names (renamed, not yet gzipped): `pending` → "catching up";
- the cursor's file is gone for good (aged out unread): a gap, marked as one.
"""

from __future__ import annotations

import gzip
import hashlib
import io
import os
import re
import stat
import zlib
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from core.traffic.parse import MAX_LINE_BYTES

LIVE_NAME = "access.log"
_ROLLED = re.compile(r"^access-[0-9A-Za-z._:+-]{1,80}\.log\.gz$")
_PENDING = re.compile(r"^access-[0-9A-Za-z._:+-]{1,80}\.log$")
_CHUNK = 1 << 20
_HEAD_LIMIT = 1 << 20  # a first line longer than this is hashed on its first MiB


class LogUnavailable(Exception):
    """The directory is missing or cannot be read. `reason` is safe to show: it names no path."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class LogFile:
    path: Path
    inode: int
    gz: bool
    head: bytes | None  # sha256 of the first complete line; None while there is none


@dataclass(frozen=True, slots=True)
class Position:
    """A line boundary in the stream: `offset` decompressed bytes into `files[index]`."""

    index: int
    offset: int


@dataclass(frozen=True, slots=True)
class RawLine:
    start: Position
    end: Position  # the position just after this line's newline
    data: bytes  # empty when oversize
    oversize: bool
    nbytes: int


def _open(path: Path, gz: bool) -> io.BufferedIOBase:
    # O_NOFOLLOW: the name was checked as a regular file by lstat, and this closes the window in
    # which it could be swapped for a symlink before the open.
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    raw = os.fdopen(fd, "rb")
    return gzip.GzipFile(fileobj=raw, mode="rb") if gz else raw


def _head_sha(path: Path, gz: bool) -> bytes | None:
    buf = b""
    try:
        with _open(path, gz) as fh:
            while b"\n" not in buf and len(buf) < _HEAD_LIMIT:
                chunk = fh.read(65536)
                if not chunk:
                    return None if not gz or not buf else hashlib.sha256(buf).digest()
                buf += chunk
    except (OSError, EOFError, zlib.error):
        return None
    head = buf.split(b"\n", 1)[0] + b"\n" if b"\n" in buf else buf[:_HEAD_LIMIT]
    return hashlib.sha256(head).digest()


def list_log_files(log_dir: Path) -> tuple[list[LogFile], bool]:
    """The readable log files, oldest first, and whether a roll is mid-flight.

    Raises LogUnavailable("log_missing" | "log_unreadable").
    """
    try:
        names = sorted(os.listdir(log_dir))
    except FileNotFoundError as exc:
        raise LogUnavailable("log_missing") from exc
    except (PermissionError, NotADirectoryError) as exc:
        raise LogUnavailable("log_unreadable") from exc
    except OSError as exc:
        raise LogUnavailable("log_unreadable") from exc
    rolled: list[LogFile] = []
    live: LogFile | None = None
    pending = False
    for name in names:
        is_live = name == LIVE_NAME
        if not is_live and not _ROLLED.match(name):
            pending = pending or bool(_PENDING.match(name))
            continue
        path = log_dir / name
        try:
            st = os.lstat(path)
        except OSError:
            continue
        if not stat.S_ISREG(st.st_mode):  # a symlink or anything else is never followed (O-4)
            continue
        if not os.access(path, os.R_OK):
            raise LogUnavailable("log_unreadable")
        entry = LogFile(
            path=path, inode=st.st_ino, gz=not is_live, head=_head_sha(path, not is_live)
        )
        if is_live:
            live = entry
        else:
            rolled.append(entry)
    files = rolled + ([live] if live is not None else [])
    return files, pending


def find(files: list[LogFile], head: bytes | None) -> int | None:
    if head is None:
        return None
    for i, f in enumerate(files):
        if f.head == head:
            return i
    return None


def _skip(fh: io.BufferedIOBase, offset: int) -> int:
    """Advance a stream by `offset` bytes; returns how many were actually there."""
    if offset <= 0:
        return 0
    try:
        fh.seek(offset)
        return offset
    except (OSError, ValueError):
        pass
    left = offset
    while left > 0:
        chunk = fh.read(min(_CHUNK, left))
        if not chunk:
            break
        left -= len(chunk)
    return offset - left


def iter_lines(files: list[LogFile], start: Position) -> Iterator[RawLine]:
    """Every complete line from `start` to the end of the live file, in order.

    Bytes after the live file's last newline are a line Caddy is still writing: left for the
    next run. A rolled file is final, so its unterminated tail (a truncated write) is yielded and
    will be rejected by the parser, counted, never dropped. A line longer than MAX_LINE_BYTES is
    yielded as `oversize` with no data: it is never held in memory whole.
    """
    for index in range(start.index, len(files)):
        f = files[index]
        offset = start.offset if index == start.index else 0
        try:
            fh = _open(f.path, f.gz)
        except OSError:
            return
        with fh:
            try:
                pos = _skip(fh, offset)
                carry = bytearray()
                line_start = pos
                oversize = False
                while True:
                    chunk = fh.read(_CHUNK)
                    if not chunk:
                        break
                    view = 0
                    while True:
                        nl = chunk.find(b"\n", view)
                        if nl == -1:
                            if not oversize:
                                carry += chunk[view:]
                                if len(carry) > MAX_LINE_BYTES:
                                    oversize, carry = True, bytearray()
                            pos += len(chunk) - view
                            break
                        piece = chunk[view:nl]
                        end = pos + (nl - view) + 1
                        if not oversize:
                            carry += piece
                            oversize = len(carry) > MAX_LINE_BYTES
                        yield RawLine(
                            start=Position(index, line_start),
                            end=Position(index, end),
                            data=b"" if oversize else bytes(carry),
                            oversize=oversize,
                            nbytes=end - line_start,
                        )
                        pos, line_start, view = end, end, nl + 1
                        carry, oversize = bytearray(), False
                if f.gz and pos > line_start:
                    yield RawLine(
                        start=Position(index, line_start),
                        end=Position(index, pos),
                        data=b"" if oversize else bytes(carry),
                        oversize=oversize,
                        nbytes=pos - line_start,
                    )
            except (OSError, EOFError, zlib.error):
                # A truncated or corrupt .gz ends that file's contribution. The next file still
                # reads; the loss shows as fewer lines, and `gzip -t` on the box names the file.
                continue
