"""Check isolated C674x ISTP vectors, startup interrupts, UART, SPI, audio DMA, codec, ePWM1 and timer routines, command mask, CW ramps, APF control and samples, RX Contour reset and control, IF noise blanker setup and samples, RX cache, IF width selection, stage loading and CW/RTTY/DATA builds, frame dispatch, demodulator setup, AM envelopes, FM phase and AF, CTCSS reset and detection, CW zero-beat, SSB quadrature, TX processor and compression, EQ, CW carrier, TX AM, TX FM pre-emphasis, CTCSS and modulation, FFT and memory helpers, AF and RX cut initialization, RX Low-Cut control and samples, FIR steps, NCO math, gain math, RTS cosine, tangent, rounding and software division.

Optional private check: mise exec -- python -m tools.check_dsp_execution /path/to/AH065_V0205.bin
"""

import argparse
import concurrent.futures
import hashlib
import os
import re
import stat
import struct
import subprocess
import sys
import tempfile
import time
import tomllib
from pathlib import Path
from typing import NamedTuple

from ft891study import ghidraproject, localfiles, stock
from tools.dsp_af_cut_init_model import check_af_cut_init
from tools.dsp_agc_model import check_agc
from tools.dsp_apf_model import check_apf, check_apf_linked
from tools.dsp_apf_sample_model import check_apf_sample
from tools.dsp_audio_model import check_input, check_switch
from tools.dsp_baseband_model import check_baseband
from tools.dsp_cascade_model import check_cascades, check_live_band, coefficient_tables
from tools.dsp_ctcss_model import check_ctcss
from tools.dsp_cw_zerobeat_model import check_cw_zerobeat
from tools.dsp_dma_model import check_dma
from tools.dsp_fft_model import check_fft
from tools.dsp_filter_model import check_filters, check_runs
from tools.dsp_fir_model import check_fir_steps
from tools.dsp_gain_math_model import check_gain_math
from tools.dsp_meter_model import check_meters
from tools.dsp_mod_model import check_dispatch, check_mod_resets
from tools.dsp_nb_model import check_nb
from tools.dsp_notch_model import check_notches
from tools.dsp_output_model import check_audio_out
from tools.dsp_rts_cosine_model import check_rts_cosine
from tools.dsp_rts_tangent_model import check_rts_tangent
from tools.dsp_rx_am_model import check_rx_am
from tools.dsp_rx_contour_model import check_rx_contour
from tools.dsp_rx_demod_model import check_rx_demod_setup
from tools.dsp_rx_fm_af_model import check_rx_fm_af
from tools.dsp_rx_if_cw_data_model import check_rx_if_cw_data
from tools.dsp_rx_if_stages_model import check_rx_if_stages
from tools.dsp_rx_if_width_model import check_rx_if_width
from tools.dsp_rx_low_cut_model import check_rx_low_cut
from tools.dsp_rx_reset_model import check_rx_resets
from tools.dsp_rx_ssb_model import check_rx_ssb
from tools.dsp_soft_division_model import check_soft_division
from tools.dsp_spi_model import check_spi
from tools.dsp_transport import ExpectedReport, check_reports
from tools.dsp_tx_eq_model import check_tx_eq
from tools.dsp_tx_input_model import check_tx_inputs
from tools.dsp_tx_processor_model import check_tx_processor
from tools.dsp_voice_model import (
    check_erase,
    check_playback,
    check_recordings,
    check_tx_voice,
    check_voice,
)
from tools.dsp_wave_model import check_waves, cosine_table

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "tests" / "ghidra"
REPORT_CATALOG = ROOT / "data" / "dsp-reports.toml"
UART_WRITE_MASK_BYTES = 128
MODE_RECORD = struct.Struct("<12H")
MODE_BYTES = 2 * 90 * MODE_RECORD.size
RX_RECORD = struct.Struct("<i3H")
RX_BYTES = 2 * 32 * 33 * RX_RECORD.size


def model_mask(work):
    exe = work / "dsp-write-model"
    core = ROOT / "sim" / "core"
    subprocess.run(
        [
            os.environ.get("CC", "cc"),
            "-std=c99",
            "-I",
            core,
            core / "dsp_mock.c",
            SCRIPTS / "dsp_write_model.c",
            "-o",
            exe,
        ],
        check=True,
    )
    return subprocess.check_output([exe])


def compare_masks(actual, model):
    for mask in (actual, model):
        if len(mask) != UART_WRITE_MASK_BYTES or not set(mask) <= {0, 1}:
            raise ValueError("expected 128 binary write enables")
    differences = sum(a != b for a, b in zip(actual, model, strict=True))
    if differences:
        raise ValueError(f"{differences}/128 write enables differ")
    return sum(actual)


def check_rings(actual):
    """Check the complete UART0 control block and the byte written to IER."""
    fill = bytes([0x5A]) * 32
    # Shadow, TX head/tail/count/busy, TX data, RX head/tail/count, RX data, IER.
    record = struct.pack("<5H32s3H32sB", 1, 0, 0, 0, 0, fill, 0, 0, 0, fill, 1)
    if actual != record * 2:
        raise ValueError("unexpected UART0 ring state or incomplete probe result")


def check_receive(actual):
    """Drain one full ring at each starting position, then pop once more."""
    if len(actual) != RX_BYTES:
        raise ValueError("incomplete UART0 receive result")
    records = RX_RECORD.iter_unpack(actual)
    for _ in range(2):
        for start in range(32):
            for n in range(32):
                slot = (start + n) % 32
                value = (32 * start + slot) % 256
                if next(records) != (value, (slot + 1) % 32, start, 31 - n):
                    raise ValueError(
                        f"unexpected UART0 pop at start {start}, slot {slot}"
                    )
            if next(records) != (-1, start, start, 0):
                raise ValueError(f"unexpected empty UART0 pop at start {start}")


def reply_trial(start):
    """Expected TX RAM and ordered (port offset, byte) stores after each call."""
    ring = bytearray([0x5A]) * 32
    trial = bytearray()

    def snapshot(sent, queued, *stores):
        head = (start + sent) % 32
        tail = (head + queued) % 32
        trial.extend(
            struct.pack("<5H", 3 if queued else 1, head, tail, queued, bool(queued))
        )
        trial.extend(ring)
        trial.append(len(stores))
        trial.extend(stores)

    thr, ier = 0, 4
    ring[start] = 0x96
    snapshot(1, 0, ier, 3, thr, 0x96, ier, 1)  # Ready on the first push.
    ring[(start + 1) % 32] = 0x31
    snapshot(1, 1, ier, 3)  # Blocked: arm transmit interrupts.
    ring[(start + 2) % 32] = 0xE2
    snapshot(1, 2)  # Already busy: no immediate send, even when ready.
    snapshot(1, 2)  # Still blocked on the first drain.
    snapshot(2, 1, thr, 0x31)
    snapshot(3, 0, thr, 0xE2, ier, 1)
    return trial


