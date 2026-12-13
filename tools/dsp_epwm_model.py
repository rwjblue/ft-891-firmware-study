"""DSP 02-05 ePWM1 compare calls with plain halfwords in place of hardware."""

import struct

from tools.dsp_audio_model import STACK, STORE, access

EPWM = 0x01F02000
CONTROL, CMPA, CMPB = EPWM + 14, EPWM + 18, EPWM + 20
RETURN = 0x11800000
AGC = 0x11832FA8


def compare(events, image, channel, value, mode, load, force):
    """Return the helper status and model both control read/modify/write pairs."""
    full, mode_bit, shift, index = {
        CMPA: (0x100, 4, 0, 3),
        CMPB: (0x200, 6, 2, 4),
    }[channel]
    control = image[1]
    if not force:
        access(events, CONTROL, control, 2)
        if control & full:
            return 0
    for field, mask, pos in ((mode, 1, mode_bit), (load, 3, shift)):
        access(events, CONTROL, control, 2)
        control = (control & ~(mask << pos)) | ((field & mask) << pos)
        access(events, CONTROL | STORE, control, 2)
    image[1] = control
    image[index] = value & 0xFFFF
    access(events, channel | STORE, value, 2)
    return 1


def initial(control):
    # +0x0c through +0x16, including the untouched neighbors and gap.
    return [0xA500, control, 0xA502, 0xA503, 0xA504, 0xA505]


def helper(control, channel, mode, load, force):
    events, image = bytearray(), initial(control)
    status = compare(events, image, channel, 0x67899ABC, mode, load, force)
    return events + struct.pack("<I6H", status, *image)


def startup(control):
    events, image = bytearray(), initial(control)
    # Helper entry: base, compare value, mode, load, force and return link.
    events.extend(struct.pack("<6I", EPWM, 0, 1, 3, 1, 0x11814F4E))
    compare(events, image, CMPA, 0, 1, 3, 1)
    events.extend(struct.pack("<6I", EPWM, 200, 1, 12, 1, 0x11814F68))
    status = compare(events, image, CMPB, 200, 1, 12, 1)
    return events + struct.pack("<I6H", status, *image)


def duty(control, value, *, agc=False):
    events, image = bytearray(), initial(control)
    stack, link = STACK, RETURN
    if agc:
        # The supplied conversion result is a 32-bit register image.
        limited = min(value, 0xFFFF)
        upper, middle = limited >> 8, (limited >> 6) & 0xFF
        access(events, 0x11835D90 | STORE, upper, 2)
        access(events, 0x11835D8E | STORE, middle, 2)
        access(events, (AGC + 0x2C) | STORE, middle, 2)
        access(events, (AGC + 0x30) | STORE, upper, 2)
        value = upper
        events.extend(struct.pack("<I", value))  # Wrapper entry A4
        stack, link = STACK - 8, 0x1180787A
    access(events, stack | STORE, link)
    if not agc:  # The standalone schedule also records the helper entry.
        events.extend(struct.pack("<6I", EPWM, value, 1, 12, 1, 0x11814E7A))
    status = compare(events, image, CMPB, value, 1, 12, 1)
    access(events, stack, link)
    if agc:
        access(events, STACK, RETURN)
    return events + struct.pack("<I6H", status, *image)


def epwm_trials():
    for _ in range(2):  # Scratch register seeds must not affect the result.
        for control in (0, 0xA1AF, 0x5A55, 0xFFFF):
            for channel in (CMPA, CMPB):
                for force in (0, 1, 2, 0x10000):
                    for mode in range(4):
                        for load in (0, 1, 2, 3, 12, 0xFFFE):
                            yield helper(control, channel, mode, load, force)
            yield startup(control)
            for value in (0, 1, 255, 0x8000, 0xFFFF, 0x10000, 0xFFFFFFFF):
                yield duty(control, value)
            for value in (
                0,
                1,
                63,
                64,
                255,
                256,
                0x3FFF,
                0x4000,
                0x9ABC,
                0xFFFE,
                0xFFFF,
                0x10000,
                0x10001,
                0x7FFFFFFF,
                0x80000000,
                0xFFFFFFFF,
            ):
                yield duty(control, value, agc=True)


def check_epwm(actual):
    pos = 0
    for i, record in enumerate(epwm_trials()):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected ePWM1 compare record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra ePWM1 compare records")
