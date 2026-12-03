"""Unit tests for `core/contrast.py` — the WCAG relative-luminance/ratio util.

This is the shared fixture of known pairs that guards the contrast algorithm
(HERO-01 technical notes). The same numbers MUST hold in `app/lib/contrast.ts`
(the client mirror) — if a change here moves a number, the mirror moves with it.
AC-9: the seeded Tailor defaults all clear AA.
"""

from __future__ import annotations

import pytest

from core.contrast import AA_NORMAL_TEXT, contrast_ratio

# Known WCAG ratios (sRGB relative-luminance), from ADR-0025 / AC-9.
_KNOWN_PAIRS = [
    ("#585C64", "#F7F4ED", 6.11),  # body slate on cream
    ("#1E2A38", "#F7F4ED", 13.24),  # navy heading on cream
    ("#333333", "#F7F4ED", 11.50),  # neutral heading fallback on cream
    ("#0066cc", "#F7F4ED", 5.07),  # link-blue on cream
    ("#FFFFFF", "#1E2A38", 14.55),  # white label on navy fill
    ("#FFFFFF", "#B06B3C", 4.19),  # white label on cognac fill (a fail)
]


@pytest.mark.parametrize(("a", "b", "expected"), _KNOWN_PAIRS)
def test_known_ratios(a: str, b: str, expected: float) -> None:
    assert contrast_ratio(a, b) == pytest.approx(expected, abs=0.05)


def test_ratio_is_symmetric() -> None:
    assert contrast_ratio("#585C64", "#F7F4ED") == contrast_ratio("#F7F4ED", "#585C64")


def test_identical_colours_ratio_is_one() -> None:
    assert contrast_ratio("#1E2A38", "#1E2A38") == pytest.approx(1.0, abs=1e-9)


def test_three_hex_shorthand_matches_six_hex() -> None:
    # #fff == #ffffff, #000 == #000000 (CSS nibble-doubling).
    assert contrast_ratio("#fff", "#000") == pytest.approx(contrast_ratio("#ffffff", "#000000"))


def test_seeded_defaults_pass_aa() -> None:
    """AC-9 — every governing pair from the seeded defaults clears AA 4.5:1."""
    assert contrast_ratio("#585C64", "#F7F4ED") >= AA_NORMAL_TEXT  # body ≈ 6.11
    assert contrast_ratio("#1E2A38", "#F7F4ED") >= AA_NORMAL_TEXT  # navy heading ≈ 13.24
    assert contrast_ratio("#0066cc", "#F7F4ED") >= AA_NORMAL_TEXT  # link-blue ≈ 5.07
