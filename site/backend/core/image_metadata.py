"""Strip a stored original's metadata down to an allowlist (BACKLOG-0514; Orly's field list, RTS-6).

Entered only through `core.images.admit_image`, the one door every stored original passes
(upload, the byte restore, the seed). This module is the container mechanics behind it.

SECURITY: what this defends against.
  - Location. A phone photo's EXIF and XMP carry the GPS position where it was taken; for a
    jeweller photographing at home, that is a home address, published by every lightbox that
    links the original.
  - Device linkage. Make, Model, BodySerialNumber, LensSerialNumber and the vendor MakerNote tie
    one photo to every other photo from that camera.
  - Hidden pictures and sound. IFD1, JFIF and Photoshop 0x0409/0x040C thumbnails can hold the
    uncropped original; bytes after the JPEG's EOI hold Android and Pixel motion photos (an MP4,
    audio included); APP2 MPF holds the iPhone gain map and depth image.
  - The next vendor's tag. This is an ALLOWLIST: what is not named below is dropped, including
    blocks no camera writes yet. A denylist misses the tag nobody has seen.
  - Hostile XML. Source XMP is attacker-controlled. It is never filtered and re-emitted: six
    values are read out of it with the standard library's expat, a packet with a DOCTYPE is
    refused (entity expansion, external entities), packets over 64 KiB are not parsed, each
    value is capped, and a URL keeps only https (`core.href.safe_href`). A fresh packet is
    written from what was read.

Two rules govern failure (Orly's condition 5):
  - FAIL CLOSED ON STRUCTURE. A container this cannot walk raises `StripRefused`; the caller
    answers 415, as the sniff does. The input is never stored untouched because the strip failed.
  - OPEN ON METADATA. A metadata block it cannot read is dropped and the image still stores.

LOSSLESS (condition 1). Containers are rewritten; pixel data never is. The JPEG scan, PNG
IDAT, WebP bitstream and GIF image data are copied byte for byte, so the original stays the
client's quality record. Orientation is kept as the EXIF tag, never applied to the pixels;
renditions and the stored size honor it instead (`core.images`).
"""

from __future__ import annotations

import struct
import zlib
from dataclasses import dataclass, field
from typing import Any
from xml.parsers import expat
from xml.sax.saxutils import escape, quoteattr

from core.href import safe_href


class StripRefused(Exception):
    """The container could not be walked; the caller refuses the file (415)."""


#: Orly's caps. 64 KiB is larger than any honest XMP credit packet; 2,048 characters is longer
#: than any credit line or rights URL.
XMP_MAX_BYTES = 64 * 1024
VALUE_MAX = 2048
#: How many By-line / dc:creator entries survive. A credit names people; it is not a list.
MAX_CREATORS = 16

_ORIENTATION, _ARTIST, _COPYRIGHT = 0x0112, 0x013B, 0x8298

_XMP_HEADER = b"http://ns.adobe.com/xap/1.0/\x00"
_PHOTOSHOP_HEADER = b"Photoshop 3.0\x00"
#: IPTC datasets kept: 1:90 CodedCharacterSet, 2:80 By-line, 2:110 Credit, 2:116 CopyrightNotice.
_IPTC_KEEP = {(1, 90), (2, 80), (2, 110), (2, 116)}


@dataclass
class XmpCredit:
    """The six XMP values that survive. Everything else in a packet is never even kept in memory."""

    creators: list[str] = field(default_factory=list)
    rights: str | None = None
    credit: str | None = None
    marked: str | None = None
    web_statement: str | None = None
    work_url: str | None = None

    def empty(self) -> bool:
        return not (
            self.creators
            or self.rights
            or self.credit
            or self.marked
            or self.web_statement
            or self.work_url
        )


# --- EXIF: read IFD0's three allowed tags; write a fresh IFD0 with only them --------------------


