"""DSP 02-05 ePWM1 time-base, compare and output calls with plain halfwords in place of hardware."""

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


AQ_A, DEADBAND, CHOPPER = 0x118138F0, 0x118138CC, 0x11813950
TRIP, DB_NOOP = 0x11813774, 0x118138C8
AQCTLA, AQSFRC, DBCTL, TZSEL, PCCTL = 0x16, 0x1A, 0x1E, 0x24, 0x3C
OUTPUT_CALLS = (
    (AQ_A, 0x11814F90, (0, 0, 2, 0, 1, 0, 0)),
    (DEADBAND, 0x11814FA0, (0,)),
    (CHOPPER, 0x11814FAC, ()),
    (TRIP, 0x11814FBC, (0,)),
    (TRIP, 0x11814FCC, (1,)),
    (DB_NOOP, 0x11814FD8, ()),
)


def output_record(control, helper=None, *args):
    """Model one isolated helper or the whole post-compare caller window."""
    events = bytearray()
    image = {off: 0xA500 + off for off in range(0x14, 0x40, 2)}
    for off in (AQCTLA, AQSFRC, DBCTL, TZSEL, PCCTL):
        image[off] = control

    def update(off, mask, value=0):
        access(events, EPWM + off, image[off], 2)
        image[off] = (image[off] & ~mask) | (value & mask)
        access(events, (EPWM + off) | STORE, image[off], 2)

    calls = OUTPUT_CALLS if helper is None else ((helper, None, args),)
    for target, link, fields in calls:
        if link is not None:
            events.extend(
                struct.pack(f"<{3 + len(fields)}I", target, link, EPWM, *fields)
            )
        if target == AQ_A:
            # ZRO, PRD, CAU, CAD, CBU, CBD replace the entire halfword.
            image[AQCTLA] = sum((v & 3) << (2 * i) for i, v in enumerate(fields[:6]))
            access(events, (EPWM + AQCTLA) | STORE, image[AQCTLA], 2)
            update(AQSFRC, 3, fields[6])
        elif target == DEADBAND:
            update(DBCTL, 3, fields[0])
        elif target == CHOPPER:
            update(PCCTL, 1)
        elif target == TRIP:
            if fields[0] in (0, 1):
                update(TZSEL, 0x100 if fields[0] == 0 else 1)
        elif target != DB_NOOP:
            raise ValueError("unknown ePWM1 output helper")
    return events + struct.pack("<22H", *image.values())


def epwm_output_trials():
    for _ in range(2):
        for control in (0, 0xA4A5, 0x5B5A, 0xFFFF):
            yield output_record(control, AQ_A, *([0] * 7))
            for field in range(7):
                for value in (1, 2, 3, 4):
                    args = [0] * 7
                    args[field] = value
                    yield output_record(control, AQ_A, *args)
            yield output_record(control, AQ_A, -1, 0x10000, 0xFFFE, 5, 6, 7, 0x10001)
            for mode in (0, 1, 2, 3, 4, 0x10001, -1):
                yield output_record(control, DEADBAND, mode)
            yield output_record(control, CHOPPER)
            for selector in (0, 1, 2, 0x10000, 0x10001, -1):
                yield output_record(control, TRIP, selector)
            yield output_record(control)


def check_epwm_output(actual):
    pos = 0
    for i, record in enumerate(epwm_output_trials()):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected ePWM1 output record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra ePWM1 output records")


TB_CLOCK, TB_PERIOD, TB_SYNC = 0x118136E8, 0x118137D4, 0x118136E0
TB_OUT, TB_EMULATION = 0x118137C0, 0x118137A8
TIMEBASE_CALLS = (
    (TB_CLOCK, 0x11814EE8, (18_432_000, 184_320_000)),
    (TB_PERIOD, 0x11814F0C, (18_432_000, 72_282, 0, 1)),
    (TB_SYNC, 0x11814F18, ()),
    (TB_OUT, 0x11814F28, (0x30,)),
    (TB_EMULATION, 0x11814F36, (0,)),
)


