"""DSP 02-05: isolated complex FFT, pair permutation and work-buffer clear."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_cascade_model import pair
from tools.dsp_rx_am_model import poison

BUFFER = 0x118288A0
TEST_DATA, TEST_ROOTS = BUFFER + 0x100, BUFFER + 0x400
TABLES = {512: 0x1181E090, 1024: 0x1181D090}
SEED = 0x5A5A5A5A


def reversed_index(i, n):
    return int(f"{i:0{n.bit_length() - 1}b}"[::-1], 2)


def stock_roots(decoded, n):
    """Check the private table geometry independently of the butterfly arithmetic."""
    start = TABLES[n] - 0x11800000
    table = decoded[start : start + 4 * n]
    if len(table) != 4 * n:
        raise ValueError(f"incomplete {n}-point FFT table")
    roots = list(struct.iter_unpack("<2f", table))
    for i, (c, s) in enumerate(roots):
        theta = math.tau * reversed_index(i, n // 2) / n
        if not (abs(c - math.cos(theta)) <= 1e-6 and abs(s - math.sin(theta)) <= 1e-6):
            raise ValueError(f"unexpected {n}-point FFT twiddle at {i}")
    return roots


def radix2(events, data, samples, table, roots):
    """Halve the separation each stage. Each group uses one conjugated root."""
    n = len(samples)
    if n < 2 or n & (n - 1) or len(roots) != n // 2:
        raise ValueError("expected a power of two and half as many FFT roots")
    bins = list(samples)
    half = n // 2
    while half:
        for group, start in enumerate(range(0, n, 2 * half)):
            c, s = roots[group]
            pair(events, table + 8 * group, struct.pack("<2f", c, s))
            for i in range(start, start + half):
                j = i + half
                a, b = bins[i]
                x, y = bins[j]
                re = f32(f32(c * x) + f32(s * y))
                im = f32(f32(c * y) - f32(s * x))
                bins[i] = f32(a + re), f32(b + im)
                bins[j] = f32(a - re), f32(b - im)
                # The difference lands first, then the lower pair is reloaded.
                lo, hi = data + 8 * i, data + 8 * j
                pair(events, hi, struct.pack("<2f", x, y))
                pair(events, lo, struct.pack("<2f", a, b))
                pair(events, STORE | hi, struct.pack("<2f", *bins[j]))
                pair(events, lo, struct.pack("<2f", a, b))
                pair(events, STORE | lo, struct.pack("<2f", *bins[i]))
        half //= 2
    return b"".join(struct.pack("<2f", *z) for z in bins)


def bitrev(events, data, raw):
    """Swap only distinct pairs, in increasing order of the smaller index."""
    n = len(raw) // 8
    if len(raw) % 8 or n < 2 or n & (n - 1):
        raise ValueError("expected a power of two complete FFT pairs")
    bins = bytearray(raw)
    for i in range(n):
        j = reversed_index(i, n)
        if i >= j:
            continue
        lo, hi = data + 8 * i, data + 8 * j
        a, b = struct.unpack_from("<2I", raw, 8 * i)
        x, y = struct.unpack_from("<2I", raw, 8 * j)
        access(events, lo + 4, b)
        access(events, lo, a)
        access(events, hi, x)
        access(events, hi + 4, y)
        access(events, STORE | (hi + 4), b)
        access(events, STORE | hi, a)
        access(events, STORE | lo, x)
        access(events, STORE | (lo + 4), y)
        struct.pack_into("<2I", bins, 8 * i, x, y)
        struct.pack_into("<2I", bins, 8 * j, a, b)
    return bins


def snapshot(events, seed, data, bins):
    events.extend(poison(seed, data - 8, 8))
    events.extend(bins)
    events.extend(poison(seed, data + len(bins), 8))


def transform(seed, n, roots, *, impulse=False):
    table = TABLES.get(n, TEST_ROOTS)
    data = BUFFER if n in TABLES else TEST_DATA
    words = [((37 * i + 11) % 211 - 105) / 128 for i in range(2 * n)]
    if impulse:
        words = [0] * (2 * n)
        words[2] = 1
    events = bytearray()
    saved = seed ^ 0x28 if seed else 0  # Incoming A10.
    access(events, STORE | STACK, saved)
    samples = list(zip(words[::2], words[1::2], strict=True))
    raw = radix2(events, data, samples, table, roots)
    access(events, STACK, saved)
    snapshot(events, seed, data, raw)
    ordered = bitrev(events, data, raw)
    snapshot(events, seed, data, ordered)
    return events


def fft_trials(decoded):
    r = f32(math.sqrt(0.5))
    roots = [(1, 0), (0, 1), (r, r), (-r, r)]
    for seed in (0, SEED):
        events = bytearray()
        for offset in range(0, 8192, 8):
            access(events, STORE | (BUFFER + offset), 0, 8)
        snapshot(events, seed, BUFFER, bytes(8192))
        yield "clear", events
        for n in (2, 4, 8):
            yield f"{n}-point", transform(seed, n, roots[: n // 2])
        yield "shifted impulse", transform(seed, 8, roots, impulse=True)
        changed = [roots[0], (0, -0.5), *roots[2:]]
        yield "changed twiddle", transform(seed, 8, changed)

    tags = b"".join(
        struct.pack("<2I", 0x7FC00000 + i, 0x80000000 + i) for i in range(16)
    )
    events = bytearray()
    snapshot(events, 0, BUFFER, bitrev(events, BUFFER, tags))
    yield "tag permutation", events
    for seed, n in ((0, 512), (SEED, 1024)):
        yield f"{n}-point", transform(seed, n, stock_roots(decoded, n))


def check_fft(actual, decoded):
    start = 0
    for label, expected in fft_trials(decoded):
        end = start + len(expected)
        if actual[start:end] != expected:
            raise ValueError(f"unexpected FFT {label} accesses, result or guards")
        start = end
    if start != len(actual):
        raise ValueError("extra FFT probe data")