def read_ifd0(tiff: bytes) -> dict[int, int | bytes]:
    """Orientation, Artist and Copyright from a TIFF block's IFD0; `{}` if it cannot be read.

    Bounds-checked by hand: the block is attacker-controlled, and an offset that points outside
    it means the block is dropped (open on metadata), never that we read past it."""
    try:
        if tiff[:2] == b"II":
            e = "<"
        elif tiff[:2] == b"MM":
            e = ">"
        else:
            return {}
        if struct.unpack(e + "H", tiff[2:4])[0] != 42:
            return {}
        (ifd,) = struct.unpack(e + "I", tiff[4:8])
        (count,) = struct.unpack(e + "H", tiff[ifd : ifd + 2])
        out: dict[int, int | bytes] = {}
        for n in range(count):
            entry = tiff[ifd + 2 + 12 * n : ifd + 14 + 12 * n]
            if len(entry) < 12:
                return out
            tag, typ, num = struct.unpack(e + "HHI", entry[:8])
            if tag == _ORIENTATION and typ == 3 and num == 1:
                (value,) = struct.unpack(e + "H", entry[8:10])
                if 1 <= value <= 8:
                    out[tag] = value
            elif tag in (_ARTIST, _COPYRIGHT) and typ == 2 and 0 < num:
                if num <= 4:
                    raw = entry[8 : 8 + num]
                else:
                    (at,) = struct.unpack(e + "I", entry[8:12])
                    raw = tiff[at : at + num]
                    if len(raw) < num:
                        continue
                raw = raw.rstrip(b"\x00")[:VALUE_MAX]
                if raw:
                    out[tag] = raw
        return out
    except struct.error:
        return {}


def write_ifd0(fields: dict[int, int | bytes]) -> bytes:
    """A fresh big-endian TIFF block: IFD0 only, no Exif sub-IFD, no GPS IFD, no IFD1."""
    tags = sorted(fields)
    data_at = 8 + 2 + 12 * len(tags) + 4
    entries, data = b"", b""
    for tag in tags:
        value = fields[tag]
        if isinstance(value, int):
            entries += struct.pack(">HHIHH", tag, 3, 1, value, 0)
            continue
        raw = value + b"\x00"
        if len(raw) <= 4:
            entries += struct.pack(">HHI", tag, 2, len(raw)) + raw.ljust(4, b"\x00")
        else:
            entries += struct.pack(">HHII", tag, 2, len(raw), data_at + len(data))
            data += raw + (b"\x00" if len(raw) % 2 else b"")
    return (
        b"MM\x00\x2a"
        + struct.pack(">I", 8)
        + struct.pack(">H", len(tags))
        + entries
        + b"\x00" * 4
        + data
    )


def _exif_labels(tiff: bytes) -> list[str]:
    """What a rebuilt EXIF block left behind, named for the backfill's dry-run report."""
    labels = []
    try:
        e = "<" if tiff[:2] == b"II" else ">"
        (ifd,) = struct.unpack(e + "I", tiff[4:8])
        (count,) = struct.unpack(e + "H", tiff[ifd : ifd + 2])
        tags = [
            struct.unpack(e + "H", tiff[ifd + 2 + 12 * n : ifd + 4 + 12 * n])[0]
            for n in range(count)
        ]
        (next_ifd,) = struct.unpack(e + "I", tiff[ifd + 2 + 12 * count : ifd + 6 + 12 * count])
    except struct.error:
        return ["EXIF (unreadable)"]
    named = {
        0x8769: "Exif sub-IFD (serials, MakerNote, DateTimeOriginal)",
        0x8825: "GPS",
        0xA005: "Interop IFD",
    }
    labels += [named[t] for t in tags if t in named]
    other = [t for t in tags if t not in named and t not in (_ORIENTATION, _ARTIST, _COPYRIGHT)]
    if other:
        labels.append(f"{len(other)} other IFD0 tag(s) (device, dates, software)")
    if next_ifd:
        labels.append("IFD1 (embedded thumbnail)")
    return labels


def _rebuild_exif(tiff: bytes, dropped: list[str]) -> bytes | None:
    fields = read_ifd0(tiff)
    rebuilt = write_ifd0(fields) if fields else None
    if rebuilt != tiff:
        dropped.extend(_exif_labels(tiff))
    return rebuilt


# --- IPTC: one 8BIM 0x0404 holding only the four datasets ---------------------------------------


