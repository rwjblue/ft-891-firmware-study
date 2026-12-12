"""Compare independent numerical predictions with private DSP 02-05 startup data.

These relationships describe tables, not the transfer functions of live filters.
"""

import math
import struct

from . import cw, cw_envelope
from .dsp_cinit import DspRuntime

SSB_WORDS = 0x1F52E  # MAIN 01-10, between the USB and CW selectors


def eq_gains() -> tuple[float, ...]:
    """Linear amplitude gain for each integer dB from -40 through +40."""
    return tuple(10 ** (db / 20) for db in range(-40, 41))


def _floats(runtime: DspRuntime, name: str, count: int) -> tuple[float, ...]:
    try:
        data = runtime.table(name)
    except KeyError as exc:
        raise ValueError(f"missing initialized DSP table {name}") from exc
    if len(data) != 4 * count:
        raise ValueError(f"expected {count} binary32 entries in {name}")
    values = struct.unpack(f"<{count}f", data)
    if not all(map(math.isfinite, values)):
        raise ValueError(f"non-finite value in {name}")
    return values


def _compare(runtime, name, prediction, *, absolute=0.0, relative=0.0):
    count = len(prediction)
    actual = _floats(runtime, name, count)
    # Round analytical results once before counting exact binary32 agreements.
    fmt = f"<{count}f"
    expected = struct.unpack(fmt, struct.pack(fmt, *prediction))
    exact = 0
    for i, (a, b) in enumerate(zip(actual, expected, strict=True)):
        if not math.isclose(a, b, abs_tol=absolute, rel_tol=relative):
            raise ValueError(f"{name} differs from model at index {i}")
        exact += a == b
    return f"{name}: {exact}/{count} exact, all within tolerance"


def _check_widths(runtime, main):
    _, nominal, _, _ = cw.width_readings(main)
    # Test the numeric relationships. Neither 32000 nor a symbol called
    # 'edge' establishes a hardware sample rate or a physical passband.
    for suffix, multiple in (("center", 1), ("lo_edge", 1), ("hi_edge", 2)):
        name = f"dsp_rx_if_cw_{suffix}_hz_table"
        values = _floats(runtime, name, cw.WIDTHS)
        for i, (value, width) in enumerate(zip(values, nominal, strict=True)):
            if 2 * value != multiple * (32000 + width):
                raise ValueError(f"{name} disagrees with MAIN CW code {i}")

    high = _floats(runtime, "dsp_rx_if_ssb_hi_edge_hz_table", 21)
    low = _floats(runtime, "dsp_rx_if_ssb_lo_edge_hz_table", 21)
    left = _floats(runtime, "dsp_rx_if_lsb_center_offset_table", 21)
    right = _floats(runtime, "dsp_rx_if_usb_center_offset_table", 21)
    lsb = _floats(runtime, "dsp_rx_if_lsb_center_hz_table", 21)
    usb = _floats(runtime, "dsp_rx_if_usb_center_hz_table", 21)
    for i in range(21):
        if not (
            high[i] == 2 * low[i]
            and left[i] == -right[i]
            and lsb[i] == low[i] + left[i]
            and usb[i] == low[i] + right[i]
        ):
            raise ValueError(f"inconsistent DSP SSB tables at index {i}")

    # A counterexample to applying the CW rule indiscriminately. Report
    # discrepancies; don't adjust the prediction to make these entries pass.
    display = struct.unpack_from(">21H", main, cw.DISPLAY_WORDS)
    if display != struct.unpack_from(">21H", main, SSB_WORDS):
        raise ValueError("standalone SSB widths disagree with the display lookup")
    different = [i for i, width in enumerate(display) if high[i] != 32000 + width]
    return (
        f"CW: {len(nominal)} MAIN widths agree with three initialized DSP tables",
        "SSB: 21 matching MAIN widths, 21 mirrored DSP offsets; CW rule: "
        f"{len(different)} mismatches at indices {different}",
    )


def check_models(runtime: DspRuntime, main: bytes) -> str:
    """Check known relationships and report aggregate results only."""
    return "\n".join(
        (
            *_check_widths(runtime, main),
            _compare(
                runtime,
                "dsp_cw_tx_env_raised_cosine_table",
                cw_envelope.raised_cosine_table(),
                absolute=1e-8,
            ),
            _compare(
                runtime,
                "dsp_cw_tx_env_linear_table",
                cw_envelope.linear_table(),
                absolute=1e-8,
            ),
            _compare(runtime, "dsp_eq_contour_db_table", eq_gains(), relative=1.2e-7),
        )
    )