def timebase_record(control, helper=None, *args):
    """Model TBCTL and TBPRD, including the stock unsigned division boundaries."""
    events = bytearray()
    image = {off: 0xA500 + off for off in range(-2, 16, 2)}
    image[0] = control

    def update(mask, bits=0):
        access(events, EPWM, image[0], 2)
        image[0] = ((image[0] & ~mask) | bits) & 0xFFFF
        access(events, EPWM | STORE, image[0], 2)

    def quotient(link, num, den):
        value = num // den
        events.extend(struct.pack("<4I", link, num, den, value))
        return value

    guards = b""
    if helper is None:
        pin = control * 0x10001
        cfg = pin ^ 0xFFFFFFFF
        pins = (pin & ~15) | 2
        sync = cfg | 0x1000
        for addr, old, new in ((0x01C14134, pin, pins), (0x01C14180, cfg, sync)):
            access(events, addr, old)
            access(events, addr | STORE, new)
        guards = struct.pack("<II", pins, sync)
    calls = TIMEBASE_CALLS if helper is None else ((helper, None, args),)
    for target, link, fields in calls:
        if link is not None:
            events.extend(
                struct.pack(f"<{3 + len(fields)}I", target, link, EPWM, *fields)
            )
        if target == TB_CLOCK:
            requested, source = fields
            ratio = quotient(0x118136F4, source, requested)
            if ratio <= 14:
                slow, fast = 0, ratio // 2
            else:
                scaled = quotient(0x1181370C, ratio, 14)
                slow, fast = (scaled.bit_length() - 1) & 7, 7
            update(0x1C00, slow << 10)
            update(0x380, fast << 7)
        elif target == TB_PERIOD:
            clock, frequency, mode, load = fields
            period = quotient(0x118137E4, clock, frequency) & 0xFFFF
            update(8, (load & 1) << 3)
            update(3, mode & 3)
            image[10] = period // 2 if mode == 2 else period
            access(events, (EPWM + 10) | STORE, image[10], 2)
        elif target == TB_SYNC:
            update(4)
        elif target == TB_OUT:
            update(0x30, fields[0])  # This helper does not mask the OR operand.
        elif target == TB_EMULATION:
            update(0xC000, fields[0] & 0xC000)
        else:
            raise ValueError("unknown ePWM1 time-base helper")
    return events + guards + struct.pack("<9H", *image.values())


def epwm_timebase_trials():
    for _ in range(2):
        for control in (0, 0xA4A5, 0x5B5A, 0xFFFF):
            for ratio in (
                *range(17),
                27,
                28,
                41,
                42,
                55,
                56,
                111,
                112,
                223,
                224,
                447,
                448,
                895,
                896,
                1791,
                1792,
                3583,
                3584,
            ):
                yield timebase_record(control, TB_CLOCK, 1000, ratio * 1000 + 999)
            yield timebase_record(control, TB_CLOCK, 18_432_000, 184_320_000)
            yield timebase_record(control, TB_CLOCK, 0x80000000, 0xFFFFFFFF)
            for mode in (0, 1, 2, 3, 4, 0x10002, -1):
                for load in (0, 1, 2, 8, 0x10001):
                    yield timebase_record(
                        control, TB_PERIOD, 18_432_000, 72_282, mode, load
                    )
            for value in (
                0,
                1,
                2,
                3,
                0xFFFE,
                0xFFFF,
                0x10000,
                0x10001,
                0x10002,
                0x7FFFFFFF,
                0xFFFFFFFF,
            ):
                for mode in (0, 2):
                    yield timebase_record(control, TB_PERIOD, value, 1, mode, 1)
            yield timebase_record(control, TB_SYNC)
            for value in (
                0,
                1,
                2,
                3,
                4,
                0x10,
                0x20,
                0x30,
                0x40,
                0x4000,
                0x8000,
                0xC000,
                0x10000,
                -1,
            ):
                yield timebase_record(control, TB_OUT, value)
                yield timebase_record(control, TB_EMULATION, value)
            yield timebase_record(control)


def check_epwm_timebase(actual):
    pos = 0
    for i, record in enumerate(epwm_timebase_trials()):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected ePWM1 time-base record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra ePWM1 time-base records")