def check_replies(actual):
    expected = b"".join(reply_trial(start) for start in range(32))
    if actual != expected * 2:
        raise ValueError(
            "unexpected UART0 reply queue, port writes or incomplete result"
        )


def timer_trial(seed, early):
    """Setup, ten countdown ticks and all sixteen watchdog input pairs."""
    timer, watch = 0x01F0C000, 0x11835E48
    status, mux = timer + 0x44, 0x01800104
    last_rx, last_tx, countdown, toggle = (watch + i for i in (4, 8, 12, 16))
    rx = tx = heartbeat = 0

    def read(address, value):
        return struct.pack("<II", address, value)

    def write(address, value):
        return struct.pack("<II", address | 1 << 31, value)

    def record(events, step):
        # Ready before the task is distinct from ready after its version poll.
        ready = step >= 10 or (early and step > 3)
        state = struct.pack("<5IH", 0, rx, tx, max(10 - step, 0), heartbeat, ready)
        if step <= 10:
            version = early and step == 3
            reply = (5, 2) if version else (0x32, 0) if ready else ()
            ports = b"".join(bytes((4, 3, 0, byte, 4, 1)) for byte in reply)
            state += struct.pack("<HB", ready or version, len(ports)) + ports
        return bytes([len(events)]) + events + state

    # Timer mode and period, event routing, interrupt and counter setup.
    tcr, tgcr = timer + 0x20, timer + 0x24
    reset = seed & ~0xF
    setup = (
        write(tcr, 0)
        + write(timer + 0x10, 0)
        + write(timer + 0x14, 0)
        + read(tgcr, seed)
        + write(tgcr, reset)
        + read(tgcr, reset)
        + write(tgcr, reset | 0x13)
        + write(timer + 0x18, 0x02000000)
        + write(timer + 0x1C, 0)
        + read(mux, 0x123456F8)
        + write(mux, 0x12345699)
        + read(status, seed)
        + write(status, seed | 1)
        + read(tcr, 0)
        + write(tcr, 0)
        + read(tcr, 0)
        + write(tcr, 0x80)
        + write(countdown, 10)
        + write(last_tx, 0)
        + write(toggle, 0)
        + write(last_rx, 0)
        + write(watch, 0)
    )
    yield record(setup, 0)
    acknowledge = (
        write(0x01800040, 1 << 25) + read(status, 0x50703) * 2 + write(status, 0x50703)
    )
    for step in range(1, 11):
        events = acknowledge + write(countdown, 10 - step)
        if step == 10:
            events += struct.pack("<IH", 0x1183220C | 1 << 31, 1)  # Ready halfword
        yield record(events, step)

    for case in range(16):
        stalled, pending = divmod(case, 4)
        heartbeat ^= 1
        gpio = 0x01E26090 if heartbeat else 0x01E26094
        events = acknowledge + write(toggle, heartbeat) + write(gpio, 1 << 24)
        errors = 0x40
        for bit in (2, 1):  # Channel 1 before 0, even if both stalled.
            if stalled & bit:
                events += read(0x01C02268, 0x80 | pending)
                if pending & bit:
                    events += write(0x01C02270, bit)
                events += write(0x01C02240, bit) + read(0x01C00308, errors)
                errors |= bit
                events += write(0x01C00308, errors)
            elif bit == 2:
                tx += 5
            else:
                rx += 3
            events += write(last_tx, tx) if bit == 2 else write(last_rx, rx)
        yield record(events, 11 + case)


def check_timers(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for early in (False, True):
            for step, expected in enumerate(timer_trial(seed, early)):
                end = offset + len(expected)
                if actual[offset:end] != expected:
                    raise ValueError(
                        f"unexpected INT4 result at step {step} (seed {seed}, early version: {early})"
                    )
                offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing INT4 data")


def interrupt_trial(change_default):
    """Ring block, slot 0x52, touched slot and ordered I/O at each boundary."""
    tx = bytearray([0x5A]) * 32
    rx = tx.copy()
    word = 0x0032  # DSP initializer, before any input from MAIN.
    start = received = consumed = queued = sent = 0

    def record(events, written=0xFF):
        busy = queued != sent
        return struct.pack(
            "<5H32s3H32sHBB",
            3 if busy else 1,
            (start + sent) % 32,
            (start + queued) % 32,
            queued - sent,
            busy,
            tx,
            (start + consumed) % 32,
            (start + received) % 32,
            received - consumed,
            rx,
            word,
            written,
            len(events),
        ) + bytes(events)

    # EVTCLR1 store (tag and word); UART byte offsets have bit 7 set for reads.
    clear = (0x40, 1 << 6, 0, 0, 0)
    rbr, iir, lsr, msr = 0x80, 0x88, 0x94, 0x98
    thr, ier = 0, 4
    for value in range(256):
        events = (*clear, iir, value)
        if not value & 1:
            cause = (value >> 1) & 7
            data = value ^ 0x5B
            if cause in (2, 6):
                events += (rbr, data)
                rx[received] = data
                received += 1
            elif cause in (0, 3):
                events += (msr if cause == 0 else lsr, data)
            events += (iir, 1)  # No further interrupt pending.
        yield record(events)
    rx[0] = 0x22  # Full: overwrite the head, but do not advance it or cap the count.
    received += 1
    yield record((*clear, iir, 4, rbr, 0x22, iir, 1))

    # Reset both rings, then wrap them together. Only the second trial
    # changes the initial slot so that the same store also changes its value.
    start = 31
    if change_default:
        word = 0xD00D
    rx = tx.copy()
    received = 5
    events = clear
    for index, (cause, byte) in enumerate(
        [(4, 0xF0), (0xCC, 0x52), (4, 0x32), (4, 0), (12, 0xD2)]
    ):
        rx[(start + index) % 32] = byte
        events += (iir, cause, rbr, byte)
    yield record((*events, iir, 1))
    for consumed, reply in enumerate(((5, 2), (), (), (6,), (0x32, 0)), 1):
        if consumed == 4:
            word = 0x0032
        for byte in reply:
            tx[(start + queued) % 32] = byte
            queued += 1
        yield record((ier, 3) if consumed == 1 else (), 0x52 if consumed == 4 else 0xFF)
    yield record((*clear, iir, 2, lsr, 0, iir, 1))  # Still blocked.
    for batch in ((5, 2), (6, 0x32, 0)):
        events = clear
        for byte in batch:
            events += (iir, 0xC2 if sent == 0 else 2, lsr, 0x20, thr, byte)
            sent += 1
        if sent == queued:
            events += (ier, 1, iir, 2)  # Extra TX cause must not read LSR or send.
        yield record((*events, iir, 1))


def check_interrupts(actual):
    offset = 0
    for changed in (False, True):
        for step, expected in enumerate(interrupt_trial(changed)):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected UART0 INT6 result at step {step} (changed default: {changed})"
                )
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing UART0 INT6 data")


