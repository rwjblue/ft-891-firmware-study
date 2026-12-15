"""DSP 02-05 finite divf helpers shared by APF and soft-division trials."""

from tools.dsp_audio_model import f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits


def divide(numerator, divisor):
    """Bounded normal trials, not a general IEEE division implementation."""
    numerator, divisor = f32(numerator), f32(divisor)
    if not (0.1 <= abs(numerator) <= 7 and 0.125 <= abs(divisor) <= 7):
        raise ValueError("outside TX division trials")
    return refined_division(numerator, divisor)


def refined_division(numerator, divisor):
    """0x11816fe0 on the finite binary32 pairs reached by TX and APF."""
    # Keep eight fraction bits in the initial reciprocal. Each refinement
    # rounds both products and the subtraction independently.
    reciprocal = value(bits(1 / divisor) & ~0x7FFF)
    for _ in range(2):
        reciprocal = f32(reciprocal * f32(2 - f32(divisor * reciprocal)))
    return f32(numerator * reciprocal)