def _read_photoshop_iptc(payload: bytes) -> bytes | None:
    """The IPTC block (8BIM resource 0x0404) of a Photoshop APP13 payload, or None."""
    p, i = payload[len(_PHOTOSHOP_HEADER) :], 0
    try:
        while i + 12 <= len(p):
            if p[i : i + 4] != b"8BIM":
                return None
            (rid,) = struct.unpack(">H", p[i + 4 : i + 6])
            name = 1 + p[i + 6]
            j = i + 6 + name + (name % 2)
            (size,) = struct.unpack(">I", p[j : j + 4])
            if rid == 0x0404:
                return p[j + 4 : j + 4 + size]
            i = j + 4 + size + (size % 2)
    except (struct.error, IndexError):
        return None
    return None


def _rebuild_iptc(payload: bytes, dropped: list[str]) -> bytes | None:
    """A fresh APP13 payload, or None when nothing on the allowlist was there."""
    iim = _read_photoshop_iptc(payload) or b""
    kept: list[tuple[int, int, bytes]] = []
    i, creators = 0, 0
    while i + 5 <= len(iim) and iim[i] == 0x1C:
        rec, ds = iim[i + 1], iim[i + 2]
        (size,) = struct.unpack(">H", iim[i + 3 : i + 5])
        if size & 0x8000:  # an extended dataset: no credit field is ever that long; stop reading
            break
        value = iim[i + 5 : i + 5 + size]
        if len(value) < size:
            break
        i += 5 + size
        if (rec, ds) in _IPTC_KEEP and value and not (ds == 80 and creators >= MAX_CREATORS):
            creators += ds == 80
            kept.append((rec, ds, value[:VALUE_MAX]))
    if not any(rec == 2 for rec, _, _ in kept):
        dropped.append(
            "Photoshop APP13 (no credit in it: thumbnails 0x0409/0x040C, every resource)"
        )
        return None
    kept.sort(key=lambda d: d[0])  # record 1 before record 2, as IIM requires
    block = b"".join(b"\x1c" + bytes([r, d]) + struct.pack(">H", len(v)) + v for r, d, v in kept)
    pad = b"\x00" if len(block) % 2 else b""
    return _PHOTOSHOP_HEADER + b"8BIM\x04\x04\x00\x00" + struct.pack(">I", len(block)) + block + pad


# --- XMP: read six values with expat; write a fresh packet ---------------------------------------

_RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
_DC = "http://purl.org/dc/elements/1.1/"
_PS = "http://ns.adobe.com/photoshop/1.0/"
_RIGHTS = "http://ns.adobe.com/xap/1.0/rights/"
_IPTC4 = "http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"
_LANG = "http://www.w3.org/XML/1998/namespace lang"
#: The simple properties, by expat's "namespace localname" form, and the field each fills. The
#: work URL lives inside the CreatorContactInfo struct as CiUrlWork (exiftool: CreatorWorkURL).
_SIMPLE = {
    f"{_PS} Credit": "credit",
    f"{_RIGHTS} Marked": "marked",
    f"{_RIGHTS} WebStatement": "web_statement",
    f"{_IPTC4} CiUrlWork": "work_url",
}


class _Refused(Exception):
    pass


def _refuse(*_args: Any) -> None:
    raise _Refused


def _refuse_ref(*_args: Any) -> int:
    raise _Refused


def read_xmp(packet: bytes) -> XmpCredit | None:
    """The six credit values of an XMP packet, or None when the packet is refused or unparsable."""
    if len(packet) > XMP_MAX_BYTES or b"<!doctype" in packet.lower():
        return None
    found = XmpCredit()
    stack: list[str] = []
    text: list[str] = []
    rights: dict[str, str] = {}
    lang: list[str] = []

    def start(name: str, attrs: dict[str, str]) -> None:
        stack.append(name)
        lang.append(attrs.get(_LANG, ""))
        text.clear()
        for attr, value in attrs.items():
            if attr in _SIMPLE:
                setattr(found, _SIMPLE[attr], value)

    def end(name: str) -> None:
        value = "".join(text).strip()
        text.clear()
        parent = stack[-3] if len(stack) >= 3 else ""
        if name == f"{_RDF} li" and parent == f"{_DC} creator" and value:
            found.creators.append(value)
        elif name == f"{_RDF} li" and parent == f"{_DC} rights" and value:
            rights.setdefault(lang[-1] or "x-default", value)
        elif name in _SIMPLE and value:
            setattr(found, _SIMPLE[name], value)
        stack.pop()
        lang.pop()

    parser = expat.ParserCreate(namespace_separator=" ")
    parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
    parser.StartDoctypeDeclHandler = _refuse
    parser.EntityDeclHandler = _refuse
    parser.ExternalEntityRefHandler = _refuse_ref
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = text.append
    try:
        parser.Parse(packet, True)
    except (expat.ExpatError, _Refused, ValueError):
        return None
    found.rights = rights.get("x-default") or next(iter(rights.values()), None)
    return _capped(found)


