"""EDMA channel requests, audio descriptors and the INT5 prefix on DSP 02-05."""

from itertools import product

from tools.dsp_spi_model import read, store

CC = 0x01C00000
PARAM = CC + 0x4000
PORT = 0x01D02000
TX = (0x11825CA0, 0x11825DA0)
RX = (0x118260A0, 0x118262A0)
COUNT, FLAGS = 0x11835D7C, 0x11835E58
MAX = 0xFFFFFFFF


def descriptor(channel, slot):
    """Channel 0 receives; channel 1 transmits. Only linked RX sets request completion."""
    first = 40 + 2 * channel
    second = slot == first + 1
    link = first + (slot == first)
    # Fixed peripheral address, 32-bit FIFO width, A synchronization, TCC 0.
    options = 2 << 8 | 1 << channel
    if not channel and slot >= first:
        options |= 1 << 20
    src, dst = (TX[second], PORT) if channel else (PORT, RX[second])
    stride = 4 if channel else 4 << 16
    return options, src, 64 << 16 | 4, dst, stride, link * 32, 0, 1


def setup(seed, *, access=None):
    """Ordered reads and writes, including request values overwritten by set-param."""
    regs = {} if access is None else {CC + 0x348: access}
    events = bytearray()

    def update(address, clear=0, bits=0):
        old = regs.get(address, seed)
        value = (old & ~clear) | bits
        events.extend(read(address, old) + store(address, value))
        regs[address] = value

    for channel in (0, 1):
        update(CC + 0x348, bits=1 << channel)
        update(CC + 0x240, clear=7 << (4 * channel))
        update(CC + 0x240)
        update(CC + 0x2260, bits=1 << channel)
        update(PARAM + channel * 32, clear=63 << 12)
        update(PARAM + channel * 32, bits=channel << 12)
        for slot in (channel, 40 + channel * 2, 41 + channel * 2):
            for i, word in enumerate(descriptor(channel, slot)):
                events.extend(store(PARAM + 32 * slot + 4 * i, word))
    return bytes(events)


def prefix(pending, src, dst, count, flags):
    events = store(0x01E26018, 1 << 16) + read(CC + 0x2268, pending)
    if pending & 1:
        events += store(CC + 0x2270, 1) + read(PARAM + 36, src) + read(COUNT, count)
        events += store(0x11835D54, TX[src < TX[1]]) + read(FLAGS, flags)
        count = (count + 1) & MAX
        if count > 100:
            flags ^= 4
            events += store(FLAGS, flags) + store(COUNT, 0)
            events += store(0x01E26090 if flags & 4 else 0x01E26094, 1 << 26)
        else:
            events += store(COUNT, count)
        events += read(PARAM + 12, dst) + store(0x11835D58, RX[dst < RX[1]])
    return bytes([len(events)]) + events


def dma_trial(seed):
    yield setup(seed)
    yield prefix(1, TX[0], RX[0], 0, seed)
    for pending in (0, MAX - 1):
        yield prefix(pending, None, None, 100, seed)

    def probes(pair):
        low, high = pair
        return 0, low, high - 1, high, high + 1, MAX

    for case in product((1, MAX), probes(TX), probes(RX), (0, 99, 100, MAX - 1, MAX)):
        yield prefix(*case, seed)


def check_dma(actual):
    offset = 0
    for seed in (0, 0xA5A5A5A5):
        for step, expected in enumerate(dma_trial(seed)):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected EDMA/INT5 result at step {step} (seed {seed})"
                )
            offset = end
    if len(actual) != offset:
        raise ValueError("unexpected trailing EDMA/INT5 data")
