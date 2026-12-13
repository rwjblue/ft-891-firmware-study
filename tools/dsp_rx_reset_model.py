"""DSP 02-05 RX IF filter and scope resets, including the real clear helper."""

import struct

from tools.dsp_audio_model import STACK, STORE, access

SCOPE, FILTER = 0x118329D0, 0x1182DB8C
SHIFT, HZ, READY = 0x11835DFC, 0x11835E00, 0x11835E06


def reset_events(scope, seed):
    events = bytearray()
    if scope:
        access(events, STORE | STACK, 0x11800000)
        for offset in range(0, 96, 8):
            access(events, STORE | (SCOPE + offset), 0, 8)
        for offset in range(96, 104):
            access(events, STORE | (SCOPE + offset), 0, 1)
        access(events, STACK, 0x11800000)
        return events

    saved = (seed ^ 44, seed ^ 40) if seed else (0, 0)
    access(events, STORE | STACK, saved[0])
    access(events, STORE | (STACK - 4), saved[1])
    # The first word brings the destination to an eight-byte boundary.
    access(events, STORE | FILTER, 0)
    for offset in range(4, 2004, 8):
        access(events, STORE | (FILTER + offset), 0, 8)
    for offset in range(2004, 2016):
        access(events, STORE | (FILTER + offset), 0, 1)
    # Mode is a halfword store. The unaligned width pairs appear as bytes.
    access(events, STORE | FILTER, 999, 2)
    for offset in range(2, 22):
        access(events, STORE | (FILTER + offset), 999 >> (8 * (offset % 2)), 1)
    access(events, STACK - 4, saved[1])
    access(events, STORE | SHIFT, 999, 2)
    access(events, STORE | HZ, 0)
    access(events, STORE | READY, 0, 2)
    access(events, STACK, saved[0])
    return events


def reset_image(scope, poison):
    """Final state and its neighbors, independent of the store sequence."""
    near = bytearray(struct.pack("<5I", *([0x4C314D23] * 5)))
    guard = bytes([poison])
    if scope:
        return guard * 40 + bytes(104) + guard * 108 + near
    struct.pack_into("<H", near, 4, 999)
    near[8:12] = bytes(4)
    near[14:16] = bytes(2)
    state = struct.pack("<11H", *([999] * 11)) + bytes(1994)
    return guard * 12 + state + guard * 388 + near


def reset_trials():
    for seed in (0, 0x5A5A5A5A):
        for poison in (0xA5, 0x5A, 0xFF):
            for scope in (True, False):
                record = reset_events(scope, seed) + reset_image(scope, poison)
                yield record
                yield record  # a second call with no reseeding


def check_rx_resets(actual):
    pos = 0
    for i, record in enumerate(reset_trials()):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected RX reset record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra RX reset records")
