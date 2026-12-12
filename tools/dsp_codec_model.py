"""Expected GPIO transitions for the DSP 02-05 CS4270 control port."""

from tools.dsp_spi_model import read, store

PINMUX = 0x01C14120
DIR01, SET, CLEAR, DIR67 = 0x01E26010, 0x01E26018, 0x01E2601C, 0x01E26088
CLOCK, DATA, SELECT, RESET = 1 << 5, 1 << 6, 1 << 7, 1 << 13
SPINS, TABLE = 0x11835ED8, 0x1181EB04


def pins(seed):
    events = bytearray()
    for index, keep, value in (
        (0, 0xF0F0F00F, 0x08080880),
        (1, 0xFFFFF000, 0x888),
        (2, 0xFFFF0FFF, 0x4000),
        (7, 0x0FFFFFFF, 0x10000000),
        (16, 0xFF, 0x88888800),
        (17, 0xFFFFFF00, 0x88),
        (4, 0, 0x88888844),
    ):
        addr = PINMUX + 4 * index
        events += read(addr, seed) + store(addr, (seed & keep) | value)
    events += store(DIR01, 0x10004A00)
    outputs = seed & 0xF0FFFFFF
    events += read(DIR67, seed) + store(DIR67, outputs)
    events += read(DIR67, outputs) + store(DIR67, outputs | 0xF0000000)
    return events


def cs4270_write(register):
    # DS686F2 §§6.2 and 8: seven-bit address, write bit, pointer, value.
    # Only Mode Control sets any bits: double-speed master, MCLK / 1.5.
    mode = (1 << 4) | (1 << 1)
    value = mode if register == 3 else 0
    return (0x4F << 17) | (register << 8) | value


def codec_trial(seed):
    """Predict each 32-bit read or write, including every delay increment."""
    events = pins(seed)
    count = seed

    def delay(units):
        nonlocal count
        for _ in range(46 * units):
            events.extend(read(SPINS, count))
            count = (count + 1) & 0xFFFFFFFF
            events.extend(store(SPINS, count))

    events += store(SET, RESET)
    delay(10)
    for i, register in enumerate(range(2, 9), 1):
        events += store(CLEAR, SELECT)
        delay(1)
        word = (
            (0xA5010203 * i) & 0xFFFFFFFF
            if seed == 0xFFFFFFFF
            else cs4270_write(register)
        )
        events += read(TABLE + 4 * i, word)
        for bit in range(23, -1, -1):
            events += store(SET if word & (1 << bit) else CLEAR, DATA)
            delay(1)
            events += store(SET, CLOCK)
            delay(1)
            events += store(CLEAR, CLOCK)
        delay(1)
        events += store(SET, SELECT)
        delay(10)
    return events


def check_codec(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A, 0xFFFFFFFF):
        expected = codec_trial(seed)
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"unexpected CS4270 access or delay (seed {seed})")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing CS4270 data")
