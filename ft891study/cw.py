"""Compare MAIN's two CW width lookups without running or modifying the image."""

import struct

WIDTHS = 17
CW_WORDS = 0x1F59E
DISPLAY_WORDS = 0x1F6F2
# Immediate operands in the CW branch and the WDH-off selector, MAIN 01-10.
DISPLAY_BIAS = 0x1F6CF
NORMAL_DEFAULT = 0x1F58F
NARROW_DEFAULT = 0x1F59B
# Stop before the first data word and after the index helper's return.
CODE_RANGES = ((0x1F560, 0x1F59E), (0x1F6CA, 0x1F6D2))


def width_readings(image):
    bias, normal, narrow = (
        image[i] for i in (DISPLAY_BIAS, NORMAL_DEFAULT, NARROW_DEFAULT)
    )
    words = f">{WIDTHS}H"
    cw = struct.unpack_from(words, image, CW_WORDS)
    display = struct.unpack_from(words, image, DISPLAY_WORDS + 2 * bias)
    if cw != display:
        raise ValueError("standalone CW widths disagree with the display lookup")
    if not (0 <= normal < WIDTHS and 0 <= narrow < WIDTHS and normal != narrow):
        raise ValueError("invalid WDH-off width codes")
    return bias, cw, normal, narrow
