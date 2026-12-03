"""WCAG 2.1 relative-luminance + contrast-ratio — the canonical edge contrast util.

This is the server home of ONE algorithm with two homes: it MUST stay byte-for-byte
equivalent in behaviour to `app/lib/contrast.ts` (the client mirror that drives the
`root.tsx` adaptive token fallback + the Site-tab live validation). Same Rule-of-Three
discipline as `core/href.py` ↔ `href-client.ts` (HERO-01 technical notes): one rule,
two homes, a shared fixture of known pairs (the AC-9 numbers) guarding both. If you
change the math here, change it there in the same commit — a drift silently lets a
pair pass one gate and fail the other.

ACCESSIBILITY INVARIANT — what this defends and why each branch exists:

  The `text` × `background` brand pair is the governing readability pair for the whole
  site (body copy). A pair below AA 4.5:1 makes running text hard to read for low-vision
  users, so the edge REJECTS it (AC-2). This module is the single source of that number;
  the formula is WCAG 2.1's exactly — sRGB-linearised relative luminance, then the
  `(lighter + 0.05) / (darker + 0.05)` ratio — so "passes here" means "passes WCAG".
"""

from __future__ import annotations

# AA floor for normal-size text. Body copy on the page ground must clear this.
AA_NORMAL_TEXT = 4.5


def _channel(c: int) -> float:
    """One sRGB 0–255 channel → its linearised value, per WCAG 2.1.

    Below the 0.03928 sRGB knee the transfer is linear (÷12.92); above it the
    standard gamma curve applies. Mirrors `channel()` in contrast.ts exactly.
    """
    s = c / 255
    return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4


def _luminance(hex_color: str) -> float:
    """Relative luminance of a #RGB or #RRGGBB colour (WCAG 2.1).

    Accepts the 3-hex shorthand (each nibble doubled, like CSS) and the full
    6-hex form. The 0.2126/0.7152/0.0722 weights are WCAG's sRGB coefficients —
    green dominates because the eye is most sensitive to it. Mirrors `luminance()`
    in contrast.ts.
    """
    h = hex_color.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    r = int(h[0:2], 16)
    g = int(h[2:4], 16)
    b = int(h[4:6], 16)
    return 0.2126 * _channel(r) + 0.7152 * _channel(g) + 0.0722 * _channel(b)


def contrast_ratio(a: str, b: str) -> float:
    """WCAG contrast ratio between two colours — symmetric, in [1, 21].

    `(lighter + 0.05) / (darker + 0.05)`; order-independent (we sort the two
    luminances), so the caller need not know which is text vs background. Mirrors
    `contrastRatio()` in contrast.ts.
    """
    la = _luminance(a)
    lb = _luminance(b)
    hi, lo = (la, lb) if la >= lb else (lb, la)
    return (hi + 0.05) / (lo + 0.05)
