"""Shared DSP 02-05 RX frame save/restore addresses and RAM poison helper for legacy models."""

SAVE, RESTORE = 0x11817380, 0x11817360


def poison(seed, address, size):
    return bytes(0x80 | ((seed ^ (address + i)) & 0x7F) for i in range(size))