def command_trial(mask, high_payloads):
    """Expected per-call snapshots. No expected data goes into the Ghidra run."""
    bank = [0x4100 + 0x101 * i for i in range(128)]
    dvs = [0] * 10
    ready = lo = hi = 0

    def record(state, op, reply=(), *, written=0xFF, meter=0):
        # A ready transmitter sets IER, writes THR, then restores IER per byte.
        ports = b"".join(bytes((4, 3, 0, byte, 4, 1)) for byte in reply)
        return (
            struct.pack(
                "<4B128HH10H3B",
                state,
                op,
                lo,
                hi,
                *bank,
                ready,
                *dvs,
                written,
                meter,
                len(ports),
            )
            + ports
        )

    for op in range(256):
        if op != 0xF0:
            yield record(0, op)
    ready = 1
    yield record(0, 0xF0, (5, 2))

    def write_poll(op, word, enabled):
        nonlocal lo, hi
        yield record(1, op)
        lo = word & 0xFF
        yield record(2, op)
        hi = word >> 8
        if enabled:
            bank[op] = word
        yield record(0, op, (6,), written=op if enabled else 0xFF)
        reply = (5, 2) if op == 0x70 else bank[op].to_bytes(2, "little")
        yield record(0, op | 0x80, reply, meter=op if op in (0x21, 0x25) else 0)

    for op in range(128):
        word = (0xF080 if high_payloads else 0x7F00) + op
        if op == 0x52 and not high_payloads:
            word = 0x0032
        yield from write_poll(op, word, mask[op])
    yield from write_poll(0x52, 0xAA55, False)
    yield from write_poll(0x49, 0x1234, True)

    for tx in (False, True):
        dvs = [0x12, 0, 0, 0, 0, 0, 0, 1, 16, 0x13]
        yield record(1, 0x52)
        dvs = [0] * 10
        if tx:
            dvs[1], dvs[6] = 0x12, 0x13
        yield record(1, 0x52, (0xC7, 0x10, 0xC7, 0x3F, 0xC7, 0x21, 0xC7, 0x42))
        yield record(1, 0x52)  # No duplicate on a second empty call.
        dvs[3], dvs[5] = 3, 4
        lo = 0x81
        yield record(2, 0x52)
        dvs[3] = dvs[5] = 0
        yield record(2, 0x52, (0xC7, 0x22, 0xC7, 0x43) if tx else ())
        hi = 0xF0
        bank[0x52] = 0xF081
        yield record(0, 0x52, (6,), written=0x52)
        yield record(0, 0x52)  # Bad parser state drops the incoming version poll.


def check_commands(actual, mask):
    offset = 0
    for high in (False, True):
        for call, expected in enumerate(command_trial(mask, high), 1):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected UART0 task result at call {call} (high payloads: {high})"
                )
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing UART0 task data")


def check_edges(actual):
    # Index, substep, linear gain, active, direction. Only the predictor's
    # initial conditions are under test here, not the generated samples.
    fields = struct.Struct("<HHfHH")
    down = fields.pack(0, 0, 0.0, 1, 1)
    up = b"".join(fields.pack(94, n, 1.0, 1, 0) for n in (2, 4, 6))
    if actual != (down + up) * 2:
        raise ValueError("unexpected CW edge state or incomplete probe result")


def check_modes(actual):
    """Require exactly the incoming cache entry to change, not the CW register."""
    # active mode, ten cached widths, preserved CW command
    if len(actual) != MODE_BYTES:
        raise ValueError("incomplete RX mode probe result")
    observed = MODE_RECORD.iter_unpack(actual)
    for saved in (11, 4):
        for old in range(10):
            for mode in range(10):
                if old == mode:
                    continue
                cache = [saved if i in (2, 7) else i % 3 for i in range(10)]
                cache[mode] = 999
                if next(observed) != (mode, *cache, saved):
                    raise ValueError(
                        f"unexpected RX cache or CW register on {old} -> {mode}"
                    )


PROBE_GROUPS = ("core", "rx", "io", "tx")

GROUP_OUTPUTS = {
    "core": (
        "rts-cosine",
        "spi",
        "fft",
    ),
    "rx": (
        "rx-demod-setup",
        "rx-am-envelope",
        "rx-fm-af",
        "rx-low-cut",
        "ctcss",
        "cw-zerobeat",
        "rx-if-width",
        "rx-if-stages",
        "rx-if-cw-data",
        "rx-resets",
        "notches",
        "nb-setup",
        "agc",
        "apf",
        "apf-linked",
        "apf-sample",
        "rx-contour",
        "soft-division",
        "rts-tangent",
    ),
    "io": (
        "af-cut-init",
        "fir-steps",
        "cascades",
        "live",
    ),
    "tx": (
        "baseband",
        "gain-math",
    ),
}


class CinitReportTable(NamedTuple):
    group: str
    address: int
    size: int


# These probe files contain only records. Prefix their decoded table in memory.
CINIT_REPORT_TABLES = {
    "ramps": CinitReportTable("core", 0x11831AA0, 396),
    "tx-processor": CinitReportTable("tx", 0x11832BA8, 202),
    "tx-eq": CinitReportTable("tx", 0x118327D0, 324),
    "tx-input": CinitReportTable("tx", 0x11831AA0, 396),
}


class CatalogReport(NamedTuple):
    group: str
    route: str
    expected: ExpectedReport


RX_SSB_FRAME_PREFIX = "rx-ssb-"
RX_SSB_TABLE_LABEL = "rx-ssb-quadrature"
RX_SSB_CINIT_TABLES = (
    (0x118331A8, 16),
    (0x118331B8, 16),
    (0x11833268, 48),
    (0x11833298, 32),
)
RX_SSB_ORDINAL = struct.Struct("<I")
# Independent of the catalog and report inventory: the legacy replay needs all
# 52 windows in producer order, including the byte-identical slot pairs.
RX_SSB_REPORTS = tuple(
    CatalogReport(
        "rx",
        "check",
        ExpectedReport(
            f"{RX_SSB_FRAME_PREFIX}{seed:08x}-{slot:04x}-{start:02d}-{end:02d}",
            size,
            {"syntheticWindows": 0, "stockWindows": end - start},
        ),
    )
    for seed in (0, 0x5A5A5A5A)
    for slot in (0x0032, 0xAB57)
    for start, end, size in ((0, 8, 706440), (8, 13, 441851))
)