def _url(value: str | None) -> str | None:
    """https only: a credit URL is rendered by whatever reads the file, so `safe_href`'s rule."""
    if not value or len(value) > VALUE_MAX:
        return None
    try:
        safe = safe_href(value)
    except ValueError:
        return None
    return safe if safe and safe.startswith("https://") else None


def _capped(c: XmpCredit) -> XmpCredit:
    marked = (c.marked or "").strip().lower()
    return XmpCredit(
        creators=[v[:VALUE_MAX] for v in c.creators[:MAX_CREATORS]],
        rights=c.rights[:VALUE_MAX] if c.rights else None,
        credit=c.credit[:VALUE_MAX] if c.credit else None,
        marked={"true": "True", "false": "False"}.get(marked),
        web_statement=_url(c.web_statement),
        work_url=_url(c.work_url),
    )


def write_xmp(c: XmpCredit) -> bytes:
    """A fresh packet holding only the six values, each escaped."""
    body = []
    if c.creators:
        items = "".join(f"<rdf:li>{escape(v)}</rdf:li>" for v in c.creators)
        body.append(f"<dc:creator><rdf:Seq>{items}</rdf:Seq></dc:creator>")
    if c.rights:
        li = f'<rdf:li xml:lang="x-default">{escape(c.rights)}</rdf:li>'
        body.append(f"<dc:rights><rdf:Alt>{li}</rdf:Alt></dc:rights>")
    if c.credit:
        body.append(f"<photoshop:Credit>{escape(c.credit)}</photoshop:Credit>")
    if c.marked:
        body.append(f"<xmpRights:Marked>{c.marked}</xmpRights:Marked>")
    if c.web_statement:
        body.append(f"<xmpRights:WebStatement>{escape(c.web_statement)}</xmpRights:WebStatement>")
    if c.work_url:
        body.append(
            '<Iptc4xmpCore:CreatorContactInfo rdf:parseType="Resource">'
            f"<Iptc4xmpCore:CiUrlWork>{escape(c.work_url)}</Iptc4xmpCore:CiUrlWork>"
            "</Iptc4xmpCore:CreatorContactInfo>"
        )
    ns = " ".join(
        f"xmlns:{p}={quoteattr(u)}"
        for p, u in (
            ("dc", _DC),
            ("photoshop", _PS),
            ("xmpRights", _RIGHTS),
            ("Iptc4xmpCore", _IPTC4),
        )
    )
    return (
        '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>'
        f'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="{_RDF}">'
        f'<rdf:Description rdf:about="" {ns}>{"".join(body)}</rdf:Description>'
        '</rdf:RDF></x:xmpmeta><?xpacket end="r"?>'
    ).encode()


def _rebuild_xmp(packet: bytes, dropped: list[str]) -> bytes | None:
    credit = read_xmp(packet)
    if credit is None:
        dropped.append("XMP (refused: DOCTYPE, over 64 KiB, or unparsable)")
        return None
    rebuilt = None if credit.empty() else write_xmp(credit)
    if rebuilt != packet:
        dropped.append("XMP (rebuilt from the six credit values)")
    return rebuilt


# --- JPEG ----------------------------------------------------------------------------------------

#: Segments that ARE the image: SOF0-15, DHT, DAC (0xC0-0xCF), DQT, DNL, DRI, DHP, EXP.
_JPEG_IMAGE = set(range(0xC0, 0xD0)) | {0xDB, 0xDC, 0xDD, 0xDE, 0xDF}
_JPEG_SOF = _JPEG_IMAGE - {0xC4, 0xC8, 0xCC, 0xDB, 0xDC, 0xDD, 0xDE, 0xDF}


def _segment(marker: int, payload: bytes) -> bytes:
    if len(payload) > 0xFFFD:
        raise StripRefused("a rebuilt segment would not fit")
    return bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload


