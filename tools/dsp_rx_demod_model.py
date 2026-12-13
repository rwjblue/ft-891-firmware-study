"""DSP 02-05 RX setup through the first sample boundary, not sample processing."""

import struct

from tools.dsp_audio_model import STACK, STORE, access
from tools.dsp_rx_frame_model import WORK, demod_exit, frame_task

FM, SSB, AM = 0x11832600, 0x11833168, 0x118333B8
FM_INDEX, AM_INDEX, PHASE = 0x11835E20, 0x11835E6E, 0x11835EDC
NARROW = 0x11832092


def demod_image(seed, mode=None, narrow=0):
    """Expected RAM independent of store order, including inactive modes and guards."""

    def history(start, size):
        return bytearray(
            0x80 | ((addr ^ seed) & 0x7F) for addr in range(start, start + size)
        )

    fm = history(FM - 8, 288)
    ssb = history(SSB - 8, 112)
    am = history(AM - 8, 40)
    fields = history(FM_INDEX - 8, 36)
    delay = history(AM_INDEX - 6, 16)
    phase = history(PHASE - 4, 16)
    if mode == 5:
        am[8:32] = bytes(24)
        delay[6:8] = bytes(2)
    elif mode == 6:
        fm[8:216] = bytes(208)
        fields[8:10] = bytes(2)  # The adjacent halfword survives.
        fields[12:28] = struct.pack("<4f", 1, 0, 4.8 if narrow else 2.4, 0)
    elif mode is not None:
        ssb[8:68] = bytes(60)
    return bytes(fm + ssb + am + fields + delay + phase)


def boundary(pc, link, sp, *args):
    return struct.pack(f"<IB{len(args) + 2}I", pc, 0, link, sp, *args)


def setup_events(mode, narrow, link, sp, *, isolated=False):
    """The linked AM continuation precedes three stores. Isolated leaves drain first."""
    events = bytearray()
    resume = boundary(link, link, sp)

    def clear(base, index):
        access(events, STORE | (base + 8 * index), 0, 8)

    if mode == 5:
        clear(AM, 2)
        if not isolated:
            events.extend(resume)
        clear(AM, 0)
        access(events, STORE | AM_INDEX, 0, 2)
        clear(AM, 1)
    elif mode == 6:
        access(events, STORE | (FM_INDEX + 8), 0)
        access(events, STORE | (FM_INDEX + 16), 0)
        clear(FM, 0)
        access(events, STORE | FM_INDEX, 0, 2)
        clear(FM, 1)
        access(events, STORE | (FM_INDEX + 4), 0x3F800000)
        for i in range(8):
            clear(FM, 10 + i)
            clear(FM, 2 + i)
        access(events, NARROW, narrow, 2)
        access(events, STORE | (FM_INDEX + 12), 0x4099999A if narrow else 0x4019999A)
        for i in (18, 19, 20, 23, 21, 24, 22, 25):
            clear(FM, i)
    else:
        for i in range(7):
            clear(SSB, i)
        access(events, STORE | (SSB + 56), 0)
    if mode != 5 or isolated:
        events.extend(resume)
    return bytes(events)


def setup_windows(seed):
    before = demod_image(seed)
    source = 0x11826AA0
    for mode in range(11):
        prefix = frame_task(seed, bank=1, mode=mode, last=mode ^ 1, dirty=0x8000)
        _, link, _ = demod_exit(mode, True, source)
        sp = STACK - 72
        stop = b""
        if mode in (5, 6):
            run, call_link, _ = demod_exit(mode, False, source)
            stop = boundary(run, call_link, sp, source, WORK)
        for narrow in (0, 1, 2, 0x100, 0x8000, 0xFFFF) if mode == 6 else (0,):
            yield (
                f"mode={mode} narrow={narrow:#x}",
                before
                + prefix
                + setup_events(mode, narrow, link, sp)
                + stop
                + demod_image(seed, mode, narrow)
                + struct.pack("<HH", mode, 0x8001),
            )

    sentinel = 0x11800000
    for mode, init, args in (
        (5, 0x11815600, (source,)),
        (6, 0x118101A0, (source,)),
        (0, 0x11815760, (0, 1, 2, 0x100, 0x8000, 0x10000, 0x80000000, 0xFFFFFFFF)),
    ):
        for arg in args:
            yield (
                f"isolated init={init:#x} A4={arg:#x}",
                before
                + boundary(init, sentinel, STACK, arg)
                + setup_events(mode, 0x100, sentinel, STACK, isolated=True)
                + demod_image(seed, mode, 0x100),
            )


def check_rx_demod_setup(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for slot in (0x0032, 0xAB57):
            for case, expected in setup_windows(seed):
                end = offset + len(expected)
                if actual[offset:end] != expected:
                    raise ValueError(
                        f"unexpected RX demod setup: seed={seed:#x} slot 0x52={slot:#x} {case}"
                    )
                offset = end
    if offset != len(actual):
        raise ValueError("extra RX demod setup data")