def require_rx_ssb_catalog(catalog, selected_groups):
    frames = tuple(
        row for row in catalog if row.expected.source.startswith(RX_SSB_FRAME_PREFIX)
    )
    if "rx" not in selected_groups and not frames:
        return
    if frames != RX_SSB_REPORTS or any(
        tuple(row.expected.counts) != ("syntheticWindows", "stockWindows")
        for row in frames
    ):
        raise RuntimeError("Invalid RX SSB report catalog")


def load_report_catalog():
    legacy = {
        source: group for group, names in GROUP_OUTPUTS.items() for source in names
    }
    try:
        with REPORT_CATALOG.open("rb") as stream:
            rows = tomllib.load(stream)
        reports = []
        for source, row in rows.items():
            if (
                not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", source)
                or not isinstance(row, dict)
                or row.keys() != {"group", "route", "bytes", "counts"}
            ):
                raise ValueError
            group, route, size, counts = (
                row[key] for key in ("group", "route", "bytes", "counts")
            )
            reference = CINIT_REPORT_TABLES.get(source)
            prefix_size = reference.size if reference else 0
            if source == "commands":
                prefix_size = UART_WRITE_MASK_BYTES
            if (
                group not in PROBE_GROUPS
                or route not in ("check", "shadow")
                or (route == "check" and source in legacy)
                or (route == "shadow" and legacy.get(source) != group)
                or (reference is not None and group != reference.group)
                or type(size) is not int
                or not prefix_size < size <= 1024 * 1024
                or not isinstance(counts, dict)
                or any(
                    not re.fullmatch(r"[a-z][a-zA-Z0-9]*", key)
                    or type(value) is not int
                    or not 0 <= value < 2**53
                    for key, value in counts.items()
                )
            ):
                raise ValueError
            reports.append(
                CatalogReport(group, route, ExpectedReport(source, size, counts))
            )
        return reports
    except OSError, ValueError:
        raise RuntimeError("Invalid DSP report catalog") from None


def require_report_inventory(work, expected):
    # Keep project and log files outside the report directory.
    try:
        if not stat.S_ISDIR(work.lstat().st_mode):
            raise RuntimeError("Invalid DSP report directory")
        outputs = {path.name: path.lstat() for path in work.iterdir()}
    except OSError:
        raise RuntimeError("Could not inspect DSP report inventory") from None
    if expected - outputs.keys():
        raise RuntimeError(
            "Ghidra did not complete the isolated DSP schedule (missing report)"
        )
    if outputs.keys() - expected:
        raise RuntimeError("Unexpected DSP report output")
    if any(
        not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
        for info in outputs.values()
    ):
        raise RuntimeError("Invalid DSP report file")


def read_catalog_report(path, size):
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size:
        raise RuntimeError("Unexpected DSP report size")
    return data


def check_tx_ssb_coefficients(report, tables):
    """Compare the report prefix with the independently decoded .cinit payloads."""
    if report[:108] != tables.get(0x11832A38) or report[108:180] != tables.get(
        0x11832AA8
    ):
        raise ValueError("TX SSB coefficients do not match decoded tables")


def check_tx_fm_subtone_tables(report, decoded, tables):
    """Check the prefix against the decoded .cinit records and verified image."""
    coefficients = bytearray()
    for address, size in (
        (0x118331C8, 12),
        (0x118331D8, 8),
        (0x118331E8, 12),
        (0x118331F8, 8),
    ):
        payload = tables.get(address, b"")
        if len(payload) != size:
            raise ValueError("missing or malformed TX FM pre-emphasis coefficients")
        coefficients.extend(payload)
    start = 0x1181E894 - 0x11800000
    lookup = decoded[start : start + 200]
    if len(lookup) != 200:
        raise ValueError("short TX FM subtone table")
    if report[:40] != coefficients or report[40:240] != lookup:
        raise ValueError("TX FM subtone tables do not match the decoded image")


def require_cinit_table(tables, source, address, size):
    payload = tables.get(address, b"")
    if len(payload) != size:
        raise ValueError(f"missing or malformed {source} .cinit table")
    return payload


def rx_ssb_records(reports, tables):
    """Strip checked frame prefixes and recover the unchanged Python report."""
    coefficients = b"".join(
        require_cinit_table(tables, RX_SSB_TABLE_LABEL, address, size)
        for address, size in RX_SSB_CINIT_TABLES
    )
    offset = RX_SSB_ORDINAL.size
    prefix_size = offset + len(coefficients)
    records = []
    for ordinal, row in enumerate(RX_SSB_REPORTS):
        source = row.expected.source
        frame = reports[source]
        if frame[:offset] != RX_SSB_ORDINAL.pack(ordinal):
            raise ValueError(f"{source} has an unexpected RX SSB frame ordinal")
        if frame[offset:prefix_size] != coefficients:
            raise ValueError(
                f"{source} RX SSB coefficients do not match decoded tables"
            )
        records.append(frame[prefix_size:])
    return b"".join(records)


def print_qualification_table_fingerprints(tables, selected):
    """Emit only the .cinit digests used as TypeScript qualification evidence."""
    evidence = []
    seen = set()
    for group, source, address, size in (
        *(
            (ref.group, source, ref.address, ref.size)
            for source, ref in CINIT_REPORT_TABLES.items()
        ),
        *(
            ("rx", RX_SSB_TABLE_LABEL, address, size)
            for address, size in RX_SSB_CINIT_TABLES
        ),
    ):
        if group not in selected or (address, size) in seen:
            continue
        payload = require_cinit_table(tables, source, address, size)
        seen.add((address, size))
        evidence.append(
            f"DSP 02-05 .cinit {source} {address:#010x} ({size} bytes) "
            f"SHA-256: {hashlib.sha256(payload).hexdigest()}"
        )
    for line in evidence:
        print(line)


def parse_jobs(raw):
    """Parse ``--jobs`` (positive integer or ``auto``; default 1)."""
    if raw is None:
        return 1
    if isinstance(raw, int):
        if isinstance(raw, bool) or raw < 1:
            raise ValueError(
                f"--jobs must be a positive integer or 'auto', got {raw!r}"
            )
        return raw
    text = str(raw).strip().lower()
    if not text:
        return 1
    if text == "auto":
        return max(1, os.cpu_count() or 1)
    try:
        value = int(text)
    except ValueError as exc:
        raise ValueError(
            f"--jobs must be a positive integer or 'auto', got {raw!r}"
        ) from exc
    if value < 1:
        raise ValueError(f"--jobs must be >= 1, got {raw!r}")
    return value


def parse_groups(raw):
    """Parse ``--groups`` (``all`` or comma-separated subset of PROBE_GROUPS)."""
    if raw is None:
        return PROBE_GROUPS
    if isinstance(raw, (list, tuple, set, frozenset)):
        tokens = [str(item).strip().lower() for item in raw]
    else:
        text = str(raw).strip().lower()
        if not text or text == "all":
            return PROBE_GROUPS
        tokens = [part.strip() for part in text.split(",")]
    if not tokens or any(not tok for tok in tokens):
        raise ValueError(
            f"--groups must be 'all' or a comma-separated list from {PROBE_GROUPS}, got {raw!r}"
        )
    unknown = [tok for tok in tokens if tok not in GROUP_OUTPUTS]
    if unknown:
        raise ValueError(
            f"unknown --groups value(s) {unknown!r}; expected subset of {PROBE_GROUPS}"
        )
    wanted = set(tokens)
    return tuple(group for group in PROBE_GROUPS if group in wanted)


