"""Expected DSP 02-05 INTC startup and separate UART0 setup calls."""

import struct

from tools.dsp_audio_model import STORE, access

PSC, PINMUX3 = 0x01C10000, 0x01C1412C
UART, INTMUX1 = 0x01C42000, 0x01800104
ISTP = 0x11802000


def uart_setup(delayed):
    """Link registers, arguments, control snapshots and ordered peripheral accesses."""
    # Enter the hardware initializer and its PSC0 module 9 helper.
    events = bytearray(struct.pack("<6I", 0x11817208, 0x1180F1F4, PSC, 9, 0, 3))
    access(events, STORE | (PSC + 0xA24), 3)
    access(events, STORE | (PSC + 0x120), 1)
    for value in (0x40000003, 0x40000002) if delayed else (0,):
        access(events, PSC + 0x128, value)
    for value in (0x8302, 0x8323, 0x8303) if delayed else (3,):
        access(events, PSC + 0x824, value)
    pins = 0xFFFFFFFF if delayed else 0
    access(events, PINMUX3, pins)
    access(events, STORE | PINMUX3, (pins & 0xFF00FFFF) | 0x220000)

    # PWREMU_MGMT is the only halfword. FCR is written twice, not read as IIR.
    access(events, STORE | (UART + 0x30), 0x6001, 2)
    for offset, value in ((0x34, 0), (0x20, 44), (0x24, 1), (12, 3), (8, 7), (8, 1)):
        access(events, STORE | (UART + offset), value, 1)

    # At map, enable and ring entry: B3, CPU IER/IFR/CSR, then call arguments.
    ier, pending, csr = (0xA5D2, 0xCAFEFFFB, 0x20001111) if delayed else (0x92, 0xF0, 0)
    events += struct.pack("<6I", 0x11817210, ier, pending, csr, 6, 0x26)
    mux = 0xC2F75619 if delayed else 0
    access(events, INTMUX1, mux)
    access(events, STORE | INTMUX1, (mux & 0xFF80FFFF) | (0x26 << 16))
    pending &= ~(1 << 6)
    events += struct.pack("<5I", 0x11817218, ier, pending, csr, 6)
    ier |= 1 << 6
    events += struct.pack("<4I", 0x11817220, ier, pending, csr)
    access(events, STORE | (UART + 4), 1, 1)  # UART IER, not CPU IER.
    access(events, STORE | UART, 0, 1)  # THR
    received = 0x83 if delayed else 0x7F
    access(events, UART, received, 1)  # RBR
    events += struct.pack("<5I", ISTP, ier, pending, csr, received)  # A4 at return
    fill = b"\x5a" * 32
    events += struct.pack("<5H32s3H32s", 1, 0, 0, 0, 0, fill, 0, 0, 0, fill)
    return events


def uart_startup_trials():
    for seed in (0, 0x5A5A5A5A):
        # Earlier, isolated global call. Clear IFR 15:4; do not infer a GIE set.
        pending, csr = (0xDEADFFF7, 0x20001111) if seed else (0, 0)
        yield "global", struct.pack("<4I", ISTP, 2, pending & ~0xFFF0, csr)
        yield "immediate", uart_setup(False)
        yield "delayed", uart_setup(True)


def check_uart_startup(actual):
    offset = 0
    for name, expected in uart_startup_trials():
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"unexpected UART0 startup result ({name})")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing UART0 startup data")
