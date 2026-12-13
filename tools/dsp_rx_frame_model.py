"""DSP 02-05: one main-loop frame gate and the first RX demod decision."""

import struct

from tools.dsp_audio_model import STACK, STORE, SYNC, access

READY, SCOPE, FILTER_TAIL = 0x11825C9C, 0x118329D2, 0x11832A34
MODE, LAST, DIRTY = 0x1183206E, 0x11835EC8, 0x11835ECA
GPIO_SET, WORK = 0x01E26018, 0x118270A0
DEMOD_LINK, SCOPE_LINK = 0x11804B16, 0x11804AC4


def demod_exit(mode, refresh, source):
    """First target or skipped-init continuation, B3 and incoming A4."""
    if mode == 5:
        if refresh:
            return 0x11815600, 0x118135F0, source
        return 0x1181562C, 0x118135F8, source
    if mode == 6:
        if refresh:
            return 0x118101A0, 0x118135AC, source
        return 0x11810270, 0x118135B4, source
    if mode in (0, 3, 4):
        resume, side = 0x11813636, 1
    elif mode in (1, 8, 9):
        resume, side = 0x1181352E, 0
    elif mode == 2:
        resume, side = 0x11813676, 0
    elif mode == 7:
        resume, side = 0x1181356E, 1
    else:
        resume, side = 0x118134EE, 0
    if refresh:
        return 0x11815760, resume, side
    return resume, DEMOD_LINK, source


def frame_task(
    seed,
    *,
    ready=1,
    scope=0,
    tx=0,
    key=0,
    filter_tail=0,
    bank=0,
    mode=5,
    last=5,
    dirty=0,
):
    """Ordered data accesses interleaved with width-zero register snapshots."""
    events = bytearray()

    def boundary(pc, link, sp, *args):
        events.extend(struct.pack(f"<IB{len(args) + 2}I", pc, 0, link, sp, *args))

    def reg(offset):
        return seed ^ offset if seed else 0

    # The ABI helpers use A3 for their own link and save the caller's B3.
    boundary(0x11817380, 0x11804A88, STACK)
    saved = [(STACK, 0x11835D28, 4)]
    for i, low in enumerate((0x38, 0x1030, 0x30, 0x1028, 0x28), 1):
        saved.append((STACK - 8 * i, reg(low + 4) << 32 | reg(low), 8))
    saved.append((STACK - 48, 0x11800000 << 32 | reg(0x1008), 8))
    for addr, value, size in saved:
        access(events, STORE | addr, value, size)
    sp = STACK - 56
    access(events, READY, ready, 2)
    if not ready:
        boundary(0x11817360, 0x11804CC4, sp)
        for slot in reversed(saved):
            access(events, *slot)
        return bytes(events)

    access(events, STORE | GPIO_SET, 1 << 17)
    access(events, STORE | READY, 0, 2)
    boundary(0x1180E08C, SCOPE_LINK, sp)
    access(events, SCOPE, scope, 2)
    boundary(SCOPE_LINK, SCOPE_LINK, sp, scope)
    if scope:
        boundary(0x11804C88, SCOPE_LINK, sp)
        return bytes(events)
    access(events, 0x11825C86, tx, 2)
    if tx:
        access(events, SYNC, key, 2)
        if tx == key == 1:
            boundary(0x11804BF4, SCOPE_LINK, sp)
        else:
            boundary(0x1180AF30, 0x11804B58, sp)
        return bytes(events)

    source = (0x118264A0, 0x11826AA0)[bank]
    access(events, FILTER_TAIL, filter_tail, 2)
    access(events, 0x11835D64, source)
    if filter_tail:
        access(events, FILTER_TAIL, filter_tail, 2)
        boundary(0x11804B20, SCOPE_LINK, sp)
        return bytes(events)

    boundary(0x11813460, DEMOD_LINK, sp, source, WORK)
    access(events, STORE | sp, 1 << 17)
    access(events, STORE | (sp - 8), READY << 32 | GPIO_SET, 8)
    access(events, MODE, mode, 2)
    access(events, LAST, last, 2)
    access(events, DIRTY, dirty, 2)
    access(events, STORE | LAST, mode, 2)
    refresh = dirty | int(mode != last)
    access(events, STORE | DIRTY, refresh, 2)
    target, link, a4 = demod_exit(mode, refresh, source)
    boundary(target, link, sp - 16, a4, WORK)
    return bytes(events)


def frame_windows(seed):
    # Isolated initializer, then a fresh task entry with those RAM values.
    init = bytearray()
    access(init, STORE | DIRTY, 1, 2)
    access(init, STORE | LAST, 0xFF, 2)
    yield "init", bytes(init)
    yield "cold", frame_task(seed, last=0xFF, dirty=1)
    for ready in (0, 1, 2, 0x8000):
        yield f"ready={ready}", frame_task(seed, ready=ready)
    yield "scope", frame_task(seed, scope=1)
    yield "scope + TX", frame_task(seed, scope=0x8000, tx=1)
    for tx, key in ((1, 0), (1, 1), (0x8000, 0)):
        yield f"tx={tx} key={key}", frame_task(seed, tx=tx, key=key)
    for tail in (1, 0x8000):
        yield f"filter={tail}", frame_task(seed, filter_tail=tail)
    for mode in (*range(11), 0x105, 0xFFFF):
        for last, dirty in (
            (mode, 0),
            (mode ^ 0x100, 0),
            (mode, 2),
            (mode ^ 1, 0x8000),
        ):
            yield (
                f"mode={mode} last={last} dirty={dirty}",
                frame_task(seed, bank=1, mode=mode, last=last, dirty=dirty),
            )


def check_rx_frames(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for slot in (0x0032, 0xAB57):
            for case, expected in frame_windows(seed):
                end = offset + len(expected)
                if actual[offset:end] != expected:
                    raise ValueError(
                        f"unexpected RX frame: seed={seed:#x} slot 0x52={slot:#x} {case}"
                    )
                offset = end
    if offset != len(actual):
        raise ValueError("extra RX frame accesses")