def check(image, *, full_spi=False, jobs=1, groups="all", check_ts_shadow=False):
    jobs = parse_jobs(jobs)
    selected_groups = parse_groups(groups)
    catalog = load_report_catalog()
    require_rx_ssb_catalog(catalog, selected_groups)
    catalog = [
        report
        for report in catalog
        if report.group in selected_groups
        and (report.route == "check" or check_ts_shadow)
    ]
    image = image.resolve(strict=True)
    # The script also verifies the BinaryLoader digest against these checked bytes.
    decoded = stock.read_decoded(image, "DSP")
    digest = hashlib.sha256(decoded).hexdigest()
    temp = localfiles.private_parent(Path(tempfile.gettempdir()))
    with tempfile.TemporaryDirectory(prefix="ft891-dsp-", dir=temp) as tmp:
        workspace = Path(tmp)
        work = workspace / "reports"
        work.mkdir(mode=0o700)
        result = work / "result"
        commands = work / "commands"
        interrupts = work / "interrupts"
        rts_cosine = work / "rts-cosine"
        rx_demod_setup = work / "rx-demod-setup"
        rx_am = work / "rx-am-envelope"
        rx_fm_af = work / "rx-fm-af"
        rx_low_cut = work / "rx-low-cut"
        ctcss = work / "ctcss"
        cw_zerobeat = work / "cw-zerobeat"
        timers = work / "timers"
        meters = work / "meters"
        spi = work / "spi"
        # The catalog validates codec, mcasp and startup; Java still writes
        # them via args[8], args[9] and args[11], respectively.
        codec = work / "codec"
        mcasp = work / "mcasp"
        dma = work / "dma"
        startup = work / "startup"
        blocks = work / "blocks"
        # Java writes raw records for the table-prefixed reports; the catalog
        # pins their framed sizes and the runner adds the decoded tables.
        ramps = work / "ramps"
        fft = work / "fft"
        switches = work / "switches"
        filters = work / "filters"
        af_cut_init = work / "af-cut-init"
        fir_steps = work / "fir-steps"
        runs = work / "runs"
        cascades = work / "cascades"
        live = work / "live"
        mod_resets = work / "mod-resets"
        dispatch = work / "mod-dispatch"
        baseband = work / "baseband"
        tx_input = work / "tx-input"
        audio_out = work / "audio-out"
        voice = work / "voice"
        rx_if_width = work / "rx-if-width"
        rx_if_stages = work / "rx-if-stages"
        rx_if_cw_data = work / "rx-if-cw-data"
        rx_resets = work / "rx-resets"
        # Both validators use the catalog's bounded read; Java still writes args[26].
        erases = work / "erases"
        recordings = work / "recordings"
        playback = work / "playback"
        notches = work / "notches"
        nb_setup = work / "nb-setup"
        # The catalog validates these three reports; Java still writes them
        # via args[30], args[31] and args[32], respectively.
        epwm = work / "epwm"
        epwm_output = work / "epwm-output"
        epwm_timebase = work / "epwm-timebase"
        agc = work / "agc"
        tx_voice = work / "tx-voice"
        tx_processor = work / "tx-processor"
        tx_eq = work / "tx-eq"
        gain_math = work / "gain-math"
        # The catalog validates this report; Java still writes it via args[38].
        tx_compression = work / "tx-compression"
        apf = work / "apf"
        apf_linked = work / "apf-linked"
        apf_sample = work / "apf-sample"
        rx_contour = work / "rx-contour"
        soft_division = work / "soft-division"
        rts_tangent = work / "rts-tangent"
        settings = ghidraproject.settings_for("DSP", "02-05")
        headless = ghidraproject.headless()
        script_args = [
            digest,
            result,
            commands,
            interrupts,
            timers,
            meters,
            spi,
            str(full_spi).lower(),
            codec,
            mcasp,
            dma,
            startup,
            blocks,
            ramps,
            switches,
            filters,
            runs,
            cascades,
            live,
            mod_resets,
            dispatch,
            baseband,
            tx_input,
            audio_out,
            voice,
            rx_resets,
            erases,
            recordings,
            playback,
            notches,
            epwm,
            epwm_output,
            epwm_timebase,
            agc,
            tx_voice,
            tx_processor,
            tx_eq,
            gain_math,
            tx_compression,
            apf,
            soft_division,
        ]

        def run_group(group_arg):
            if group_arg == "all":
                proj_dir = workspace
                xdg_dir = workspace
                proj_name = "DspProbe"
            else:
                safe = group_arg.replace(",", "-")
                proj_dir = workspace / f"ghidra-{safe}"
                xdg_dir = workspace / f"xdg-{safe}"
                proj_dir.mkdir(mode=0o700)
                xdg_dir.mkdir(mode=0o700)
                proj_name = f"DspProbe-{safe}"
            env = {
                **os.environ,
                "XDG_CONFIG_HOME": str(xdg_dir),
                "XDG_CACHE_HOME": str(xdg_dir),
            }
            t0 = time.monotonic()
            # Keep any firmware-derived diagnostics private. No auto-analysis or
            # saved project is needed for an isolated packet schedule.
            subprocess.run(
                [
                    headless,
                    proj_dir,
                    proj_name,
                    "-import",
                    image,
                    "-loader",
                    "BinaryLoader",
                    "-loader-baseAddr",
                    hex(settings.image_base),
                    "-processor",
                    settings.language,
                    "-noanalysis",
                    "-log",
                    proj_dir / "headless.log",
                    "-scriptlog",
                    proj_dir / "script.log",
                    "-scriptPath",
                    SCRIPTS,
                    "-postScript",
                    "C674xProbe.java",
                    *script_args,
                    group_arg,
                    "-deleteProject",
                ],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.STDOUT,
                timeout=3600 if full_spi else 1200,
                check=True,
            )
            return group_arg, time.monotonic() - t0

        if jobs > 1 and len(selected_groups) > 1:
            workers = min(jobs, len(selected_groups))
            t_all = time.monotonic()
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                for grp, elapsed in pool.map(run_group, selected_groups):
                    print(
                        f"[dsp-probe] group={grp} elapsed={elapsed:.1f}s",
                        file=sys.stderr,
                        flush=True,
                    )
            print(
                f"[dsp-probe] {len(selected_groups)} groups finished in {time.monotonic() - t_all:.1f}s ({workers} workers)",
                file=sys.stderr,
                flush=True,
            )
        else:
            arg = (
                "all" if selected_groups == PROBE_GROUPS else ",".join(selected_groups)
            )
            grp, elapsed = run_group(arg)
            if arg != "all":
                print(
                    f"[dsp-probe] group={grp} elapsed={elapsed:.1f}s",
                    file=sys.stderr,
                    flush=True,
                )
        # Headless may return zero after a script exception.
        all_outputs = {
            path.name: path
            for path in (
                rts_cosine,
                rx_demod_setup,
                rx_am,
                rx_fm_af,
                rx_low_cut,
                ctcss,
                cw_zerobeat,
                spi,
                fft,
                af_cut_init,
                fir_steps,
                cascades,
                live,
                baseband,
                rx_if_width,
                rx_if_stages,
                rx_if_cw_data,
                rx_resets,
                notches,
                nb_setup,
                agc,
                gain_math,
                apf,
                apf_linked,
                apf_sample,
                rx_contour,
                soft_division,
                rts_tangent,
            )
        }
        all_group_names = {
            name for group in PROBE_GROUPS for name in GROUP_OUTPUTS[group]
        }
        if set(all_outputs) != all_group_names:
            raise RuntimeError("GROUP_OUTPUTS does not match expected DSP outputs")
        require_report_inventory(
            work,
            {name for group in selected_groups for name in GROUP_OUTPUTS[group]}
            | {report.expected.source for report in catalog},
        )

        selected = set(selected_groups)
        tables = coefficient_tables(decoded)
        reports = {}

        if "core" in selected:
            check_rts_cosine(rts_cosine.read_bytes(), tables)
            check_spi(spi.read_bytes(), full=full_spi)
            check_fft(fft.read_bytes(), decoded)

        if "rx" in selected:
            check_rx_demod_setup(rx_demod_setup.read_bytes())
            check_rx_am(rx_am.read_bytes())
            check_rx_fm_af(rx_fm_af.read_bytes(), tables)
            check_rx_low_cut(rx_low_cut.read_bytes(), tables)
            check_ctcss(ctcss.read_bytes(), decoded)
            check_cw_zerobeat(cw_zerobeat.read_bytes(), decoded, tables)
            check_rx_if_width(rx_if_width.read_bytes(), tables)
            check_rx_if_stages(rx_if_stages.read_bytes(), tables)
            check_rx_if_cw_data(rx_if_cw_data.read_bytes(), tables)
            check_rx_resets(rx_resets.read_bytes())
            check_apf(apf.read_bytes())
            check_apf_linked(apf_linked.read_bytes(), tables)
            check_apf_sample(apf_sample.read_bytes(), tables)
            check_rx_contour(rx_contour.read_bytes())
            check_soft_division(soft_division.read_bytes(), tables)
            check_rts_tangent(rts_tangent.read_bytes(), tables)
            check_notches(notches.read_bytes())
            check_nb(nb_setup.read_bytes(), decoded)
            check_agc(agc.read_bytes())

        if "io" in selected:
            check_af_cut_init(af_cut_init.read_bytes())
            check_fir_steps(fir_steps.read_bytes(), tables)
            check_cascades(cascades.read_bytes(), tables)
            check_live_band(live.read_bytes(), tables)

        if "tx" in selected:
            check_baseband(baseband.read_bytes(), tables)
            gain_data = gain_math.read_bytes()
            check_gain_math(gain_data)
            if check_ts_shadow:
                reports[gain_math.name] = gain_data

        for report in catalog:
            if report.route != "check":
                continue
            source, framed_size, _ = report.expected
            reference = CINIT_REPORT_TABLES.get(source)
            if reference is None:
                file_size = framed_size
                if source == "commands":
                    file_size -= UART_WRITE_MASK_BYTES
                reports[source] = read_catalog_report(work / source, file_size)
                continue
            table = require_cinit_table(
                tables, source, reference.address, reference.size
            )
            file_size = framed_size - reference.size
            raw = read_catalog_report(work / source, file_size)
            if source == "ramps":
                check_waves(raw, struct.unpack("<99f", table))
            elif source == "tx-processor":
                check_tx_processor(raw, tables)
            elif source == "tx-eq":
                check_tx_eq(raw, tables)
            elif source == "tx-input":
                check_tx_inputs(raw, cosine_table(decoded))
            reports[source] = table + raw

        if "rx" in selected:
            check_rx_ssb(rx_ssb_records(reports, tables), tables)

        enabled = None
        write_mask = None
        if "result" in reports:
            data = reports["result"]
            # Write enables, two ring records, eight key records, mode trials, RX and TX.
            write_mask = data[:UART_WRITE_MASK_BYTES]
            rings_end = UART_WRITE_MASK_BYTES + 2 * 81
            edges_end = rings_end + 8 * 12
            check_rings(data[UART_WRITE_MASK_BYTES:rings_end])
            check_edges(data[rings_end:edges_end])
            modes_end = edges_end + MODE_BYTES
            check_modes(data[edges_end:modes_end])
            rx_end = modes_end + RX_BYTES
            check_receive(data[modes_end:rx_end])
            check_replies(data[rx_end:])
            enabled = compare_masks(write_mask, model_mask(workspace))
        if "commands" in reports:
            if write_mask is None:
                raise RuntimeError("UART0 write-enable mask unavailable")
            raw = reports["commands"]
            check_commands(raw, write_mask)
            reports["commands"] = write_mask + raw
        if "interrupts" in reports:
            check_interrupts(reports["interrupts"])
        if "recordings" in reports:
            check_recordings(reports["recordings"])
        if "playback" in reports:
            check_playback(reports["playback"])
        if "tx-voice" in reports:
            check_tx_voice(reports["tx-voice"])
        if "erases" in reports:
            check_erase(reports["erases"])
        if "timers" in reports:
            check_timers(reports["timers"])
        if "filters" in reports:
            check_filters(reports["filters"])
        if "runs" in reports:
            check_runs(reports["runs"])
        if "voice" in reports:
            check_voice(reports["voice"])
        for source, validate in (
            ("meters", check_meters),
            ("blocks", check_input),
            ("switches", check_switch),
            ("mod-resets", check_mod_resets),
            ("mod-dispatch", check_dispatch),
            ("dma", check_dma),
            ("audio-out", check_audio_out),
        ):
            if source in reports:
                validate(reports[source])
        if "tx-ssb" in reports:
            check_tx_ssb_coefficients(reports["tx-ssb"], tables)
        if "tx-fm-subtone" in reports:
            check_tx_fm_subtone_tables(reports["tx-fm-subtone"], decoded, tables)
        # Even if the pilot's catalog row is lost, its selected bytes must not
        # disappear silently: the transport requires identical name inventories.
        if catalog or reports:
            check_reports([report.expected for report in catalog], reports)
        print_qualification_table_fingerprints(tables, selected)
        if check_ts_shadow and "tx" in selected:
            print(
                "DSP gain-math shadow: same report passed legacy Python and restricted TypeScript"
            )
        return enabled


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("decoded_image", type=Path)
    cli.add_argument(
        "--full-spi",
        action="store_true",
        help="run both 10,001-sample phases without advancing the counter (several minutes)",
    )
    cli.add_argument(
        "-j",
        "--jobs",
        default="1",
        help="parallel Ghidra probe groups (positive integer or 'auto', default: 1)",
    )
    cli.add_argument(
        "--groups",
        default="all",
        help="comma-separated probe groups to run (core,rx,io,tx or 'all', default: all)",
    )
    cli.add_argument(
        "--check-ts-shadow",
        action="store_true",
        help="also require TypeScript shadow validation for the selected probe groups (stock CI pilot)",
    )
    args = cli.parse_args()
    try:
        selected = set(parse_groups(args.groups))
        enabled = check(
            args.decoded_image,
            full_spi=args.full_spi,
            jobs=args.jobs,
            groups=args.groups,
            check_ts_shadow=args.check_ts_shadow,
        )
    except OSError, subprocess.SubprocessError:
        # Exception text can contain private paths and the complete headless argv.
        cli.error("DSP probe file access or subprocess failed")
    except (ValueError, RuntimeError) as error:
        cli.error(str(error))
    if "core" in selected:
        print(f"DSP 02-05 0x1180ef84: 128/128 write enables match ({enabled} enabled)")
        print(
            "DSP 02-05 0x1180eb20: link gate, 128 writes and polls, mask controls and notifications match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11815d84: isolated ISTP, IER, IFR and CSR results match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11817200/0x1180f1e0: UART0 setup, supplied PSC polls, INT6 routing and port aliases match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11815000: caller GIE writes and links match (8 startup windows, 2 changed callbacks)"
        )
        print(
            "DSP 02-05 0x11802000: all 16 ISTP first transfers and stack saves/restores match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11816f80/0x11816e80/0x118173c0: 120 direct splits and 240 linked "
            "rounding and truncation calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11813960: 128 finite cosine calls, including 84 linked "
            "truncations and splits, match (2 seeds)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x11804a84/0x11813440/0x11813460: 256 frame gates and 224 RX dispatch prefixes match "
            "(2 seeds, paired slot 0x52 values)"
        )
        print(
            "DSP 02-05 0x11815600/0x118101a0/0x11815760: 64 linked and 40 isolated RX demod setups match "
            "(2 seeds, paired slot 0x52 values)"
        )
        print(
            "DSP 02-05 0x1181562c/0x11816d60: 20 AM blocks, 1920 fast roots and DC steps, "
            "save/restore and 2 isolated pops match (2 seeds, paired slot 0x52 values on AM)"
        )
        print(
            "DSP 02-05 0x11815784: 52 SSB-path blocks and 208 linked biquads match "
            "(4 phases, 2 seeds, paired slot 0x52 values)"
        )
        print(
            "DSP 02-05 0x11814620/0x11810488: 120 isolated and 68 linked phase calls match "
            "(24 four-pair FM windows, supplied I/Q, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11810510/0x1180ffa0: 11 FM AF blocks, 87 linked 48-word sections, "
            "9 returns and 2 stops at CTCSS detector entry match"
        )
        print(
            "DSP 02-05 0x11810b00/0x11810d38: 22 RX Low-Cut blocks, 11 coefficient recalculations, "
            "24 linked biquads and 7 final bypass copies match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180fc40/0x1180fca4: 2 CTCSS resets, 2 linked FFTs and 11 supplied spectra "
            "match (separate peak schedule, no tap caller)"
        )
        print(
            "DSP 02-05 0x1180e520/0x1180e560: 2 CW zero-beat resets, 4 blocks (24 linked biquads, "
            "2 linked 512-point FFTs) and 11 supplied spectra match"
        )
    if "core" in selected:
        print(
            "DSP 02-05 0x11814258/0x11814200: 2 linked and 1 isolated PLL setup, 12 delay returns match (supplied status)"
        )
        print(
            "DSP 02-05 0x1180f454: 256 IIR inputs, full RX, 0x52 default/store and queued replies match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11812d68/0x11812ae0: Timer2 setup, link gate and 16 watchdog cases match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118080a8/0x11809f80: 301 S-meter and COMP polls match per seed (supplied log10, 2 seeds)"
        )
    if "tx" in selected:
        print(
            "DSP 02-05 0x11813824/0x11813874: ePWM1 A/B compares match "
            "(1,536 helper calls, 56 duty calls, 8 startup and 128 AGC tail windows)"
        )
        print(
            "DSP 02-05 0x11814f68: ePWM1 output setup matches "
            "(352 helper calls and 8 startup windows, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11814ea0: ePWM1 time base matches "
            "(984 helper calls and 8 startup windows, 2 seeds)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x11811e6c/0x11811d60/0x11811e8c: 12 RX Contour resets, 64 updates and 32 runner "
            "windows match (46 inert coefficient returns, 12 bypasses and 20 stops before the biquad)"
        )
        print(
            "DSP 02-05 0x11808ba0/0x11808a34/0x11808308: IF noise blanker setup and command caches match "
            "(4 history resets, 6 initializations, 104 updates, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11808860/0x11808500: IF noise blanker routing, delay and sample decisions match "
            "(22 runner calls, 2 bypasses, 20 linked 32-sample blocks)"
        )
        print(
            "DSP 02-05 0x11808194/0x11807884/0x11807a48: RX AGC init, reset and command caches match "
            "(4 initializations, 8 resets, 36 update prefixes, supplied power results, 2 seeds)"
        )
    if "core" in selected:
        mode = "continuous" if args.full_spi else "seeded counters"
        print(
            f"DSP 02-05 0x1181306c/0x11812e20: SPI1 setup, INT7, both sample phases and meter gate match ({mode}, 2 seeds)"
        )
    if "io" in selected:
        print(
            "DSP 02-05 0x11812a0c: CS4270 control, seven frames and 19,780 delay increments match (2 seeds + control)"
        )
        print(
            "DSP 02-05 0x1180f810/0x1180f6c0: McASP0 reset and 256 INT8 status pairs match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180f868/0x11803b98: six EDMA sets and 363 INT5 prefixes match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180f9c0: McASP0 format, DMA enables and both XSTAT waits match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11803d24: key edges, mute and IF input match over 162 INT5 blocks (2 seeds)"
        )
    if "core" in selected:
        print(
            "DSP 02-05 0x1180c240: CW setup, stable ramps and shape changes match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11816200/0x11816ac0/0x11817040: 12 radix-2 passes, 13 permutations "
            "and 2 buffer clears match (isolated calls, including 512 and 1024 points)"
        )
        print(
            "DSP 02-05 0x11816780/0x11816c20: 96 fills and 86 byte copies match (isolated calls)"
        )
        print(
            "DSP 02-05 0x11817180: 20 aligned word-copy data paths match "
            "(return delayed two cycles, counts of at least 16 bytes)"
        )
    if "io" in selected:
        print(
            "DSP 02-05 0x11803a80: TX/RX switch dispatch and input mute match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180b840/0x11813450: baseband reset and RX dirty flag match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11815b80: TX reset and SSB/CW oscillator setup match (15 shifts, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11815b94: TX modulator dispatch and setup match (784 calls per seed, 2 seeds)"
        )
    if "tx" in selected:
        print(
            "DSP 02-05 0x1180b8b0: TX baseband 32-to-4 filtering and calls match (10 modes, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11803d24: INT5 TX input, fade and dispatch match (54 blocks per seed, 2 seeds)"
        )
        print(
            "DSP 02-05 0x118042e4: DMA output, bank handoff and DVS repeats match (416 blocks)"
        )
        print(
            "DSP 02-05 0x1180a804: DVS commands, states and UART notifications match "
            "(3,124 parses, 404 INT5 blocks)"
        )
        print(
            "DSP 02-05 0x1180ac34: DVS erase requests and notifications match "
            "(2,560 calls with supplied poll results)"
        )
        print(
            "DSP 02-05 0x1180ab28 and 0x1180aa78: DVS staging and stop replies match "
            "(832 four-sample blocks, 192 final transfers)"
        )
        print(
            "DSP 02-05 0x1180a044/0x11809e00 and 0x1180a544/0x1180a3ac: TX processor setup, "
            "cache and both compression boundaries match (2 seeds, supplied power and division)"
        )
        print(
            "DSP 02-05 0x118111c4/0x118110b0/0x11810f60/0x118112c4: TX EQ reset, cache, "
            "coefficients and in-place sections match (2 seeds, supplied division and cosine)"
        )
        print(
            "DSP 02-05 0x118147e0/0x118148b0/0x11815ef4/0x11815dc0: 120 NCO steps, "
            "108 linked and 184 isolated fast sine/cosine calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11816470: 24 CW carrier blocks, 18 linked initializations, "
            "768 oscillator steps and 576 fast cosine calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11814980: TX AM routing, DC and cosine steps and five sections match (4 blocks)"
        )
        print(
            "DSP 02-05 0x11812058/0x11816014: TX FM pre-emphasis and CTCSS match "
            "(62 four-word blocks, 224 cosine steps, 124 biquad calls)"
        )
        print(
            "DSP 02-05 0x118120cc: 8 TX FM blocks, 4 deviation updates, 256 oscillator steps "
            "and 249 fast cosine calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118123e0: TX SSB shift, quadrature mix, nine sections and output clamp match (10 blocks)"
        )
        print(
            "DSP 02-05 0x11814cc0/0x118166a0/0x11816100: 88 square roots with linked helpers, "
            "88 splits and 1,056 scales match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180a0c4/0x11816fe0: 40 compression windows with 160 linked roots, "
            "84 linked and 96 direct divisions match (2 seeds)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x118061a4/0x11805c60/0x11806570/0x1180692c: 64 CW APF windows, "
            "70 FIR setups and 72 linked divisions match (2 seeds, supplied tangent)"
        )
        print(
            "DSP 02-05 0x11805c60/0x11813fe0: 48 CW APF updates, 30 linked tangents and "
            "120 coefficient divisions match (2 seeds, split schedules)"
        )
        print(
            "DSP 02-05 0x118062d4/0x11813dc0: 34 APF sample steps, 32 direct and 102 linked sine calls, "
            "90 FIR steps with signed remainder match (2 seeds, synthetic filters)"
        )
        print(
            "DSP 02-05 0x11810660/0x118170c0/0x11816b80: 78 software divisions, "
            "36 direct NaN checks and 20 direct high products match (2 seeds, split schedules)"
        )
        print(
            "DSP 02-05 0x11813fe0/0x118141e0: 160 finite tangent calls and shared returns match "
            "(linked truncation, split and software division, 2 seeds)"
        )
    if "tx" in selected:
        print(
            "DSP 02-05 0x1180ad50 and 0x1180ad00: DVS TX conversion and dispatch match "
            "(66 calls, 264 conversions, stages 0–4 and invalid stage 5)"
        )
        print(
            "DSP 02-05 0x1180ae68: DVS playback matches with checked branch targets "
            "(712 calls including 10 AF windows, 1,576 output samples)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x11807240, 0x1180b694 and 0x1180ca2c: notch resets match "
            "(120 calls, IF updates return immediately); 0x1180afc4: 1,200 IF update windows match"
        )
        print(
            "DSP 02-05 0x11802698/0x11802718/0x11802798/0x11802c68: 320 RX IF width selections "
            "match (2 seeds; SSB builder and FM stage loader return immediately)"
        )
        print(
            "DSP 02-05 0x118024d0/0x11802320: 116 SSB builds with linked stage loads and "
            "32 direct loads match (2 seeds, supplied widths, pointers and shifts)"
        )
        print(
            "DSP 02-05 0x118028a0: 364 CW/RTTY/DATA RX IF switch-arm windows match "
            "(304 linked builds, 48 cache hits, 12 bypasses, 2 seeds, stop before sample processing)"
        )
        print(
            "DSP 02-05 0x11803a0c and 0x1180e500: RX IF and scope resets match (24 calls)"
        )
    if "io" in selected:
        print(
            "DSP 02-05 0x11813164: TX passband setup and three AF resets match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118119a0/0x11811588/0x11810cf8: boot AF chain and RX high/low cut "
            "initializers match (12 isolated calls, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11814b50/0x11814c10/0x11816a00: stride-two and full FIR steps, "
            "wrap and signed remainder match (68 steps, 18 isolated remainders, 2 seeds)"
        )
        print(
            "DSP 02-05 0x118132cc: TX passband dispatch and cache match (410 calls per seed, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11813200: four-sample TX cascades and section histories match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118132cc: UART-driven TX filter changes match (two 11-block trials)"
        )
    if "core" in selected:
        print("DSP 02-05 0x1180f254: UART0 rings and interrupt enable match (2 seeds)")
        print("DSP 02-05 0x1180f3f4: 1,056 UART0 pops match per seed (2 seeds)")
        print(
            "DSP 02-05 0x1180f2e0/0x1180f100: UART0 reply order matches at 32 positions (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180c1d0/0x1180c208: 4/4 key edges match (2 seeds, 5 fields)"
        )
        print(
            "DSP 02-05 0x11802f04: 90/90 RX mode changes invalidate only the incoming cache slot (2 seeds)"
        )


if __name__ == "__main__":
    main()
