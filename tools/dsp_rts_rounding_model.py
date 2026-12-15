"""DSP 02-05: finite binary32 rounding shared by the linked RTS checks."""

from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits

MODFF, TRUNCF = 0x11816F80, 0x118173C0
RETURN, TRUNC_LINK = 0x11800000, 0x118173CC


def rounding_words(word):
    """Return fraction, integral part and nearest integer as binary32 words."""
    if word & 0x7F800000 == 0x7F800000:
        raise ValueError("nonfinite input outside RTS rounding trials")
    # Divide exact integers. In particular, don't round x + 0.5 to binary32
    # before truncating, or take the host library's signs for zero results.
    n, d = value(word).as_integer_ratio()
    sign = -1 if n < 0 else 1
    whole = sign * (abs(n) // d)
    nearest = sign * ((2 * abs(n) + d) // (2 * d))
    fraction = word if not whole else bits((n - whole * d) / d)
    return fraction, bits(whole), bits(nearest)
