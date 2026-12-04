"""The metadata strip for an operator's uploaded `.ico` (BACKLOG-0525, Orly's ruling R2).

SECURITY: what this defends against. Every browser fetches the favicon, and `favicon_mode=upload`
stored the operator's `.ico` verbatim. An ICO frame may be a whole PNG, and a PNG carries eXIf,
tEXt and XMP like any other: a phone's GPS or an editor's file path, published on every page.

The file is REBUILT from its directory, never filtered: each PNG frame goes through 0514's PNG
stripper (`core.image_metadata`, the one allowlist), a BMP frame is a bare DIB with no metadata
container and is kept byte for byte, and bytes no entry names are dropped. Lossless: no frame is
re-encoded, because an operator ships a hand-tuned `.ico` for its small sizes.

Fail closed on structure: a directory that does not walk, or a frame that is neither a PNG nor a
DIB (Orly L1), raises `StripRefused`, and the caller refuses the upload. Never the input untouched.
"""

from __future__ import annotations

import struct

from core.image_metadata import StripRefused, strip_png

_PNG = b"\x89PNG\r\n\x1a\n"
_DIB = b"\x28\x00\x00\x00"  # a BMP frame opens with its BITMAPINFOHEADER's size, 40
_DIR = struct.Struct("<HHH")  # reserved (0), type (1 = icon), count
_ENTRY = struct.Struct("<BBBBHHII")  # w, h, colours, reserved, planes, bpp, size, offset


def looks_ico(data: bytes) -> bool:
    """ICO magic: reserved 0, type 1 (icon), little-endian."""
    return data[:4] == b"\x00\x00\x01\x00"


def strip_ico(data: bytes, dropped: list[str]) -> bytes:
    """The `.ico` rebuilt from its directory, every PNG frame stripped. Raises `StripRefused`."""
    if len(data) < _DIR.size or not looks_ico(data):
        raise StripRefused("not an icon directory")
    count = _DIR.unpack_from(data)[2]
    table_end = _DIR.size + _ENTRY.size * count
    if count == 0 or table_end > len(data):
        raise StripRefused("an icon directory with no frames, or a truncated one")
    entries: list[tuple[int, ...]] = []
    frames: list[bytes] = []
    named = table_end
    for i in range(count):
        entry = _ENTRY.unpack_from(data, _DIR.size + _ENTRY.size * i)
        size, offset = entry[6], entry[7]
        if size == 0 or offset < table_end or offset + size > len(data):
            raise StripRefused(f"frame {i} lies outside the file")
        frame = data[offset : offset + size]
        if frame.startswith(_PNG):
            frame = strip_png(frame, dropped)
        elif frame[:4] != _DIB:  # Orly L1 (v1.1.11): a JPEG's EXIF, or any bytes, is no BMP frame
            raise StripRefused(f"frame {i} is neither a PNG nor a DIB")
        frames.append(frame)
        entries.append(entry)
        named += size
    if named < len(data):
        dropped.append("bytes no icon frame names")

    out = bytearray(_DIR.pack(0, 1, count))
    offset = table_end
    for entry, frame in zip(entries, frames, strict=True):
        out += _ENTRY.pack(*entry[:6], len(frame), offset)
        offset += len(frame)
    for frame in frames:
        out += frame
    return bytes(out)
