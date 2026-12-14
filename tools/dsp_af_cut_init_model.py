"""DSP 02-05 boot AF chain and isolated RX high/low cut initializers."""

import struct

from tools.dsp_audio_model import STACK, STORE, access
from tools.dsp_filter_model import (
    clear_biquad_prefix,
    clear_output_biquads,
    reset_resampler,
)
from tools.dsp_rx_demod_model import boundary

AF_LINK = 0x11811A28
LOW, HIGH = 0x118330A8, 0x11833108


def poison(seed, address, size):
    return bytes(0x80 | ((p ^ seed) & 0x7F) for p in range(address, address + size))


def af_record(seed):
    def reg(offset):
        return seed ^ offset if seed else 0

    def pair(low):
        return reg(low) | reg(low + 4) << 32

    # B13 holds the incoming link, A11:A10 are zero and B2 is 5 at the
    # resampler boundary. Its frame starts 16 bytes below the caller's SP.
    outer = [(STACK, reg(0x1034), 4), (STACK - 8, pair(0x28), 8)]
    inner = [
        (STACK - 16, 0x11835D28, 4),
        (STACK - 24, pair(0x38), 8),
        (STACK - 32, 0x11800000 << 32 | reg(0x1030), 8),
        (STACK - 40, pair(0x30), 8),
        (STACK - 48, pair(0x1028), 8),
        (STACK - 56, 0, 8),
        (STACK - 64, AF_LINK << 32 | 5, 8),
    ]
    events = bytearray()
    for address, value, size in outer:
        access(events, STORE | address, value, size)
    clear_output_biquads(events)
    clear_biquad_prefix(events)
    events.extend(boundary(0x1181180C, AF_LINK, STACK - 16))
    reset_resampler(events, inner)  # Includes a second clear of the prefix.
    events.extend(boundary(AF_LINK, AF_LINK, STACK - 16))
    for offset in range(0, 2048, 8):
        access(events, STORE | (0x1182A8A0 + offset), 0, 8)
    for address in (0x11835E98, 0x11835E9C, 0x11835E9E, 0x11835E9A):
        access(events, STORE | address, 0, 2)
    for slot in reversed(outer):
        access(events, *slot)

    # Build the final guarded windows by extent, not by replaying stores.
    def guard(address, size=8):
        return poison(seed, address, size)

    delay = guard(0x1182A898) + bytes(2048) + guard(0x1182B0A0)
    biquads = guard(0x11831018) + bytes(304) + guard(0x11831150, 144)
    lines = bytes(284) + guard(0x118312FC, 4) + bytes(284)
    descriptors = b"".join(
        struct.pack("<4I", line, 0x11831150, 71, 0) for line in (0x118311E0, 0x11831300)
    )
    staging = guard(0x1183143C, 4) + bytes(288) + guard(0x11831560, 32)
    passband = bytes(128) + guard(0x11831600)
    dc = guard(0x11832220) + bytes(8) + guard(0x11832230)
    near = guard(0x11835E90) + bytes(8) + guard(0x11835EA0, 12)
    near += struct.pack("<3I", 0x1183141C, 0x1183142C, 0) + guard(0x11835EB8)
    stack = bytearray(guard(STACK - 72, 80))
    for address, value, size in outer + inner:
        i = address - (STACK - 72)
        stack[i : i + size] = value.to_bytes(size, "little")
    return b"".join(
        (events, delay, biquads, lines, descriptors, staging, passband, dc, near, stack)
    )


def cut_record(seed, high):
    base, link = (HIGH, 0x118115A8) if high else (LOW, 0x11810D18)
    a10, a11 = (seed ^ 40, seed ^ 44) if seed else (0, 0)
    events = bytearray()
    access(events, STORE | STACK, a11)
    access(events, STORE | (STACK - 4), a10)
    events.extend(boundary(0x11816780, link, STACK - 8, base, 0, 96))
    for offset in range(0, 96, 8):
        access(events, STORE | (base + offset), 0, 8)
    events.extend(boundary(link, link, STACK - 8))
    access(events, STACK - 4, a10)
    for offset in (8, 0) if high else (0, 8):
        access(events, STORE | (base + offset), 999, 2)
    access(events, STACK, a11)

    image = bytearray(poison(seed, LOW - 8, 208))
    start = base - (LOW - 8)
    image[start : start + 96] = struct.pack("<H6xH86x", 999, 999)
    stack = poison(seed, STACK - 12, 8) + struct.pack("<II", a10, a11)
    return b"".join((events, image, stack, poison(seed, STACK + 4, 4)))


def af_cut_init_trials():
    for seed in (0, 0x5A5A5A5A):
        for record in (
            af_record(seed),
            cut_record(seed, True),
            cut_record(seed, False),
        ):
            yield record
            yield record  # Repeat on returned state, including same-value stores.


def check_af_cut_init(actual):
    pos = 0
    for i, expected in enumerate(af_cut_init_trials()):
        if actual[pos : pos + len(expected)] != expected:
            raise ValueError(f"unexpected AF/cut init record {i}")
        pos += len(expected)
    if pos != len(actual):
        raise ValueError("extra AF/cut init data")
