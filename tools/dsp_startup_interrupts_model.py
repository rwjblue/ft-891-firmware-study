"""DSP 02-05 caller interrupt state and separately scheduled PLLC0 setup."""

import struct

from tools.dsp_audio_model import STORE

MAIN, PLL, SP = 0x11815000, 0x11814258, 0x11835D20
CONTROLLER, SPI, LAST_INIT = 0x11815D84, 0x1181306C, 0x1180B840
COMMAND, PROCESS = 0x1180EB20, 0x11804A84
PLL_ARGS = (1, 39, 0, 1, 0, 4, 5)


def startup_calls():
    """Expected dispatch targets and return links, including the loop backedge."""
    yield 0x11817380, MAIN + 4  # Save dispatch uses A3, not B3.
    yield 0x11815A20, MAIN + 0x18
    yield CONTROLLER, MAIN + 0x20
    yield PLL, MAIN + 0x40
    yield 0x11816860, MAIN + 0x44
    # Contiguous four-byte calls from McASP0 setup through TX baseband init.
    for i, target in enumerate(
        (
            0x1180F810,
            0x11812D68,
            0x11814E84,
            SPI,
            0x11817200,
            0x11812A0C,
            0x1180C100,
            0x118119A0,
            0x1180EF84,
            0x11804800,
            0x11813440,
            0x11803A0C,
            0x11808194,
            0x1180B694,
            0x11808BA0,
            0x1181190C,
            0x1180E520,
            0x1180CA2C,
            0x11807240,
            0x11811588,
            0x11810CF8,
            0x1180D800,
            0x1180E500,
            0x1180A044,
            0x11811E6C,
            0x1180F9C0,
            0x11808A34,
            0x1180AF44,
            LAST_INIT,
        )
    ):
        yield target, MAIN + 0xC4 + i * 4
    yield COMMAND, MAIN + 0x164
    yield PROCESS, MAIN + 0x168
    yield COMMAND, MAIN + 0x164


def pll_setup(link, control):
    """Word reads (address), stores (tagged address, value) and delay boundaries."""
    ctl, cfg = 0x01C11100, 0x01C1417C
    tsr = control[1]
    events = [link, *control]

    def modify(address, value):
        events.extend((address, STORE | address, value))

    def delay(resume, count):
        # Save B3 in A2. The stack counter is initialized, then read, decremented,
        # stored and read back through -1. Only the loop's TSR bit 14 changes.
        iterations = count + 1
        events.extend((resume, count, tsr | 0x4000, tsr))
        events.extend((resume, resume, SP, 1 + iterations, 2 * iterations, 0xFFFFFFFF))

    modify(cfg, 0)
    for _ in range(3):
        modify(ctl, 0)
    delay(0x118142A0, 2)
    for value in (0, 0x100, 0x100, 0x110, 0x110, 0x100):
        modify(ctl, value)
    delay(0x118142EC, 300)
    # Only this argument tuple is exercised, not arbitrary divider calculations.
    events.extend((STORE | (ctl + 0x10), PLL_ARGS[1]))
    for offset, divisor in ((0x14, 0), (0x28, 1)):
        events.extend((STORE | (ctl + offset), 0x8000 | divisor))
    events.append(ctl + 0x3C)  # First ready status read.
    for offset, divisor in (
        (0x18, 0),
        (0x1C, 1),
        (0x60, 3),
        (0x68, 0),
        (0x20, 4),
        (0x6C, 5),
    ):
        events.extend((STORE | (ctl + offset), 0x8000 | divisor))
    modify(ctl + 0x38, 1)
    events.append(ctl + 0x3C)
    delay(0x118143CC, 40)
    modify(ctl, 0x108)
    delay(0x118143DA, 300)
    modify(ctl, 0x109)
    events.extend((STORE | (ctl + 4), 0x17))
    modify(cfg, 0x10)
    modify(cfg + 12, 0)
    # Return through saved A16, not the clobbered B3; two isolated store-tail idles.
    events.extend((link, link, 0xFFFFFFFF, SP, 2, link, *control))
    return events


def startup_window(seed, low, *, callback=0):
    """Caller through the second command entry, not the omitted callees' effects."""
    csr = (0x12340040 if seed else 0) | low
    tsr = 0x50000000 | (low ^ int(bool(seed)))
    if callback:
        tsr |= 2
    ier = 0x3FA if seed else 0

    def control():
        return csr, tsr, ier, 0x11800000, 0, 0x150  # ISTP, ICR, IFR unchanged

    events = [MAIN, *control()]
    looped = False
    for target, link in startup_calls():
        events.extend((target, link, csr, tsr, ier))
        if target == COMMAND and looped:
            events.extend((target, *control()))
            break
        if target == 0x11815A20:
            events.extend((0x01E27000, 3, 0, 3))
        elif target == PLL:
            events.extend(PLL_ARGS)
            if not callback and low == (3 if seed else 0):
                events.extend(pll_setup(link, control()))
        elif callback and target == SPI:
            csr = 0x11000003
        elif callback and target == LAST_INIT:
            csr = callback
        events.extend((link, 5))  # Actual resume and synthetic return idle count.
        if target == 0x11815A20:
            events.extend((MAIN + 0x20, csr))  # Idle label before controller entry.
        elif target == CONTROLLER:
            events.extend((link, csr))  # Only this visit issues DINT.
            tsr = (tsr & ~3) | ((tsr & 1) << 1)
            events.extend((2, link, *control()))  # TSR write
            csr &= ~1
            events.extend((1, link, *control()))  # CSR write, including unchanged GIE
        elif target == 0x11816860:
            for offset, bit in (
                (0x90, 24),
                (0x94, 25),
                (0x94, 26),
                (0x90, 27),
                (0x1C, 13),
                (0x18, 7),
                (0x1C, 5),
            ):
                events.extend((STORE | (0x01E26000 + offset), 1 << bit))
            events.extend((STORE | 0x68000004, 0x80, STORE | 0x68000010, 0x10128091))
        elif target == LAST_INIT:
            # Pending GPIO stores straddle the CSR read, B0 update and CSR write.
            events.extend((STORE | 0x01E26094, 1 << 24, MAIN + 0x150, csr))
            events.extend((STORE | 0x01E26094, 1 << 25, MAIN + 0x154, csr, csr))
            events.extend((STORE | 0x01E26090, 1 << 27, STORE | 0x01E26090, 1 << 26))
            events.extend((MAIN + 0x158, csr, csr | 1))
            csr |= 1
            events.extend((1, MAIN + 0x158, *control()))
        elif target == PROCESS:
            events.extend((MAIN + 0x170, csr))
            looped = True
    return events


def startup_interrupt_trials():
    for seed in (0, 0x5A5A5A5A):
        for low in range(4):
            yield f"seed {seed:#x}, CSR low {low}", startup_window(seed, low)
    for gie in (0, 1):
        yield (
            f"changed callback {gie}",
            startup_window(0, gie, callback=0x24000002 | gie),
        )
    yield "isolated PLL", pll_setup(0x11800000, (3, 2, 0x130, 0, 0, 0))


def check_startup_interrupts(actual):
    offset = 0
    for name, words in startup_interrupt_trials():
        expected = struct.pack(f"<{len(words)}I", *words)
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"unexpected startup interrupt result ({name})")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing startup interrupt data")