def _scan_end(data: bytes, i: int) -> int:
    """Where entropy-coded data starting at `i` ends: the next marker that is not a stuffed 0x00,
    an RSTn or a fill byte."""
    while True:
        k = data.find(b"\xff", i)
        if k < 0 or k + 1 >= len(data):
            raise StripRefused("the scan runs off the end of the file")
        b = data[k + 1]
        if b == 0x00 or 0xD0 <= b <= 0xD7 or b == 0xFF:
            i = k + 1 if b == 0xFF else k + 2
            continue
        return k


def strip_jpeg(data: bytes, dropped: list[str]) -> bytes:
    if data[:2] != b"\xff\xd8":
        raise StripRefused("no SOI")
    out, i, n = [b"\xff\xd8"], 2, len(data)
    seen: set[str] = set()
    sof = sos = False
    while True:
        if i >= n or data[i] != 0xFF:
            raise StripRefused("a segment does not start with a marker")
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            raise StripRefused("no EOI")
        marker = data[i]
        i += 1
        if marker == 0xD9:
            out.append(b"\xff\xd9")
            if i < n:
                dropped.append(f"{n - i} bytes after the image end (motion photo, MPF images)")
            break
        if marker in (0x00, 0x01, 0xD8) or 0xD0 <= marker <= 0xD7:
            raise StripRefused("a stray marker outside a scan")
        if i + 2 > n:
            raise StripRefused("a segment length runs off the end")
        (length,) = struct.unpack(">H", data[i : i + 2])
        if length < 2 or i + length > n:
            raise StripRefused("a segment length runs off the end")
        payload = data[i + 2 : i + length]
        i += length
        if marker == 0xDA:
            if not sof:
                raise StripRefused("a scan before any frame header")
            end = _scan_end(data, i)
            out.append(_segment(marker, payload) + data[i:end])
            i, sos = end, True
        elif marker in _JPEG_IMAGE:
            sof = sof or marker in _JPEG_SOF
            out.append(_segment(marker, payload))
        elif marker == 0xE0 and payload.startswith(b"JFIF\x00") and len(payload) >= 14:
            # Keep the density; zero the thumbnail size and drop its pixels.
            if len(payload) > 14 or payload[12:14] != b"\x00\x00":
                dropped.append("JFIF thumbnail")
            out.append(_segment(marker, payload[:12] + b"\x00\x00"))
        elif marker == 0xE2 and payload.startswith(b"ICC_PROFILE\x00"):
            out.append(_segment(marker, payload))
        elif marker == 0xEE and payload.startswith(b"Adobe"):
            out.append(_segment(marker, payload))
        elif marker == 0xE1 and payload.startswith(b"Exif\x00\x00") and "exif" not in seen:
            seen.add("exif")
            tiff = _rebuild_exif(payload[6:], dropped)
            if tiff is not None:
                out.append(_segment(marker, b"Exif\x00\x00" + tiff))
        elif marker == 0xE1 and payload.startswith(_XMP_HEADER) and "xmp" not in seen:
            seen.add("xmp")
            packet = _rebuild_xmp(payload[len(_XMP_HEADER) :], dropped)
            if packet is not None:
                out.append(_segment(marker, _XMP_HEADER + packet))
        elif marker == 0xED and payload.startswith(_PHOTOSHOP_HEADER) and "iptc" not in seen:
            seen.add("iptc")
            rebuilt = _rebuild_iptc(payload, dropped)
            if rebuilt is not None and rebuilt != payload:
                dropped.append(
                    "Photoshop APP13 (rebuilt: IPTC credit kept; thumbnails and the rest dropped)"
                )
            if rebuilt is not None:
                out.append(_segment(marker, rebuilt))
        else:
            dropped.append(_jpeg_label(marker, payload))
    if not sos:
        raise StripRefused("no scan")
    return b"".join(out)


def _jpeg_label(marker: int, payload: bytes) -> str:
    if marker == 0xFE:
        return "COM (comment)"
    if marker == 0xE2 and payload.startswith(b"MPF\x00"):
        return "APP2 MPF (gain map, depth image)"
    if marker == 0xE1:
        return "APP1 (a second EXIF/XMP, or extended XMP)"
    return f"APP{marker - 0xE0}" if 0xE0 <= marker <= 0xEF else f"marker 0x{marker:02X}"


# --- PNG -----------------------------------------------------------------------------------------

