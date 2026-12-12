"""Expected McASP0 stream startup traffic on DSP 02-05, not peripheral emulation."""

from tools.dsp_dma_model import CC, MAX, setup
from tools.dsp_mcasp_model import MCASP
from tools.dsp_spi_model import read, store


def stream_trial(seed, busy):
    def update(address, before, after):
        return read(address, before) + store(address, after)

    def change(offset, before, after):
        return update(MCASP + offset, before, after)

    def write(offset, value):
        return store(MCASP + offset, value)

    def xstat(*values):
        return b"".join(read(MCASP + 0xC0, v) for v in values)

    events = bytearray()
    for bit in (24, 25, 26):
        events += store(0x01E26090, 1 << bit)
    events += store(0x01E26094, 1 << 27)
    reset = write(0x60, 0) + write(0xA0, 0)
    events += reset
    for offset in (0x308, 0x30C, 0x314, 0x31C, 0x348, 0x34C):
        events += store(CC + offset, MAX)
    # Two read-modify-writes per queue field: 32 DMA and 8 QDMA channels.
    for offset in range(0x240, 0x250, 4):
        events += update(CC + offset, 0, 0) * 16
    events += store(CC + 0x384, MAX) + update(CC + 0x260, 0, 0) * 16
    events += update(0x01800104, seed, seed & ~0x7F00 | 8 << 8)
    events += setup(0, access=MAX)
    events += update(0x01800108, seed, seed & ~0x7F | 61)
    events += reset
    for fifo in (0x1018, 0x1010):
        events += write(fifo, 0x101) + change(fifo, 0x101, 0x10101)

    # Two 32-bit slots, 24 data bits, MSB first, no data delay. RX pads
    # with bit 23. Rotate right by 8 on receive and by 24 on transmit.
    for offset, rotate, pad in ((0x64, 2, 2 << 13 | 23 << 8), (0xA4, 6, 0)):
        events += write(offset, (1 << 24) - 1)
        events += write(offset + 4, 1 << 15 | pad | 15 << 4 | rotate)
    frame = 2 << 7 | 1 << 4 | 1
    events += write(0x6C, frame) + write(0xAC, frame)
    events += (change(0x70, 0, 0) + change(0x74, 0, 0)) * 2
    events += change(0x70, 0, 0) + change(0x70, 0, 0x80) + write(0x88, 0xFF0005)
    events += write(0xB0, 0x80) + write(0xB4, 0x8000)
    events += change(0xB0, 0x80, 0) + change(0xB0, 0, 0x80) + write(0xC8, 0xFF0005)
    events += write(0x78, MAX) + write(0xB8, MAX)
    for serializer, mode in ((0x180, 2), (0x184, 1)):
        events += change(serializer, 0, 0) + change(serializer, 0, mode)
    outputs = 1 << 27 | 1 << 1
    events += (
        change(0x10, 0, 0) + change(0x14, 0, outputs) + change(0x14, outputs, outputs)
    )
    events += change(0xBC, 0, 0) + change(0x7C, 0, 0)

    control = 0

    def release(bit):
        nonlocal control
        old = control
        control |= 1 << bit
        return change(0x44, old, control) + read(MCASP + 0x44, control)

    events += release(9) + release(1)
    events += xstat(32, MAX, MAX ^ 32) if busy else xstat(0)
    for mask in (1, 2):
        events += store(CC + 0x2240, mask) + update(CC + 0x308, MAX, MAX)
    events += update(CC + 0x2230, 0, 1) + update(CC + 0x2230, 1, 3)
    clear_tx, clear_rx = write(0xC0, 0xFFFF), write(0x80, 0xFFFF)
    events += clear_tx + clear_rx + clear_tx + release(10) + clear_rx + release(2)
    events += xstat(MAX, 32, 32, 0) if busy else xstat(0)
    for bit in (11, 12, 3, 4):
        events += release(bit)
    return bytes(events)


def check_stream(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for busy in (False, True):
            expected = stream_trial(seed, busy)
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected McASP0 startup (seed {seed}, busy={busy})"
                )
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing McASP0 startup data")