_PNG_SIG = b"\x89PNG\r\n\x1a\n"
_PNG_KEEP = {
    b"IHDR", b"PLTE", b"IDAT", b"IEND", b"tRNS", b"cHRM", b"gAMA", b"iCCP", b"sBIT", b"sRGB",
    b"pHYs", b"acTL", b"fcTL", b"fdAT",
}  # fmt: skip
_XMP_KEYWORD = b"XML:com.adobe.xmp\x00"


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload))
    )


def _png_xmp(payload: bytes) -> bytes | None:
    """The packet inside an XMP iTXt chunk, inflated under the 64 KiB cap; None if unreadable."""
    rest = payload[len(_XMP_KEYWORD) :]
    if len(rest) < 2:
        return None
    compressed, after = rest[0], rest[2:]
    parts = after.split(b"\x00", 2)  # language tag, translated keyword, text
    if len(parts) != 3:
        return None
    text = parts[2]
    if compressed:
        inflate = zlib.decompressobj()
        try:
            text = inflate.decompress(text, XMP_MAX_BYTES + 1)
        except zlib.error:
            return None
    return text


def strip_png(data: bytes, dropped: list[str]) -> bytes:
    if data[:8] != _PNG_SIG:
        raise StripRefused("no PNG signature")
    out, i, n = [_PNG_SIG], 8, len(data)
    first, idat, xmp_seen = True, False, False
    while True:
        if i + 12 > n:
            raise StripRefused("no IEND")
        (length,) = struct.unpack(">I", data[i : i + 4])
        kind = data[i + 4 : i + 8]
        end = i + 12 + length
        if length > 0x7FFFFFFF or end > n or not kind.isalpha():
            raise StripRefused("a chunk runs off the end of the file")
        if first and kind != b"IHDR":
            raise StripRefused("the first chunk is not IHDR")
        first = False
        chunk, payload = data[i:end], data[i + 8 : i + 8 + length]
        i = end
        if kind in _PNG_KEEP:
            idat = idat or kind == b"IDAT"
            out.append(chunk)
            if kind == b"IEND":
                if i < n:
                    dropped.append(f"{n - i} bytes after IEND")
                break
        elif kind == b"iTXt" and payload.startswith(_XMP_KEYWORD) and not xmp_seen:
            xmp_seen = True
            packet = _png_xmp(payload)
            rebuilt = _rebuild_xmp(packet, dropped) if packet is not None else None
            if packet is None:
                dropped.append("XMP (unreadable)")
            if rebuilt is not None:
                out.append(_png_chunk(b"iTXt", _XMP_KEYWORD + b"\x00\x00\x00\x00" + rebuilt))
        elif kind[0:1].isupper():
            # A critical chunk we do not know: the image may not decode without it, so we cannot
            # drop it, and we will not keep what we cannot name.
            raise StripRefused(f"an unknown critical chunk {kind!r}")
        else:
            dropped.append(f"PNG {kind.decode('ascii')}")
    if not idat:
        raise StripRefused("no IDAT")
    return b"".join(out)


# --- WebP ----------------------------------------------------------------------------------------

_WEBP_KEEP = {b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP"}
_VP8X_ICC, _VP8X_EXIF, _VP8X_XMP = 0x20, 0x08, 0x04


def _riff_chunk(kind: bytes, payload: bytes) -> bytes:
    return kind + struct.pack("<I", len(payload)) + payload + (b"\x00" if len(payload) % 2 else b"")


def strip_webp(data: bytes, dropped: list[str]) -> bytes:
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise StripRefused("no RIFF WEBP header")
    (riff,) = struct.unpack("<I", data[4:8])
    end = 8 + riff
    if riff < 4 or end > len(data):
        raise StripRefused("the RIFF size runs off the end of the file")
    if end < len(data):
        dropped.append(f"{len(data) - end} bytes after the RIFF container")
    chunks: list[tuple[bytes, bytes]] = []
    i = 12
    while i < end:
        if i + 8 > end:
            raise StripRefused("a chunk header runs off the end")
        kind = data[i : i + 4]
        (size,) = struct.unpack("<I", data[i + 4 : i + 8])
        if i + 8 + size > end:
            raise StripRefused("a chunk runs off the end")
        chunks.append((kind, data[i + 8 : i + 8 + size]))
        i += 8 + size + (size & 1)
    if not chunks or chunks[0][0] not in (b"VP8 ", b"VP8L", b"VP8X"):
        raise StripRefused("the first chunk is not an image chunk")
    if not any(k in (b"VP8 ", b"VP8L", b"ANMF") for k, _ in chunks):
        raise StripRefused("no image data")

    kept: list[tuple[bytes, bytes]] = []
    seen: set[bytes] = set()
    for kind, payload in chunks:
        if kind in _WEBP_KEEP:
            kept.append((kind, payload))
        elif kind == b"EXIF" and kind not in seen:
            seen.add(kind)
            tiff = payload[6:] if payload.startswith(b"Exif\x00\x00") else payload
            rebuilt = _rebuild_exif(tiff, dropped)
            if rebuilt is not None:
                kept.append((kind, rebuilt))
        elif kind == b"XMP " and kind not in seen:
            seen.add(kind)
            packet = _rebuild_xmp(payload, dropped)
            if packet is not None:
                kept.append((kind, packet))
        else:
            dropped.append(f"WebP {kind.decode('latin-1').strip()}")
    present = {k for k, _ in kept}
    out = []
    for kind, payload in kept:
        if kind == b"VP8X" and payload:
            # The flags must say what is there now, or a reader looks for a chunk that is gone.
            flags = payload[0] & ~(_VP8X_ICC | _VP8X_EXIF | _VP8X_XMP)
            flags |= _VP8X_ICC if b"ICCP" in present else 0
            flags |= _VP8X_EXIF if b"EXIF" in present else 0
            flags |= _VP8X_XMP if b"XMP " in present else 0
            payload = bytes([flags]) + payload[1:]
        out.append(_riff_chunk(kind, payload))
    body = b"WEBP" + b"".join(out)
    return b"RIFF" + struct.pack("<I", len(body)) + body


# --- GIF -----------------------------------------------------------------------------------------


def _sub_blocks(data: bytes, i: int) -> int:
    """The index just past a run of GIF data sub-blocks starting at `i`."""
    while True:
        if i >= len(data):
            raise StripRefused("sub-blocks run off the end")
        size = data[i]
        i += 1 + size
        if size == 0:
            return i


def strip_gif(data: bytes, dropped: list[str]) -> bytes:
    if data[:6] not in (b"GIF87a", b"GIF89a") or len(data) < 13:
        raise StripRefused("no GIF header")
    flags = data[10]
    i = 13 + (3 * 2 ** ((flags & 7) + 1) if flags & 0x80 else 0)
    out, images = [data[:i]], 0
    while True:
        if i >= len(data):
            raise StripRefused("no trailer")
        block = data[i]
        if block == 0x3B:
            out.append(b"\x3b")
            if i + 1 < len(data):
                dropped.append(f"{len(data) - i - 1} bytes after the trailer")
            break
        if block == 0x2C:
            if i + 10 > len(data):
                raise StripRefused("an image descriptor runs off the end")
            local = data[i + 9]
            start, j = i, i + 10 + (3 * 2 ** ((local & 7) + 1) if local & 0x80 else 0)
            i = _sub_blocks(data, j + 1)  # +1: the LZW minimum code size
            out.append(data[start:i])
            images += 1
        elif block == 0x21:
            if i + 2 > len(data):
                raise StripRefused("an extension runs off the end")
            label, start = data[i + 1], i
            i = _sub_blocks(data, i + 2)
            if label == 0xF9:  # graphic control: delay and transparency, part of the image
                out.append(data[start:i])
            elif label == 0xFF and data[start + 2 : start + 14] == b"\x0bNETSCAPE2.0":
                out.append(data[start:i])
            elif label == 0xFE:
                dropped.append("GIF comment")
            elif label == 0xFF:
                ident = data[start + 3 : start + 14].decode("latin-1")
                dropped.append(f"GIF application extension {ident!r}")
            else:
                dropped.append(f"GIF extension 0x{label:02X}")
        else:
            raise StripRefused(f"an unknown GIF block 0x{block:02X}")
    if not images:
        raise StripRefused("no image")
    return b"".join(out)


STRIPPERS = {"jpg": strip_jpeg, "png": strip_png, "webp": strip_webp, "gif": strip_gif}
