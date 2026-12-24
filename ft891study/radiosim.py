"""Python bindings and runtime helpers for the clean-room C99 FT-891 simulator."""

from __future__ import annotations

import ctypes
import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import tomllib
from dataclasses import dataclass
from enum import IntEnum
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

REPO_ROOT = Path(__file__).resolve().parents[1]
SIM_CORE_DIR = REPO_ROOT / "sim" / "core"

SIM_CORE_SOURCES = (
    "h8sx.c",
    "fram.c",
    "dsp_mock.c",
    "c674x.c",
    "c674x_aot.c",
    "ft891_dsp_board.c",
    "ft891_board.c",
    "ft891_api.c",
)
SIM_CORE_HEADERS = (
    "h8sx.h",
    "fram.h",
    "dsp_mock.h",
    "c674x.h",
    "c674x_aot.h",
    "ft891_dsp_board.h",
    "ft891_board.h",
    "ft891_api.h",
)

DSP_L2_SIZE = 256 * 1024
DSP_AUDIO_SAMPLE_RATE = 96000

DVS_GUARD_TRIP_NAMES = {
    0: "none",
    1: "emifa_sbl_write",
    2: "emifa_nor_write",
    3: "dvs_writer_entry",
    4: "dvs_state_unexpected_write",
}

LCD_WIDTH = 160
LCD_HEIGHT = 48
LCD_FB_SIZE = 960
FRAM_SIZE = 32768

DSP_MODE_NAMES = {
    0: "USB",
    1: "LSB",
    2: "CW-L",
    3: "RTTY-L",
    4: "DATA-L",
    5: "AM",
    6: "FM",
    7: "CW-U",
    8: "RTTY-U",
    9: "DATA-U",
}


class Key(IntEnum):
    """Front-panel key IDs matching sim/core/ft891_board.h."""

    MULTI = 0
    F = 1
    A = 2
    B = 3
    CLAR = 4
    C = 5
    QMB = 6
    M_TO_A = 7
    A_TO_M = 8
    VM = 9
    AB = 10
    BAND = 11
    FAST = 12
    POWER = 13


KEY_BY_NAME = {k.name.lower(): k for k in Key}
KEY_BY_NAME.update(
    {
        "m->a": Key.M_TO_A,
        "a->m": Key.A_TO_M,
        "v/m": Key.VM,
        "a/b": Key.AB,
        "band/mode": Key.BAND,
        "mode": Key.BAND,
        "pwr": Key.POWER,
        "lock": Key.POWER,
    }
)


class SimFaultError(RuntimeError):
    """Raised when any emulated MCU (MAIN, PANEL, or real C6746 DSP) faults."""

    def __init__(self, status: SimStatus, dsp_rt: DspRtStatus | None = None) -> None:
        self.status = status
        self.dsp_rt = dsp_rt
        msg = (
            f"FT-891 sim CPU fault at {status.sim_ms} ms: "
            f"MAIN(status={status.main_status}, fault_pc=0x{status.main_fault_pc:06x}, "
            f"word=0x{status.main_fault_word:04x}) "
            f"PANEL(status={status.panel_status}, fault_pc=0x{status.panel_fault_pc:06x}, "
            f"word=0x{status.panel_fault_word:04x})"
        )
        if dsp_rt is not None and dsp_rt.attached:
            msg += (
                f" DSP(status={dsp_rt.cpu_status}, pc=0x{dsp_rt.pc:08x}, "
                f"fault_pc=0x{dsp_rt.fault_pc:08x}, fault_addr=0x{dsp_rt.fault_addr:08x}, "
                f"guard={dsp_rt.dvs_guard_trip_name}, "
                f"overruns={dsp_rt.audio_frame_overruns}/{dsp_rt.int5_overruns}/{dsp_rt.frame4ms_overruns})"
            )
        super().__init__(msg)


OBS_ABI_VERSION = 1
OBS_BOARD_MAIN = 1
OBS_BOARD_PANEL = 2
OBS_BOARD_FRAM = 3

OBS_WATCH_READ = 0x01
OBS_WATCH_WRITE = 0x02
OBS_WATCH_VECTOR = 0x04
OBS_WATCH_EXC = 0x08
OBS_WATCH_CONTROL = 0x10
OBS_WATCH_ORIGIN = 0x20
OBS_WATCH_DEST = 0x40
OBS_WATCH_CONTROL_ALL = 0x80

OBS_FLAG_HAS_REGS = 0x01
OBS_FLAG_DELAY_SLOT = 0x02

OBS_FRAM_FLAG_COMMITTED = 0x01
OBS_FRAM_FLAG_WP_HIGH = 0x02
OBS_FRAM_FLAG_WEL_SET = 0x04
OBS_FRAM_FLAG_BP_BLOCKED = 0x08
OBS_FRAM_FLAG_PARTIAL = 0x10
OBS_FRAM_FLAG_AMBIGUOUS = 0x20
OBS_FRAM_FLAG_IN_IRQ = 0x40

OBS_KIND_NAMES = {
    1: "data_read",
    2: "data_write",
    3: "vector_read",
    4: "exc_read",
    5: "exc_write",
    6: "call",
    7: "return",
    8: "jump",
    9: "bra_s",
    10: "trap",
    11: "irq",
    12: "rte",
    13: "syscall",
    101: "fram_wren",
    102: "fram_wrdi",
    103: "fram_rdsr",
    104: "fram_wrsr",
    105: "fram_read",
    106: "fram_write",
    107: "fram_unknown_cmd",
    108: "fram_incomplete",
}

OBS_BOARD_NAMES = {
    OBS_BOARD_MAIN: "main",
    OBS_BOARD_PANEL: "panel",
    OBS_BOARD_FRAM: "fram",
}


class SimObserverError(RuntimeError):
    """Raised when native dual-MCU observation overflows, fails, or rejects an operation."""

    def __init__(self, message: str, status: ObsStatus | None = None) -> None:
        self.status = status
        super().__init__(message)


@dataclass(frozen=True)
class ObsRule:
    """Single C-side watch rule for native dual-MCU observation."""

    board: int  # OBS_BOARD_MAIN or OBS_BOARD_PANEL
    flags: int  # OBS_WATCH_* bitmask
    lo: int = 0
    hi: int = 0


@dataclass(frozen=True)
class ObsEvent:
    """One chronologically ordered event emitted by the native dual-MCU/FRAM observer."""

    seq: int
    sim_ms: int
    epoch: int
    board: str
    kind: str
    insn: int
    fg_insn: int
    pc: int
    addr: int
    value: int
    old_value: int
    initiator_pc: int
    tx_id: int
    er: tuple[int, ...]
    sp: int
    ccr: int
    exr: int
    width: int
    irq_depth: int
    aux: int
    flags: int


@dataclass(frozen=True)
class ObsStatus:
    """Snapshot of the per-instance native observer counters and state."""

    version: int
    epoch: int
    capacity: int
    buffered: int
    emitted: int
    total_matched: int
    dropped: int
    enabled: bool
    overflow: bool
    fram_enabled: bool


class _CObsRule(ctypes.Structure):
    _fields_ = [
        ("lo", ctypes.c_uint32),
        ("hi", ctypes.c_uint32),
        ("flags", ctypes.c_uint32),
        ("board", ctypes.c_uint8),
        ("_pad", ctypes.c_uint8 * 3),
    ]


class _CObsEvent(ctypes.Structure):
    _fields_ = [
        ("seq", ctypes.c_uint64),
        ("sim_ms", ctypes.c_uint64),
        ("insn", ctypes.c_uint64),
        ("fg_insn", ctypes.c_uint64),
        ("epoch", ctypes.c_uint32),
        ("pc", ctypes.c_uint32),
        ("addr", ctypes.c_uint32),
        ("value", ctypes.c_uint32),
        ("old_value", ctypes.c_uint32),
        ("initiator_pc", ctypes.c_uint32),
        ("tx_id", ctypes.c_uint32),
        ("er", ctypes.c_uint32 * 8),
        ("irq_depth", ctypes.c_uint16),
        ("aux", ctypes.c_uint16),
        ("board", ctypes.c_uint8),
        ("kind", ctypes.c_uint8),
        ("width", ctypes.c_uint8),
        ("ccr", ctypes.c_uint8),
        ("exr", ctypes.c_uint8),
        ("flags", ctypes.c_uint8),
        ("_pad", ctypes.c_uint8 * 2),
    ]


class _CObsStatus(ctypes.Structure):
    _fields_ = [
        ("version", ctypes.c_uint32),
        ("epoch", ctypes.c_uint32),
        ("capacity", ctypes.c_uint64),
        ("buffered", ctypes.c_uint64),
        ("emitted", ctypes.c_uint64),
        ("total_matched", ctypes.c_uint64),
        ("dropped", ctypes.c_uint64),
        ("enabled", ctypes.c_uint8),
        ("overflow", ctypes.c_uint8),
        ("fram_enabled", ctypes.c_uint8),
        ("_pad", ctypes.c_uint8),
    ]


class _CStatus(ctypes.Structure):
    _fields_ = [
        ("sim_ms", ctypes.c_uint64),
        ("main_pc", ctypes.c_uint32),
        ("panel_pc", ctypes.c_uint32),
        ("main_fault_pc", ctypes.c_uint32),
        ("panel_fault_pc", ctypes.c_uint32),
        ("main_fault_word", ctypes.c_uint16),
        ("panel_fault_word", ctypes.c_uint16),
        ("main_status", ctypes.c_uint8),
        ("panel_status", ctypes.c_uint8),
        ("panel_leds", ctypes.c_uint8),
        ("vdd_decivolts", ctypes.c_uint8),
        ("lcd_write_count", ctypes.c_uint32),
        ("fram_read_count", ctypes.c_uint32),
        ("fram_write_count", ctypes.c_uint32),
        ("sci5_tx_total", ctypes.c_uint32),
        ("sci4_panel_tx_total", ctypes.c_uint32),
        ("main_insns", ctypes.c_uint64),
        ("panel_insns", ctypes.c_uint64),
        ("main_wdt_kicks", ctypes.c_uint32),
        ("panel_wdt_kicks", ctypes.c_uint32),
        ("main_wdt_max_gap_ms", ctypes.c_uint32),
        ("panel_wdt_max_gap_ms", ctypes.c_uint32),
        ("main_wdt_overflows", ctypes.c_uint32),
        ("panel_wdt_overflows", ctypes.c_uint32),
        ("fc50_cmd_count", ctypes.c_uint32),
        ("main_wdt_enabled", ctypes.c_uint8),
        ("panel_wdt_enabled", ctypes.c_uint8),
        ("fc50_attached", ctypes.c_uint8),
        ("fc50_wait_active", ctypes.c_uint8),
        ("sidetone_hz", ctypes.c_uint16),
        ("rf_scope_enabled", ctypes.c_uint8),
        ("fc50_matched", ctypes.c_uint8),
        ("fc50_bypassed", ctypes.c_uint8),
        ("fc50_swr10", ctypes.c_uint8),
        ("fc50_mem_count", ctypes.c_uint8),
        ("atas_attached", ctypes.c_uint8),
        ("atas_motor_dir", ctypes.c_uint8),
        ("atas_swr10", ctypes.c_uint8),
        ("atas_overcurrent", ctypes.c_uint8),
        ("_pad_tail", ctypes.c_uint8),
        ("fc50_tune_count", ctypes.c_uint32),
        ("atas_pos_um", ctypes.c_int32),
        ("atas_target_um", ctypes.c_int32),
        ("atas_move_ms", ctypes.c_uint32),
    ]


class _CDspSummary(ctypes.Structure):
    _fields_ = [
        ("version_major", ctypes.c_uint8),
        ("version_minor", ctypes.c_uint8),
        ("link_ready", ctypes.c_uint8),
        ("tx_active", ctypes.c_uint8),
        ("rx_mode", ctypes.c_uint8),
        ("tx_mode", ctypes.c_uint8),
        ("agc_enable", ctypes.c_uint8),
        ("agc_mode", ctypes.c_uint8),
        ("width_code", ctypes.c_uint16 * 7),
        ("rx_if_shift", ctypes.c_uint16),
        ("tx_if_shift", ctypes.c_uint16),
        ("cw_pitch_10hz", ctypes.c_uint16),
        ("dnr_level", ctypes.c_uint16),
        ("auto_notch", ctypes.c_uint16),
        ("manual_notch", ctypes.c_uint16),
        ("contour_freq", ctypes.c_uint16),
        ("contour_level", ctypes.c_uint16),
        ("contour_width", ctypes.c_uint16),
        ("apf", ctypes.c_uint16),
        ("nb_cfg", ctypes.c_uint16),
        ("nb_level", ctypes.c_uint16),
        ("tx_proc_level", ctypes.c_uint16),
        ("cmd_count", ctypes.c_uint32),
        ("poll_count", ctypes.c_uint32),
    ]


class _CRxFilter(ctypes.Structure):
    _fields_ = [
        ("rebuilds", ctypes.c_uint32),
        ("width_op", ctypes.c_uint16),
        ("width_code", ctypes.c_uint16),
    ]


class _CDvsState(ctypes.Structure):
    _fields_ = [
        ("mode", ctypes.c_uint8),
        ("active_ch", ctypes.c_uint8),
        ("empty_mask", ctypes.c_uint8),
        ("_pad", ctypes.c_uint8),
        ("elapsed_ms", ctypes.c_uint32),
        ("remaining_ms", ctypes.c_uint32),
        ("event_seq", ctypes.c_uint32),
        ("duration_ms", ctypes.c_uint32 * 5),
    ]


class _CDspCmd(ctypes.Structure):
    _fields_ = [
        ("op", ctypes.c_uint8),
        ("lo", ctypes.c_uint8),
        ("hi", ctypes.c_uint8),
        ("_pad", ctypes.c_uint8),
        ("arg", ctypes.c_uint16),
        ("_pad2", ctypes.c_uint16),
    ]


class _CDspRtStatus(ctypes.Structure):
    _fields_ = [
        ("attached", ctypes.c_uint8),
        ("in_reset", ctypes.c_uint8),
        ("cpu_status", ctypes.c_uint8),
        ("reached_main", ctypes.c_uint8),
        ("aot_active", ctypes.c_uint8),
        ("aot_cache_hit", ctypes.c_uint8),
        ("dvs_flash_guard", ctypes.c_uint8),
        ("dvs_guard_trip", ctypes.c_uint8),
        ("pc", ctypes.c_uint32),
        ("fault_pc", ctypes.c_uint32),
        ("fault_addr", ctypes.c_uint32),
        ("dvs_guard_pc", ctypes.c_uint32),
        ("dvs_guard_addr", ctypes.c_uint32),
        ("_pad0", ctypes.c_uint32),
        ("total_cycles", ctypes.c_uint64),
        ("active_cycles", ctypes.c_uint64),
        ("idle_cycles", ctypes.c_uint64),
        ("megpd_sleep_cycles", ctypes.c_uint64),
        ("packets_executed", ctypes.c_uint64),
        ("int5_frames", ctypes.c_uint64),
        ("audio_frames_published", ctypes.c_uint64),
        ("audio_frames_consumed", ctypes.c_uint64),
        ("audio_frame_overruns", ctypes.c_uint64),
        ("emifa_writes", ctypes.c_uint64),
        ("emifa_sbl_faults", ctypes.c_uint64),
        ("uart_rx_count", ctypes.c_uint64),
        ("uart_tx_count", ctypes.c_uint64),
        ("spi1_transfers", ctypes.c_uint64),
        ("int5_count", ctypes.c_uint64),
        ("int5_cycles_min", ctypes.c_uint64),
        ("int5_cycles_max", ctypes.c_uint64),
        ("int5_cycles_sum", ctypes.c_uint64),
        ("int5_overruns", ctypes.c_uint64),
        ("frame4ms_count", ctypes.c_uint64),
        ("frame4ms_active_min", ctypes.c_uint64),
        ("frame4ms_active_max", ctypes.c_uint64),
        ("frame4ms_active_sum", ctypes.c_uint64),
        ("frame4ms_overruns", ctypes.c_uint64),
        ("gp1_0_high_cycles", ctypes.c_uint64),
        ("gp1_1_high_cycles", ctypes.c_uint64),
        ("tx_audio_blocks", ctypes.c_uint64),
        ("tx_audio_checksum", ctypes.c_uint64),
    ]


@dataclass(frozen=True)
class SimStatus:
    sim_ms: int
    main_pc: int
    panel_pc: int
    main_fault_pc: int
    panel_fault_pc: int
    main_fault_word: int
    panel_fault_word: int
    main_status: int
    panel_status: int
    panel_leds: int
    vdd_decivolts: int
    lcd_write_count: int
    fram_read_count: int
    fram_write_count: int
    sci5_tx_total: int
    sci4_panel_tx_total: int
    main_insns: int = 0
    panel_insns: int = 0
    main_wdt_kicks: int = 0
    panel_wdt_kicks: int = 0
    main_wdt_max_gap_ms: int = 0
    panel_wdt_max_gap_ms: int = 0
    main_wdt_overflows: int = 0
    panel_wdt_overflows: int = 0
    fc50_cmd_count: int = 0
    main_wdt_enabled: bool = False
    panel_wdt_enabled: bool = False
    fc50_attached: bool = False
    fc50_wait_active: bool = False
    sidetone_hz: int = 0
    rf_scope_enabled: bool = False
    fc50_matched: bool = False
    fc50_bypassed: bool = False
    fc50_swr10: int = 0
    fc50_mem_count: int = 0
    fc50_tune_count: int = 0
    atas_attached: bool = False
    atas_motor_dir: int = 0
    atas_pos_um: int = 0
    atas_target_um: int = 0
    atas_swr10: int = 0
    atas_overcurrent: bool = False
    atas_move_ms: int = 0

    @property
    def tx_led(self) -> bool:
        return bool(self.panel_leds & 0x40)

    @property
    def rx_led(self) -> bool:
        return bool(self.panel_leds & 0x80)


@dataclass(frozen=True)
class DspSummary:
    version_major: int
    version_minor: int
    link_ready: bool
    tx_active: bool
    rx_mode: int
    tx_mode: int
    agc_enable: bool
    agc_mode: int
    width_code: tuple[int, ...]
    rx_if_shift: int
    tx_if_shift: int
    cw_pitch_10hz: int
    dnr_level: int
    auto_notch: int
    manual_notch: int
    contour_freq: int
    contour_level: int
    contour_width: int
    apf: int
    nb_cfg: int
    nb_level: int
    tx_proc_level: int
    cmd_count: int
    poll_count: int
    # Command-level RX IF model, not decoded audio or a measured passband.
    rx_width_op: int | None = None
    rx_width_code: int | None = None
    rx_rebuild_count: int = 0

    @property
    def rx_mode_name(self) -> str:
        return DSP_MODE_NAMES.get(self.rx_mode, f"0x{self.rx_mode:02x}")

    @property
    def tx_mode_name(self) -> str:
        return DSP_MODE_NAMES.get(self.tx_mode, f"0x{self.tx_mode:02x}")

    @property
    def rx_if_shift_hz(self) -> int:
        val = self.rx_if_shift
        if val & 0x8000:
            val -= 0x10000
        return val * 10


DVS_MODE_NAMES: dict[int, str] = {
    0: "IDLE",
    1: "ERASING",
    2: "RECORDING",
    3: "PLAYING",
    4: "ERROR",
}


@dataclass(frozen=True)
class DvsState:
    mode: int
    active_ch: int
    empty_mask: int
    elapsed_ms: int
    remaining_ms: int
    event_seq: int
    duration_ms: tuple[int, ...]

    @property
    def mode_name(self) -> str:
        return DVS_MODE_NAMES.get(self.mode, f"0x{self.mode:02x}")


@dataclass(frozen=True)
class DspCmd:
    op: int
    lo: int
    hi: int
    arg: int


@dataclass(frozen=True)
class DspRtStatus:
    """Real TMS320C6746 DSP runtime, profiler, and DVS flash-guard status."""

    attached: bool
    in_reset: bool
    cpu_status: int
    reached_main: bool
    aot_active: bool
    aot_cache_hit: bool
    dvs_flash_guard: bool
    dvs_guard_trip: int
    pc: int
    fault_pc: int
    fault_addr: int
    dvs_guard_pc: int
    dvs_guard_addr: int
    total_cycles: int
    active_cycles: int
    idle_cycles: int
    megpd_sleep_cycles: int
    packets_executed: int
    int5_frames: int
    audio_frames_published: int
    audio_frames_consumed: int
    audio_frame_overruns: int
    emifa_writes: int
    emifa_sbl_faults: int
    uart_rx_count: int
    uart_tx_count: int
    spi1_transfers: int
    int5_count: int
    int5_cycles_min: int
    int5_cycles_max: int
    int5_cycles_sum: int
    int5_overruns: int
    frame4ms_count: int
    frame4ms_active_min: int
    frame4ms_active_max: int
    frame4ms_active_sum: int
    frame4ms_overruns: int
    gp1_0_high_cycles: int
    gp1_1_high_cycles: int
    tx_audio_blocks: int
    tx_audio_checksum: int

    @property
    def dvs_guard_trip_name(self) -> str:
        return DVS_GUARD_TRIP_NAMES.get(
            self.dvs_guard_trip, f"unknown({self.dvs_guard_trip})"
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "attached": self.attached,
            "in_reset": self.in_reset,
            "cpu_status": self.cpu_status,
            "reached_main": self.reached_main,
            "aot_active": self.aot_active,
            "aot_cache_hit": self.aot_cache_hit,
            "dvs_flash_guard": self.dvs_flash_guard,
            "dvs_guard_trip": self.dvs_guard_trip_name,
            "pc": f"0x{self.pc:08x}",
            "total_cycles": self.total_cycles,
            "active_cycles": self.active_cycles,
            "idle_cycles": self.idle_cycles,
            "megpd_sleep_cycles": self.megpd_sleep_cycles,
            "packets_executed": self.packets_executed,
            "int5_frames": self.int5_frames,
            "audio_frames_published": self.audio_frames_published,
            "audio_frames_consumed": self.audio_frames_consumed,
            "audio_frame_overruns": self.audio_frame_overruns,
            "emifa_writes": self.emifa_writes,
            "emifa_sbl_faults": self.emifa_sbl_faults,
            "uart_rx_count": self.uart_rx_count,
            "uart_tx_count": self.uart_tx_count,
            "spi1_transfers": self.spi1_transfers,
            "int5_count": self.int5_count,
            "int5_cycles_min": self.int5_cycles_min,
            "int5_cycles_max": self.int5_cycles_max,
            "int5_cycles_avg": (
                round(self.int5_cycles_sum / self.int5_count, 1)
                if self.int5_count > 0
                else 0.0
            ),
            "int5_overruns": self.int5_overruns,
            "frame4ms_count": self.frame4ms_count,
            "frame4ms_active_min": self.frame4ms_active_min,
            "frame4ms_active_max": self.frame4ms_active_max,
            "frame4ms_overruns": self.frame4ms_overruns,
            "gp1_0_high_cycles": self.gp1_0_high_cycles,
            "gp1_1_high_cycles": self.gp1_1_high_cycles,
            "tx_audio_blocks": self.tx_audio_blocks,
            "tx_audio_checksum": f"0x{self.tx_audio_checksum:016x}",
        }


_LIB_CACHE: dict[Path, ctypes.CDLL] = {}
_VALID_SIM_BACKENDS = ("c", "rust")


def _sim_backend() -> str:
    raw = os.environ.get("FT891_SIM_BACKEND", "c").strip().lower()
    if raw not in _VALID_SIM_BACKENDS:
        raise ValueError(
            f"unsupported FT891_SIM_BACKEND={raw!r} (expected one of: {', '.join(_VALID_SIM_BACKENDS)})"
        )
    return raw


def _rust_sim_dir() -> Path:
    raw = os.environ.get("FT891_SIM_DIR", "").strip()
    if raw:
        return Path(raw).expanduser().resolve()
    return (REPO_ROOT.parent / "ft891-sim").resolve()


def _cargo_artifact_path(
    sim_dir: Path,
    cargo_args: list[str],
    *,
    target_name: str,
    kind: str,
    suffix: str | None = None,
) -> Path:
    cargo = os.environ.get("CARGO") or shutil.which("cargo")
    if not cargo:
        raise RuntimeError("FT891_SIM_BACKEND=rust requires 'cargo' on PATH (or CARGO)")
    cmd = [cargo, "build", "--quiet", "--message-format=json"]
    raw_target_dir = os.environ.get("CARGO_TARGET_DIR", "").strip()
    if raw_target_dir:
        cmd.extend(["--target-dir", str(Path(raw_target_dir).expanduser().resolve())])
    cmd.extend(cargo_args)
    proc = subprocess.run(
        cmd,
        cwd=sim_dir,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"failed to build Rust artifact {target_name!r} ({' '.join(cmd)}):\n"
            f"stderr:\n{proc.stderr}"
        )
    resolved: Path | None = None
    for line in proc.stdout.splitlines():
        if not line.startswith("{"):
            continue
        msg = json.loads(line)
        if msg.get("reason") != "compiler-artifact":
            continue
        target = msg.get("target") or {}
        if target.get("name") != target_name or kind not in (target.get("kind") or ()):
            continue
        if kind == "bin":
            exe = msg.get("executable")
            if isinstance(exe, str) and exe:
                resolved = Path(exe)
        else:
            for fname in msg.get("filenames") or ():
                if isinstance(fname, str) and (
                    suffix is None or fname.endswith(suffix)
                ):
                    resolved = Path(fname)
                    break
    if resolved is None or not resolved.is_file():
        raise FileNotFoundError(
            f"cargo build succeeded but did not emit expected {kind} artifact {target_name!r}"
        )
    return resolved


def _build_rust_shared_library() -> Path:
    sim_dir = _rust_sim_dir()
    manifest = sim_dir / "Cargo.toml"
    if not manifest.is_file():
        raise FileNotFoundError(
            f"FT891_SIM_BACKEND=rust requires an ft891-sim checkout at {sim_dir} "
            "(set FT891_SIM_DIR=/path/to/ft891-sim)"
        )
    if sys.platform == "darwin":
        suffix = ".dylib"
    elif os.name == "nt":
        suffix = ".dll"
    else:
        suffix = ".so"
    return _cargo_artifact_path(
        sim_dir,
        ["--release", "-p", "ft891-sim-ffi"],
        target_name="ft891sim",
        kind="cdylib",
        suffix=suffix,
    )


def _core_sources_digest() -> str:
    h = hashlib.sha256()
    for name in (*SIM_CORE_HEADERS, *SIM_CORE_SOURCES):
        path = SIM_CORE_DIR / name
        h.update(name.encode("ascii"))
        h.update(b"\0")
        h.update(path.read_bytes())
    h.update(sys.platform.encode("ascii"))
    h.update(b"\0-O3")
    return h.hexdigest()[:16]


def build_shared_library(cache_dir: Path | None = None) -> Path:
    """Compile libft891sim shared library (C99 default, or Rust when FT891_SIM_BACKEND=rust)."""
    if _sim_backend() == "rust":
        return _build_rust_shared_library()
    ext = ".dylib" if sys.platform == "darwin" else ".so"
    digest = _core_sources_digest()
    base = cache_dir or (Path(tempfile.gettempdir()) / "ft891-sim-cache")
    base.mkdir(parents=True, exist_ok=True)
    lib_path = base / f"libft891sim-{digest}{ext}"
    if lib_path.exists():
        return lib_path

    cc = os.environ.get("CC", "cc")
    tmp_out = base / f"libft891sim-{digest}.{os.getpid()}{ext}"
    cmd = [
        cc,
        "-std=c99",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-pedantic",
        "-O3",
        "-fPIC",
        "-shared",
        f"-I{SIM_CORE_DIR}",
        *(str(SIM_CORE_DIR / src) for src in SIM_CORE_SOURCES),
        "-o",
        str(tmp_out),
    ]
    if sys.platform.startswith("linux"):
        cmd.append("-ldl")
    subprocess.run(cmd, check=True)
    tmp_out.replace(lib_path)
    return lib_path


def _load_lib(lib_path: Path | None = None) -> ctypes.CDLL:
    path = lib_path or build_shared_library()
    cached = _LIB_CACHE.get(path)
    if cached is not None:
        return cached

    lib = ctypes.CDLL(str(path))
    vp = ctypes.c_void_p
    u8p = ctypes.POINTER(ctypes.c_uint8)

    lib.ft891_sim_create.argtypes = []
    lib.ft891_sim_create.restype = vp
    lib.ft891_sim_destroy.argtypes = [vp]
    lib.ft891_sim_destroy.restype = None

    lib.ft891_sim_load_main.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_load_main.restype = None
    lib.ft891_sim_load_panel.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_load_panel.restype = None
    lib.ft891_sim_load_dsp_bin.argtypes = [vp, u8p, ctypes.c_size_t, ctypes.c_uint32]
    lib.ft891_sim_load_dsp_bin.restype = ctypes.c_int
    lib.ft891_sim_load_dsp_dat.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_load_dsp_dat.restype = ctypes.c_int
    lib.ft891_sim_detach_dsp.argtypes = [vp]
    lib.ft891_sim_detach_dsp.restype = None
    lib.ft891_sim_set_dsp_options.argtypes = [
        vp,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
    ]
    lib.ft891_sim_set_dsp_options.restype = None
    i32p = ctypes.POINTER(ctypes.c_int32)
    lib.ft891_sim_set_dsp_audio_rx_pcm.argtypes = [vp, i32p, ctypes.c_size_t]
    lib.ft891_sim_set_dsp_audio_rx_pcm.restype = ctypes.c_int
    lib.ft891_sim_set_dsp_audio_tx_capture.argtypes = [vp, ctypes.c_int]
    lib.ft891_sim_set_dsp_audio_tx_capture.restype = None
    lib.ft891_sim_drain_dsp_audio_tx_pcm.argtypes = [vp, i32p, ctypes.c_size_t]
    lib.ft891_sim_drain_dsp_audio_tx_pcm.restype = ctypes.c_size_t
    lib.ft891_sim_reset.argtypes = [vp]
    lib.ft891_sim_reset.restype = None
    lib.ft891_sim_step_ms.argtypes = [vp, ctypes.c_uint32]
    lib.ft891_sim_step_ms.restype = ctypes.c_int

    lib.ft891_sim_set_key.argtypes = [vp, ctypes.c_uint32, ctypes.c_int]
    lib.ft891_sim_set_key.restype = None
    lib.ft891_sim_turn_main_dial.argtypes = [vp, ctypes.c_int32]
    lib.ft891_sim_turn_main_dial.restype = None
    lib.ft891_sim_turn_multi.argtypes = [vp, ctypes.c_int32]
    lib.ft891_sim_turn_multi.restype = None
    lib.ft891_sim_turn_enc3.argtypes = [vp, ctypes.c_int32]
    lib.ft891_sim_turn_enc3.restype = None
    lib.ft891_sim_set_af_pot.argtypes = [vp, ctypes.c_uint8]
    lib.ft891_sim_set_af_pot.restype = None
    lib.ft891_sim_set_ptt.argtypes = [vp, ctypes.c_int, ctypes.c_int]
    lib.ft891_sim_set_ptt.restype = None
    lib.ft891_sim_set_cw_key.argtypes = [vp, ctypes.c_int, ctypes.c_int, ctypes.c_int]
    lib.ft891_sim_set_cw_key.restype = None
    lib.ft891_sim_set_fc50.argtypes = [vp, ctypes.c_int, ctypes.c_uint32]
    lib.ft891_sim_set_fc50.restype = None
    lib.ft891_sim_set_fc50_load.argtypes = [
        vp,
        ctypes.c_uint8,
        ctypes.c_uint8,
        ctypes.c_uint32,
    ]
    lib.ft891_sim_set_fc50_load.restype = None
    lib.ft891_sim_set_atas.argtypes = [
        vp,
        ctypes.c_int,
        ctypes.c_int32,
        ctypes.c_uint8,
        ctypes.c_uint32,
        ctypes.c_int,
    ]
    lib.ft891_sim_set_atas.restype = None
    lib.ft891_sim_set_rf_scope.argtypes = [vp, ctypes.c_int]
    lib.ft891_sim_set_rf_scope.restype = None
    lib.ft891_sim_set_wdt_timeout.argtypes = [vp, ctypes.c_uint32, ctypes.c_uint32]
    lib.ft891_sim_set_wdt_timeout.restype = None
    lib.ft891_sim_set_meters.argtypes = [
        vp,
        ctypes.c_uint8,
        ctypes.c_uint8,
        ctypes.c_uint8,
        ctypes.c_uint8,
        ctypes.c_uint8,
        ctypes.c_uint8,
        ctypes.c_uint8,
    ]
    lib.ft891_sim_set_meters.restype = None
    lib.ft891_sim_set_dvs_playback.argtypes = [vp, ctypes.c_uint32, ctypes.c_uint8]
    lib.ft891_sim_set_dvs_playback.restype = None
    lib.ft891_sim_set_dvs_channel.argtypes = [
        vp,
        ctypes.c_uint8,
        ctypes.c_uint32,
        ctypes.c_int,
    ]
    lib.ft891_sim_set_dvs_channel.restype = None

    lib.ft891_sim_cat_write.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_cat_write.restype = ctypes.c_size_t
    lib.ft891_sim_cat_read.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_cat_read.restype = ctypes.c_size_t

    lib.ft891_sim_get_lcd.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_get_lcd.restype = ctypes.c_size_t
    lib.ft891_sim_get_fram.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_get_fram.restype = ctypes.c_size_t
    lib.ft891_sim_set_fram.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_set_fram.restype = None
    lib.ft891_sim_seed_fram_power_on.argtypes = [vp]
    lib.ft891_sim_seed_fram_power_on.restype = None

    lib.ft891_sim_read_main_ram.argtypes = [vp, ctypes.c_uint32]
    lib.ft891_sim_read_main_ram.restype = ctypes.c_uint8
    lib.ft891_sim_main_io_shadow.argtypes = [vp, ctypes.c_uint32]
    lib.ft891_sim_main_io_shadow.restype = ctypes.c_uint8
    lib.ft891_sim_read_panel_ram.argtypes = [vp, ctypes.c_uint32]
    lib.ft891_sim_read_panel_ram.restype = ctypes.c_uint8
    lib.ft891_sim_read_dsp_l2.argtypes = [vp, ctypes.c_uint32]
    lib.ft891_sim_read_dsp_l2.restype = ctypes.c_uint8
    lib.ft891_sim_read_dsp_dvs_nor.argtypes = [
        vp,
        ctypes.c_uint32,
        u8p,
        ctypes.c_size_t,
    ]
    lib.ft891_sim_read_dsp_dvs_nor.restype = ctypes.c_size_t

    lib.ft891_sim_get_status.argtypes = [vp, ctypes.POINTER(_CStatus)]
    lib.ft891_sim_get_status.restype = None
    lib.ft891_sim_get_dsp_summary.argtypes = [vp, ctypes.POINTER(_CDspSummary)]
    lib.ft891_sim_get_dsp_summary.restype = None
    lib.ft891_sim_get_dsp_rt_status.argtypes = [vp, ctypes.POINTER(_CDspRtStatus)]
    lib.ft891_sim_get_dsp_rt_status.restype = None
    lib.ft891_sim_get_rx_filter.argtypes = [vp, ctypes.POINTER(_CRxFilter)]
    lib.ft891_sim_get_rx_filter.restype = None
    lib.ft891_sim_get_dvs_state.argtypes = [vp, ctypes.POINTER(_CDvsState)]
    lib.ft891_sim_get_dvs_state.restype = None
    lib.ft891_sim_get_dsp_log.argtypes = [
        vp,
        ctypes.POINTER(_CDspCmd),
        ctypes.c_size_t,
    ]
    lib.ft891_sim_get_dsp_log.restype = ctypes.c_size_t

    lib.ft891_sim_state_size.argtypes = []
    lib.ft891_sim_state_size.restype = ctypes.c_size_t
    lib.ft891_sim_snapshot.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_snapshot.restype = ctypes.c_size_t
    lib.ft891_sim_restore.argtypes = [vp, u8p, ctypes.c_size_t]
    lib.ft891_sim_restore.restype = ctypes.c_int

    lib.ft891_sim_observer_enable.argtypes = [
        vp,
        ctypes.POINTER(_CObsRule),
        ctypes.c_size_t,
        ctypes.c_size_t,
        ctypes.c_int,
    ]
    lib.ft891_sim_observer_enable.restype = ctypes.c_int
    lib.ft891_sim_observer_disable.argtypes = [vp]
    lib.ft891_sim_observer_disable.restype = None
    lib.ft891_sim_observer_status.argtypes = [vp, ctypes.POINTER(_CObsStatus)]
    lib.ft891_sim_observer_status.restype = None
    lib.ft891_sim_observer_drain.argtypes = [
        vp,
        ctypes.POINTER(_CObsEvent),
        ctypes.c_size_t,
    ]
    lib.ft891_sim_observer_drain.restype = ctypes.c_size_t
    lib.ft891_sim_observer_snapshot_checkpoint.argtypes = [
        vp,
        ctypes.POINTER(ctypes.c_uint8),
        ctypes.c_size_t,
    ]
    lib.ft891_sim_observer_snapshot_checkpoint.restype = ctypes.c_size_t
    lib.ft891_sim_observer_restore_checkpoint.argtypes = [
        vp,
        ctypes.POINTER(ctypes.c_uint8),
        ctypes.c_size_t,
    ]
    lib.ft891_sim_observer_restore_checkpoint.restype = ctypes.c_int

    _LIB_CACHE[path] = lib
    return lib


def resolve_key(key: Key | int | str) -> Key:
    if isinstance(key, Key):
        return key
    if isinstance(key, int):
        return Key(key)
    name = key.strip().lower()
    if name not in KEY_BY_NAME:
        raise ValueError(f"unknown FT-891 key {key!r}")
    return KEY_BY_NAME[name]


def _clamp_s24(v: int) -> int:
    if v > 8388607:
        return 8388607
    if v < -8388608:
        return -8388608
    return v


def _load_wav_96k_pairs(path: Path) -> list[int]:
    """Load PCM16/24/32 or IEEE float32 mono/stereo WAV and resample cleanly to 96 kHz s24 pairs."""
    raw = Path(path).read_bytes()
    if len(raw) < 44 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise ValueError(f"invalid RIFF/WAVE header in {path}")
    pos = 12
    fmt_tag = channels = bits = 0
    sample_rate = 0
    data_bytes: bytes | None = None
    while pos + 8 <= len(raw):
        cid = raw[pos : pos + 4]
        csz = struct.unpack_from("<I", raw, pos + 4)[0]
        payload = pos + 8
        if payload + csz > len(raw):
            raise ValueError(f"truncated WAV chunk {cid!r} in {path}")
        if cid == b"fmt ":
            if csz < 16:
                raise ValueError(f"WAV fmt chunk too small in {path}")
            fmt_tag, channels, sample_rate, _, _, bits = struct.unpack_from(
                "<HHIIHH", raw, payload
            )
            if fmt_tag == 0xFFFE and csz >= 40:
                sub = struct.unpack_from("<H", raw, payload + 24)[0]
                fmt_tag = sub
        elif cid == b"data":
            data_bytes = raw[payload : payload + csz]
        pos = payload + csz + (csz & 1)
    if data_bytes is None or sample_rate <= 0 or channels not in (1, 2):
        raise ValueError(f"unsupported or incomplete WAV file {path}")
    bps = bits // 8
    frame_bytes = bps * channels
    n_in = len(data_bytes) // frame_bytes

    def dec(off: int) -> int:
        if fmt_tag == 1 and bits == 16:
            return struct.unpack_from("<h", data_bytes, off)[0] * 256
        if fmt_tag == 1 and bits == 24:
            u = (
                data_bytes[off]
                | (data_bytes[off + 1] << 8)
                | (data_bytes[off + 2] << 16)
            )
            return u - 0x1000000 if (u & 0x800000) else u
        if fmt_tag == 1 and bits == 32:
            v = struct.unpack_from("<i", data_bytes, off)[0]
            return _clamp_s24(v // 256 if v >= 0 else -((-v) // 256))
        if fmt_tag == 3 and bits == 32:
            f = struct.unpack_from("<f", data_bytes, off)[0]
            if not (f == f):
                return 0
            f = max(-1.0, min(1.0, f))
            return _clamp_s24(int(round(f * 8388607.0)))
        raise ValueError(f"unsupported WAV format={fmt_tag} bits={bits}")

    in_s0: list[int] = []
    in_s1: list[int] = []
    for i in range(n_in):
        base = i * frame_bytes
        s0 = dec(base)
        s1 = dec(base + bps) if channels == 2 else 0
        in_s0.append(s0)
        in_s1.append(s1)
    if sample_rate == DSP_AUDIO_SAMPLE_RATE or n_in == 0:
        out: list[int] = []
        for s0, s1 in zip(in_s0, in_s1):
            out.append(s0)
            out.append(s1)
        return out
    n_out = max(1, (n_in * DSP_AUDIO_SAMPLE_RATE + sample_rate // 2) // sample_rate)
    out = []
    for j in range(n_out):
        src_pos = j * sample_rate / DSP_AUDIO_SAMPLE_RATE
        i0 = int(src_pos)
        if i0 >= n_in - 1:
            out.append(in_s0[-1])
            out.append(in_s1[-1])
        else:
            frac = src_pos - i0
            out.append(
                _clamp_s24(int(round(in_s0[i0] + (in_s0[i0 + 1] - in_s0[i0]) * frac)))
            )
            out.append(
                _clamp_s24(int(round(in_s1[i0] + (in_s1[i0 + 1] - in_s1[i0]) * frac)))
            )
    return out


def _write_wav_96k_pairs(
    path: Path, pairs: Sequence[int], *, bits: int = 16, stereo: bool = False
) -> None:
    """Write 96 kHz captured s24 pairs to a RIFF PCM WAV file."""
    if bits not in (16, 24):
        raise ValueError(f"dsp_wav_bits must be 16 or 24, got {bits}")
    ch = 2 if stereo else 1
    bps = bits // 8
    n_frames = len(pairs) // 2
    payload = bytearray(n_frames * ch * bps)
    off = 0
    for i in range(n_frames):
        samples = (pairs[i * 2], pairs[i * 2 + 1]) if stereo else (pairs[i * 2],)
        for s in samples:
            s24 = _clamp_s24(int(s))
            if bits == 16:
                q = (s24 + 128) // 256 if s24 >= 0 else -((-s24 + 128) // 256)
                q = max(-32768, min(32767, q))
                struct.pack_into("<h", payload, off, q)
                off += 2
            else:
                u = s24 & 0xFFFFFF
                payload[off] = u & 0xFF
                payload[off + 1] = (u >> 8) & 0xFF
                payload[off + 2] = (u >> 16) & 0xFF
                off += 3
    byte_rate = DSP_AUDIO_SAMPLE_RATE * ch * bps
    block_align = ch * bps
    hdr = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(payload),
        b"WAVE",
        b"fmt ",
        16,
        1,
        ch,
        DSP_AUDIO_SAMPLE_RATE,
        byte_rate,
        block_align,
        bits,
        b"data",
        len(payload),
    )
    Path(path).write_bytes(hdr + bytes(payload))


class RadioSim:
    """High-level controller over the dual/tri-MCU C99 FT-891 simulator.

    Whenever DSP firmware is loaded (via `dsp_image`, `load_dsp`, `load_dsp_bin`,
    or `load_dsp_dat`), the real C6746 DSP runs always-on alongside MAIN and PANEL.
    """

    def __init__(
        self,
        main_image: bytes | None = None,
        panel_image: bytes | None = None,
        *,
        dsp_image: bytes | None = None,
        dsp_entry_pc: int = 0,
        dsp_aot: bool = True,
        dsp_allow_dvs_flash: bool = False,
        dsp_fail_on_overrun: bool = False,
        dsp_wav_in: Path | None = None,
        dsp_wav_out: Path | None = None,
        dsp_wav_bits: int = 16,
        dsp_wav_out_stereo: bool = False,
        fram_data: bytes | None = None,
        lib_path: Path | None = None,
    ) -> None:
        self._lib = _load_lib(lib_path)
        self._handle = self._lib.ft891_sim_create()
        self._dsp_wav_out_path = Path(dsp_wav_out) if dsp_wav_out is not None else None
        self._dsp_wav_bits = int(dsp_wav_bits)
        self._dsp_wav_out_stereo = bool(dsp_wav_out_stereo)
        self._dsp_wav_out_accum: dict[Path, list[int]] = {}
        if not self._handle:
            raise MemoryError("ft891_sim_create returned NULL")
        self.set_dsp_options(
            enable_aot=dsp_aot,
            allow_dvs_flash=dsp_allow_dvs_flash,
            fail_on_overrun=dsp_fail_on_overrun,
        )
        if fram_data is not None:
            self.load_fram(fram_data)
        if main_image is not None:
            self.load_main(main_image)
        if panel_image is not None:
            self.load_panel(panel_image)
        if dsp_image is not None:
            self.load_dsp(dsp_image, entry_pc=dsp_entry_pc)
        if dsp_wav_in is not None:
            self.set_dsp_wav_in(dsp_wav_in)
        if self._dsp_wav_out_path is not None:
            self._lib.ft891_sim_set_dsp_audio_tx_capture(self._handle, 1)
        if main_image is not None or panel_image is not None or dsp_image is not None:
            self.reset()

    def close(self) -> None:
        if self._handle:
            try:
                if self._dsp_wav_out_path is not None:
                    self.flush_dsp_wav_out()
            finally:
                self._lib.ft891_sim_destroy(self._handle)
                self._handle = None

    def __enter__(self) -> RadioSim:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def __del__(self) -> None:
        self.close()

    def _check_open(self) -> ctypes.c_void_p:
        if not self._handle:
            raise RuntimeError("RadioSim is closed")
        return self._handle

    def load_main(self, data: bytes) -> None:
        h = self._check_open()
        buf = (ctypes.c_uint8 * len(data)).from_buffer_copy(data)
        self._lib.ft891_sim_load_main(h, buf, len(data))

    def load_panel(self, data: bytes) -> None:
        h = self._check_open()
        buf = (ctypes.c_uint8 * len(data)).from_buffer_copy(data)
        self._lib.ft891_sim_load_panel(h, buf, len(data))

    def load_dsp_bin(self, data: bytes, *, entry_pc: int = 0) -> None:
        h = self._check_open()
        buf = (ctypes.c_uint8 * len(data)).from_buffer_copy(data)
        ok = int(self._lib.ft891_sim_load_dsp_bin(h, buf, len(data), int(entry_pc)))
        if not ok:
            raise ValueError("failed to load DSP L2 binary image")

    def load_dsp_dat(self, data: bytes) -> None:
        h = self._check_open()
        buf = (ctypes.c_uint8 * len(data)).from_buffer_copy(data)
        ok = int(self._lib.ft891_sim_load_dsp_dat(h, buf, len(data)))
        if not ok:
            raise ValueError("invalid or corrupt DSP .dat boot-table image")

    def load_dsp(self, data: bytes, *, entry_pc: int = 0) -> None:
        """Load either a TI C674x boot-table (.dat) or flat 256 KiB L2 (.bin) image."""
        if (
            len(data) >= 16
            and len(data) != DSP_L2_SIZE
            and struct.unpack_from("<I", data, 0)[0] == len(data)
        ):
            self.load_dsp_dat(data)
        else:
            self.load_dsp_bin(data, entry_pc=entry_pc)

    def detach_dsp(self) -> None:
        """Detach real C6746 DSP and revert to dual-MCU dsp_mock fallback."""
        self._lib.ft891_sim_detach_dsp(self._check_open())

    def set_dsp_options(
        self,
        *,
        enable_aot: bool = True,
        allow_dvs_flash: bool = False,
        fail_on_overrun: bool = False,
    ) -> None:
        self._lib.ft891_sim_set_dsp_options(
            self._check_open(),
            int(bool(enable_aot)),
            int(bool(allow_dvs_flash)),
            int(bool(fail_on_overrun)),
        )

    def set_dsp_wav_in(self, wav_path: Path) -> int:
        """Load a RIFF WAV file into the real DSP's 96 kHz McASP0 RX input stream."""
        pairs = _load_wav_96k_pairs(Path(wav_path))
        n_frames = len(pairs) // 2
        buf = (ctypes.c_int32 * len(pairs))(*pairs) if pairs else None
        ok = int(
            self._lib.ft891_sim_set_dsp_audio_rx_pcm(self._check_open(), buf, n_frames)
        )
        if not ok:
            raise MemoryError("failed to stage DSP WAV RX PCM buffer")
        return n_frames

    def flush_dsp_wav_out(self, wav_path: Path | None = None) -> int:
        """Drain captured 96 kHz McASP0 TX PCM frames and write them to a RIFF WAV file.

        Repeated flushes to the same path preserve previously written frames; an empty
        flush leaves an existing recording untouched.
        """
        target = Path(wav_path) if wav_path is not None else self._dsp_wav_out_path
        if target is None or not self._handle:
            return 0
        key = target.resolve()
        avail = int(self._lib.ft891_sim_drain_dsp_audio_tx_pcm(self._handle, None, 0))
        if avail <= 0:
            if key in self._dsp_wav_out_accum:
                return 0
            self._dsp_wav_out_accum[key] = []
            _write_wav_96k_pairs(
                target,
                [],
                bits=self._dsp_wav_bits,
                stereo=self._dsp_wav_out_stereo,
            )
            return 0
        buf = (ctypes.c_int32 * (avail * 2))()
        got = int(self._lib.ft891_sim_drain_dsp_audio_tx_pcm(self._handle, buf, avail))
        accum = self._dsp_wav_out_accum.setdefault(key, [])
        accum.extend(buf[: got * 2])
        _write_wav_96k_pairs(
            target,
            accum,
            bits=self._dsp_wav_bits,
            stereo=self._dsp_wav_out_stereo,
        )
        return got

    def reset(self) -> None:
        self._lib.ft891_sim_reset(self._check_open())

    def power_cycle(self, *, seed_power_on: bool = True) -> None:
        """Reset both MCUs while preserving 32 KiB persistent FRAM contents."""
        h = self._check_open()
        if seed_power_on:
            self._lib.ft891_sim_seed_fram_power_on(h)
        self._lib.ft891_sim_reset(h)

    def step_ms(self, ms: int) -> None:
        if ms <= 0:
            return
        rc = int(self._lib.ft891_sim_step_ms(self._check_open(), int(ms)))
        if rc == -2:
            obs_st = self.observer_status()
            raise SimObserverError(
                f"observer incomplete/overflow during step_ms({ms}): "
                f"dropped={obs_st.dropped} capacity={obs_st.capacity}",
                status=obs_st,
            )
        if rc != 0:
            dsp_rt = self.dsp_rt_status()
            raise SimFaultError(self.status(), dsp_rt if dsp_rt.attached else None)

    def enable_observer(
        self,
        rules: Sequence[ObsRule],
        *,
        max_events: int = 65536,
        observe_fram: bool = False,
    ) -> None:
        """Attach opt-in native dual-MCU and/or FRAM observation from cold boot."""
        h = self._check_open()
        if max_events < 0:
            raise ValueError(f"max_events {max_events} must be >= 0")
        c_rules = (_CObsRule * len(rules))() if rules else None
        if c_rules is not None:
            for i, rule in enumerate(rules):
                c_rules[i].lo = int(rule.lo)
                c_rules[i].hi = int(rule.hi)
                c_rules[i].flags = int(rule.flags)
                c_rules[i].board = int(rule.board)
        rc = int(
            self._lib.ft891_sim_observer_enable(
                h,
                c_rules,
                len(rules),
                int(max_events),
                int(bool(observe_fram)),
            )
        )
        if rc != 0:
            raise SimObserverError(
                "failed to enable observer (must attach from cold boot before execution "
                "with valid board, ranges, and limits)"
            )

    def disable_observer(self) -> None:
        """Detach the native observer and free its per-instance event buffer."""
        self._lib.ft891_sim_observer_disable(self._check_open())

    def observer_status(self) -> ObsStatus:
        """Return current per-instance observer counters and overflow status."""
        raw = _CObsStatus()
        self._lib.ft891_sim_observer_status(self._check_open(), ctypes.byref(raw))
        return ObsStatus(
            version=raw.version,
            epoch=raw.epoch,
            capacity=raw.capacity,
            buffered=raw.buffered,
            emitted=raw.emitted,
            total_matched=raw.total_matched,
            dropped=raw.dropped,
            enabled=bool(raw.enabled),
            overflow=bool(raw.overflow),
            fram_enabled=bool(raw.fram_enabled),
        )

    def drain_observer_events(self, max_entries: int | None = None) -> list[ObsEvent]:
        """Drain buffered chronological observer events in one bulk C copy."""
        h = self._check_open()
        st = self.observer_status()
        cap = st.buffered if max_entries is None else min(int(max_entries), st.buffered)
        if cap <= 0:
            return []
        buf = (_CObsEvent * cap)()
        n = int(self._lib.ft891_sim_observer_drain(h, buf, cap))
        out: list[ObsEvent] = []
        for i in range(n):
            e = buf[i]
            er = tuple(int(e.er[j]) for j in range(8))
            out.append(
                ObsEvent(
                    seq=int(e.seq),
                    sim_ms=int(e.sim_ms),
                    epoch=int(e.epoch),
                    board=OBS_BOARD_NAMES.get(int(e.board), f"board_{e.board}"),
                    kind=OBS_KIND_NAMES.get(int(e.kind), f"kind_{e.kind}"),
                    insn=int(e.insn),
                    fg_insn=int(e.fg_insn),
                    pc=int(e.pc),
                    addr=int(e.addr),
                    value=int(e.value),
                    old_value=int(e.old_value),
                    initiator_pc=int(e.initiator_pc),
                    tx_id=int(e.tx_id),
                    er=er,
                    sp=int(e.er[7]) & 0x00FFFFFF,
                    ccr=int(e.ccr),
                    exr=int(e.exr),
                    width=int(e.width),
                    irq_depth=int(e.irq_depth),
                    aux=int(e.aux),
                    flags=int(e.flags),
                )
            )
        return out

    def boot_to_operating(self, *, timeout_ms: int = 4500, poll_ms: int = 100) -> int:
        """Step from reset until MAIN exits boot interlock (tx_rx_seq_state == 0)
        and DSP handshake is complete, returning elapsed ms."""
        if poll_ms <= 0:
            raise ValueError("poll_ms must be > 0")
        if timeout_ms < 0:
            raise ValueError("timeout_ms must be >= 0")
        elapsed = 0
        while elapsed < timeout_ms:
            chunk = min(poll_ms, timeout_ms - elapsed)
            self.step_ms(chunk)
            elapsed += chunk
            dsp = self.dsp_summary()
            st = self.status()
            tx_seq = self.read_main_ram(0xFF23FC)
            if dsp.link_ready and st.lcd_write_count > 0 and tx_seq == 0:
                return elapsed
        return elapsed

    def key_down(self, key: Key | int | str) -> None:
        k = resolve_key(key)
        self._lib.ft891_sim_set_key(self._check_open(), int(k), 1)

    def key_up(self, key: Key | int | str) -> None:
        k = resolve_key(key)
        self._lib.ft891_sim_set_key(self._check_open(), int(k), 0)

    def key_tap(
        self, key: Key | int | str, *, hold_ms: int = 80, settle_ms: int = 100
    ) -> None:
        self.key_down(key)
        self.step_ms(hold_ms)
        self.key_up(key)
        self.step_ms(settle_ms)

    def key_hold(
        self, key: Key | int | str, *, hold_ms: int = 1200, settle_ms: int = 120
    ) -> None:
        self.key_down(key)
        self.step_ms(hold_ms)
        self.key_up(key)
        self.step_ms(settle_ms)

    def key_chord(
        self,
        held_key: Key | int | str,
        second_key: Key | int | str,
        *,
        pre_hold_ms: int = 300,
        chord_ms: int = 100,
        settle_ms: int = 120,
    ) -> None:
        """Hold `held_key`, press and release `second_key` while held, then release both."""
        self.key_down(held_key)
        self.step_ms(pre_hold_ms)
        self.key_down(second_key)
        self.step_ms(chord_ms)
        self.key_up(second_key)
        self.step_ms(40)
        self.key_up(held_key)
        self.step_ms(settle_ms)

    def turn_main_dial(self, steps: int, *, step_ms: int = 15) -> None:
        """Turn Main VFO dial (`steps > 0` = CW / freq up; paced in small increments)."""
        h = self._check_open()
        if steps == 0:
            return
        sign = 1 if steps > 0 else -1
        remaining = abs(steps)
        while remaining > 0:
            chunk = min(remaining, 4)
            self._lib.ft891_sim_turn_main_dial(h, sign * chunk)
            self.step_ms(step_ms)
            remaining -= chunk

    def turn_multi(self, detents: int, *, step_ms: int = 35) -> None:
        """Turn MULTI knob (`detents > 0` = CW / increment / scroll down)."""
        h = self._check_open()
        if detents == 0:
            return
        sign = 1 if detents > 0 else -1
        for _ in range(abs(detents)):
            self._lib.ft891_sim_turn_multi(h, sign)
            self.step_ms(step_ms)

    def turn_enc3(self, steps: int, *, step_ms: int = 35) -> None:
        """Turn RF/SQL secondary encoder (`steps > 0` = CW)."""
        h = self._check_open()
        if steps == 0:
            return
        sign = 1 if steps > 0 else -1
        for _ in range(abs(steps)):
            self._lib.ft891_sim_turn_enc3(h, sign)
            self.step_ms(step_ms)

    def set_af_pot(self, value: int) -> None:
        """Set PANEL AN0 AF gain potentiometer value (0..255)."""
        if not (0 <= value <= 255):
            raise ValueError(f"AF pot value {value} out of range 0..255")
        self._lib.ft891_sim_set_af_pot(self._check_open(), int(value))

    def set_ptt(self, *, mic: bool = False, data: bool = False) -> None:
        self._lib.ft891_sim_set_ptt(self._check_open(), int(bool(mic)), int(bool(data)))

    def set_cw_key(
        self, *, dot: bool = False, dash: bool = False, tx_req: bool = False
    ) -> None:
        """Set active-low CW dot/dash paddle and TX-REQ inputs on MAIN IO_PORT2."""
        self._lib.ft891_sim_set_cw_key(
            self._check_open(),
            int(bool(dot)),
            int(bool(dash)),
            int(bool(tx_req)),
        )

    def set_fc50(self, *, attached: bool = True, wait_ms: int = 250) -> None:
        """Attach/detach the virtual FC-50 external tuner on MAIN SCI6."""
        if wait_ms < 0:
            raise ValueError(f"FC-50 wait_ms {wait_ms} must be >= 0")
        self._lib.ft891_sim_set_fc50(
            self._check_open(), int(bool(attached)), int(wait_ms)
        )

    def set_fc50_load(
        self,
        *,
        antenna_swr10: int = 32,
        matched_swr10: int = 11,
        tune_ms: int = 800,
    ) -> None:
        """Configure virtual FC-50 antenna load and relay-matching dynamics.

        Setting ``antenna_swr10=0`` disables dynamic SWR feedback and restores
        manual ``set_meters(rev_power=...)`` passthrough.
        """
        if not (0 <= antenna_swr10 <= 99):
            raise ValueError(f"antenna_swr10 {antenna_swr10} out of range 0..99")
        if not (0 <= matched_swr10 <= 99):
            raise ValueError(f"matched_swr10 {matched_swr10} out of range 0..99")
        if tune_ms < 0:
            raise ValueError(f"FC-50 tune_ms {tune_ms} must be >= 0")
        self._lib.ft891_sim_set_fc50_load(
            self._check_open(),
            int(antenna_swr10),
            int(matched_swr10),
            int(tune_ms),
        )

    def set_atas(
        self,
        *,
        attached: bool = True,
        pos_um: int = -1,
        min_swr10: int = 12,
        coast_ms: int = 45,
        overcurrent: bool = False,
    ) -> None:
        """Attach/configure the virtual ATAS-120A motorized whip antenna.

        ``pos_um`` is the mechanical extension in micrometers (0..500000); pass
        ``-1`` to keep the current mechanical position.
        """
        if pos_um < -1 or pos_um > 500000:
            raise ValueError(f"ATAS pos_um {pos_um} out of range -1..500000")
        if not (10 <= min_swr10 <= 99):
            raise ValueError(f"ATAS min_swr10 {min_swr10} out of range 10..99")
        if coast_ms < 0:
            raise ValueError(f"ATAS coast_ms {coast_ms} must be >= 0")
        self._lib.ft891_sim_set_atas(
            self._check_open(),
            int(bool(attached)),
            int(pos_um),
            int(min_swr10),
            int(coast_ms),
            int(bool(overcurrent)),
        )

    def set_rf_scope(self, enabled: bool) -> None:
        """Enable or disable synthetic HF RF signals on MAIN AN3 during spectrum sweeps."""
        self._lib.ft891_sim_set_rf_scope(self._check_open(), int(bool(enabled)))

    def set_wdt_timeout(self, *, main_ms: int = 0, panel_ms: int = 0) -> None:
        """Override WDT timeout in ms (0 = use hardware CKS/TCNT)."""
        if main_ms < 0 or panel_ms < 0:
            raise ValueError("WDT timeout_ms must be >= 0")
        self._lib.ft891_sim_set_wdt_timeout(
            self._check_open(), int(main_ms), int(panel_ms)
        )

    def set_meters(
        self,
        *,
        smeter: int = 0x20,
        vdd_adc: int = 0x8A,
        fwd_power: int = 0x80,
        rev_power: int = 0x08,
        alc: int = 0x40,
        id_current: int = 0x50,
        tx_comp: int = 0x00,
    ) -> None:
        self._lib.ft891_sim_set_meters(
            self._check_open(),
            smeter & 0xFF,
            vdd_adc & 0xFF,
            fwd_power & 0xFF,
            rev_power & 0xFF,
            alc & 0xFF,
            id_current & 0xFF,
            tx_comp & 0xFF,
        )

    def set_dvs_playback(
        self,
        duration_ms: int,
        empty_mask: int = 0,
        *,
        channel_durations_ms: Mapping[int, int] | None = None,
    ) -> None:
        """Configure virtual DVS 0x47 voice memory slot durations and empty mask.

        DVS erase/record/playback is always active in the DSP mock (by default,
        CH1 and CH2 start populated and CH3..CH5 start empty).
        ``empty_mask`` bits 0..4 (or ``duration_ms == 0``) mark channels CH1..CH5
        as empty slots that reply with ``[0xC7, ch | 0x40]`` on playback;
        populated slots reply with ``[0xC7, ch | 0x20]`` after ``duration_ms``.
        """
        if duration_ms < 0:
            raise ValueError(f"DVS duration_ms {duration_ms} must be >= 0")
        if not (0 <= empty_mask <= 0x1F):
            raise ValueError(f"DVS empty_mask {empty_mask:#x} out of range 0..0x1f")
        if channel_durations_ms is not None:
            for ch, ch_ms in channel_durations_ms.items():
                if not (0 <= ch < 5):
                    raise ValueError(f"DVS channel {ch} out of range 0..4")
                if ch_ms < 0:
                    raise ValueError(
                        f"DVS channel {ch} duration_ms {ch_ms} must be >= 0"
                    )
        h = self._check_open()
        self._lib.ft891_sim_set_dvs_playback(h, int(duration_ms), int(empty_mask))
        if channel_durations_ms is not None:
            for ch, ch_ms in channel_durations_ms.items():
                self._lib.ft891_sim_set_dvs_channel(
                    h, int(ch), int(ch_ms), int(bool(empty_mask & (1 << ch)))
                )

    def cat_write(self, data: bytes | str) -> int:
        raw = data.encode("ascii") if isinstance(data, str) else data
        if not raw:
            return 0
        buf = (ctypes.c_uint8 * len(raw)).from_buffer_copy(raw)
        return int(self._lib.ft891_sim_cat_write(self._check_open(), buf, len(raw)))

    def cat_read(self, max_len: int = 256) -> bytes:
        buf = (ctypes.c_uint8 * max_len)()
        n = int(self._lib.ft891_sim_cat_read(self._check_open(), buf, max_len))
        return bytes(buf[:n])

    def cat(self, command: str, *, wait_ms: int = 80) -> str:
        """Send one or more semicolon-terminated CAT commands and return the ASCII reply."""
        self.cat_write(command)
        self.step_ms(wait_ms)
        return self.cat_read(512).decode("ascii", errors="replace")

    def lcd_bytes(self) -> bytes:
        buf = (ctypes.c_uint8 * LCD_FB_SIZE)()
        n = int(self._lib.ft891_sim_get_lcd(self._check_open(), buf, LCD_FB_SIZE))
        return bytes(buf[:n])

    def fram_bytes(self) -> bytes:
        buf = (ctypes.c_uint8 * FRAM_SIZE)()
        n = int(self._lib.ft891_sim_get_fram(self._check_open(), buf, FRAM_SIZE))
        return bytes(buf[:n])

    def load_fram(self, data: bytes) -> None:
        buf = (ctypes.c_uint8 * len(data)).from_buffer_copy(data)
        self._lib.ft891_sim_set_fram(self._check_open(), buf, len(data))

    def read_main_ram(self, addr: int) -> int:
        return int(self._lib.ft891_sim_read_main_ram(self._check_open(), addr))

    def main_io_shadow(self, addr: int) -> int:
        """Inspect MAIN's I/O backing byte without reading a device or sampling a pin."""
        if not 0 <= addr <= 0xFFFFFF:
            raise ValueError("expected a 24-bit MAIN address")
        return int(self._lib.ft891_sim_main_io_shadow(self._check_open(), addr))

    def read_panel_ram(self, addr: int) -> int:
        return int(self._lib.ft891_sim_read_panel_ram(self._check_open(), addr))

    def read_dsp_l2(self, addr: int) -> int:
        return int(self._lib.ft891_sim_read_dsp_l2(self._check_open(), addr))

    def read_dsp_dvs_nor(self, addr: int, length: int) -> bytes:
        if length < 0:
            raise ValueError("length must be non-negative")
        if length == 0:
            return b""
        buf = (ctypes.c_uint8 * length)()
        n = int(
            self._lib.ft891_sim_read_dsp_dvs_nor(self._check_open(), addr, buf, length)
        )
        return bytes(buf[:n])

    def read_main_ram_bytes(self, addr: int, length: int) -> bytes:
        if length < 0:
            raise ValueError("length must be non-negative")
        return bytes(self.read_main_ram(addr + i) for i in range(length))

    def snapshot(self) -> bytes:
        """Capture the full dual-MCU board state (CPUs, RAM, FRAM, flash, peripherals)."""
        handle = self._check_open()
        if self.dsp_rt_status().attached:
            raise NotImplementedError(
                "Tri-MCU snapshots with an attached DSP board are not supported"
            )
        size = int(self._lib.ft891_sim_state_size())
        buf = (ctypes.c_uint8 * size)()
        if self.observer_status().enabled:
            written = int(
                self._lib.ft891_sim_observer_snapshot_checkpoint(handle, buf, size)
            )
        else:
            written = int(self._lib.ft891_sim_snapshot(handle, buf, size))
        if written != size:
            raise RuntimeError(
                f"ft891_sim_snapshot failed (expected {size}, got {written})"
            )
        return bytes(buf)

    def restore(self, state: bytes) -> None:
        """Restore a board snapshot captured by ``snapshot()``, rewiring CPU bus pointers."""
        handle = self._check_open()
        if self.dsp_rt_status().attached:
            raise NotImplementedError(
                "Tri-MCU snapshot restore with an attached DSP board is not supported"
            )
        expected = int(self._lib.ft891_sim_state_size())
        if len(state) != expected:
            raise ValueError(
                f"invalid snapshot size {len(state)} (expected {expected})"
            )
        buf = (ctypes.c_uint8 * len(state)).from_buffer_copy(state)
        rc = int(self._lib.ft891_sim_restore(handle, buf, len(state)))
        if rc == -2:
            raise SimObserverError(
                "cannot restore snapshot into an observed RadioSim session; "
                "start observed sessions from cold boot before execution",
                status=self.observer_status(),
            )
        if rc != 0:
            raise RuntimeError(f"ft891_sim_restore failed with rc={rc}")

    def restore_observed_checkpoint(self, state: bytes) -> None:
        """Restore an in-session board checkpoint while keeping observer hooks attached.

        Rejects snapshots with differing MAIN or PANEL flash bytes (raising
        ``SimObserverError``), clears pending buffered events, advances the
        observer epoch, and rewires board and observer pointers cleanly.
        """
        handle = self._check_open()
        if self.dsp_rt_status().attached:
            raise NotImplementedError(
                "Tri-MCU observed checkpoint restore with an attached DSP board is not supported"
            )
        expected = int(self._lib.ft891_sim_state_size())
        if len(state) != expected:
            raise ValueError(
                f"invalid snapshot size {len(state)} (expected {expected})"
            )
        buf = (ctypes.c_uint8 * len(state)).from_buffer_copy(state)
        rc = int(
            self._lib.ft891_sim_observer_restore_checkpoint(handle, buf, len(state))
        )
        if rc == -2:
            raise SimObserverError(
                "cannot restore checkpoint with mismatched flash image into an "
                "observed RadioSim session",
                status=self.observer_status(),
            )
        if rc != 0:
            raise RuntimeError(
                f"ft891_sim_observer_restore_checkpoint failed with rc={rc}"
            )

    def status(self) -> SimStatus:
        raw = _CStatus()
        self._lib.ft891_sim_get_status(self._check_open(), ctypes.byref(raw))
        return SimStatus(
            sim_ms=raw.sim_ms,
            main_pc=raw.main_pc,
            panel_pc=raw.panel_pc,
            main_fault_pc=raw.main_fault_pc,
            panel_fault_pc=raw.panel_fault_pc,
            main_fault_word=raw.main_fault_word,
            panel_fault_word=raw.panel_fault_word,
            main_status=raw.main_status,
            panel_status=raw.panel_status,
            panel_leds=raw.panel_leds,
            vdd_decivolts=raw.vdd_decivolts,
            lcd_write_count=raw.lcd_write_count,
            fram_read_count=raw.fram_read_count,
            fram_write_count=raw.fram_write_count,
            sci5_tx_total=raw.sci5_tx_total,
            sci4_panel_tx_total=raw.sci4_panel_tx_total,
            main_insns=raw.main_insns,
            panel_insns=raw.panel_insns,
            main_wdt_kicks=raw.main_wdt_kicks,
            panel_wdt_kicks=raw.panel_wdt_kicks,
            main_wdt_max_gap_ms=raw.main_wdt_max_gap_ms,
            panel_wdt_max_gap_ms=raw.panel_wdt_max_gap_ms,
            main_wdt_overflows=raw.main_wdt_overflows,
            panel_wdt_overflows=raw.panel_wdt_overflows,
            fc50_cmd_count=raw.fc50_cmd_count,
            main_wdt_enabled=bool(raw.main_wdt_enabled),
            panel_wdt_enabled=bool(raw.panel_wdt_enabled),
            fc50_attached=bool(raw.fc50_attached),
            fc50_wait_active=bool(raw.fc50_wait_active),
            sidetone_hz=raw.sidetone_hz,
            rf_scope_enabled=bool(raw.rf_scope_enabled),
            fc50_matched=bool(raw.fc50_matched),
            fc50_bypassed=bool(raw.fc50_bypassed),
            fc50_swr10=raw.fc50_swr10,
            fc50_mem_count=raw.fc50_mem_count,
            fc50_tune_count=raw.fc50_tune_count,
            atas_attached=bool(raw.atas_attached),
            atas_motor_dir=raw.atas_motor_dir,
            atas_pos_um=raw.atas_pos_um,
            atas_target_um=raw.atas_target_um,
            atas_swr10=raw.atas_swr10,
            atas_overcurrent=bool(raw.atas_overcurrent),
            atas_move_ms=raw.atas_move_ms,
        )

    def dsp_summary(self) -> DspSummary:
        raw = _CDspSummary()
        self._lib.ft891_sim_get_dsp_summary(self._check_open(), ctypes.byref(raw))
        rx = _CRxFilter()
        self._lib.ft891_sim_get_rx_filter(self._check_open(), ctypes.byref(rx))
        return DspSummary(
            version_major=raw.version_major,
            version_minor=raw.version_minor,
            link_ready=bool(raw.link_ready),
            tx_active=bool(raw.tx_active),
            rx_mode=raw.rx_mode,
            tx_mode=raw.tx_mode,
            agc_enable=bool(raw.agc_enable),
            agc_mode=raw.agc_mode,
            width_code=tuple(int(x) for x in raw.width_code),
            rx_if_shift=raw.rx_if_shift,
            tx_if_shift=raw.tx_if_shift,
            cw_pitch_10hz=raw.cw_pitch_10hz,
            dnr_level=raw.dnr_level,
            auto_notch=raw.auto_notch,
            manual_notch=raw.manual_notch,
            contour_freq=raw.contour_freq,
            contour_level=raw.contour_level,
            contour_width=raw.contour_width,
            apf=raw.apf,
            nb_cfg=raw.nb_cfg,
            nb_level=raw.nb_level,
            tx_proc_level=raw.tx_proc_level,
            cmd_count=raw.cmd_count,
            poll_count=raw.poll_count,
            rx_width_op=rx.width_op or None,
            rx_width_code=rx.width_code if rx.width_op else None,
            rx_rebuild_count=rx.rebuilds,
        )

    def dsp_rt_status(self) -> DspRtStatus:
        raw = _CDspRtStatus()
        self._lib.ft891_sim_get_dsp_rt_status(self._check_open(), ctypes.byref(raw))
        return DspRtStatus(
            attached=bool(raw.attached),
            in_reset=bool(raw.in_reset),
            cpu_status=int(raw.cpu_status),
            reached_main=bool(raw.reached_main),
            aot_active=bool(raw.aot_active),
            aot_cache_hit=bool(raw.aot_cache_hit),
            dvs_flash_guard=bool(raw.dvs_flash_guard),
            dvs_guard_trip=int(raw.dvs_guard_trip),
            pc=int(raw.pc),
            fault_pc=int(raw.fault_pc),
            fault_addr=int(raw.fault_addr),
            dvs_guard_pc=int(raw.dvs_guard_pc),
            dvs_guard_addr=int(raw.dvs_guard_addr),
            total_cycles=int(raw.total_cycles),
            active_cycles=int(raw.active_cycles),
            idle_cycles=int(raw.idle_cycles),
            megpd_sleep_cycles=int(raw.megpd_sleep_cycles),
            packets_executed=int(raw.packets_executed),
            int5_frames=int(raw.int5_frames),
            audio_frames_published=int(raw.audio_frames_published),
            audio_frames_consumed=int(raw.audio_frames_consumed),
            audio_frame_overruns=int(raw.audio_frame_overruns),
            emifa_writes=int(raw.emifa_writes),
            emifa_sbl_faults=int(raw.emifa_sbl_faults),
            uart_rx_count=int(raw.uart_rx_count),
            uart_tx_count=int(raw.uart_tx_count),
            spi1_transfers=int(raw.spi1_transfers),
            int5_count=int(raw.int5_count),
            int5_cycles_min=int(raw.int5_cycles_min),
            int5_cycles_max=int(raw.int5_cycles_max),
            int5_cycles_sum=int(raw.int5_cycles_sum),
            int5_overruns=int(raw.int5_overruns),
            frame4ms_count=int(raw.frame4ms_count),
            frame4ms_active_min=int(raw.frame4ms_active_min),
            frame4ms_active_max=int(raw.frame4ms_active_max),
            frame4ms_active_sum=int(raw.frame4ms_active_sum),
            frame4ms_overruns=int(raw.frame4ms_overruns),
            gp1_0_high_cycles=int(raw.gp1_0_high_cycles),
            gp1_1_high_cycles=int(raw.gp1_1_high_cycles),
            tx_audio_blocks=int(raw.tx_audio_blocks),
            tx_audio_checksum=int(raw.tx_audio_checksum),
        )

    def dvs_state(self) -> DvsState:
        raw = _CDvsState()
        self._lib.ft891_sim_get_dvs_state(self._check_open(), ctypes.byref(raw))
        return DvsState(
            mode=raw.mode,
            active_ch=raw.active_ch,
            empty_mask=raw.empty_mask,
            elapsed_ms=raw.elapsed_ms,
            remaining_ms=raw.remaining_ms,
            event_seq=raw.event_seq,
            duration_ms=tuple(int(raw.duration_ms[i]) for i in range(5)),
        )

    def dsp_log(self, max_entries: int = 64) -> list[DspCmd]:
        buf = (_CDspCmd * max_entries)()
        n = int(self._lib.ft891_sim_get_dsp_log(self._check_open(), buf, max_entries))
        return [
            DspCmd(op=buf[i].op, lo=buf[i].lo, hi=buf[i].hi, arg=buf[i].arg)
            for i in range(n)
        ]


def lcd_pixel(fb: bytes, x: int, y: int) -> bool:
    """Return True if LCD pixel (x, y) is lit in PANEL's 6x160 page framebuffer."""
    if not (0 <= x < LCD_WIDTH and 0 <= y < LCD_HEIGHT):
        return False
    page = y >> 3
    bit = y & 7
    return bool((fb[page * LCD_WIDTH + x] >> bit) & 1)


def lcd_region_popcount(fb: bytes, x0: int, y0: int, x1: int, y1: int) -> int:
    """Count lit pixels inside [x0, x1) x [y0, y1)."""
    count = 0
    for y in range(max(0, y0), min(LCD_HEIGHT, y1)):
        for x in range(max(0, x0), min(LCD_WIDTH, x1)):
            if lcd_pixel(fb, x, y):
                count += 1
    return count


def render_lcd_halfblocks(fb: bytes) -> list[str]:
    """Render 160x48 LCD framebuffer to 24 rows x 160 Unicode half-block chars."""
    glyphs = (" ", "▀", "▄", "█")
    rows: list[str] = []
    for y in range(0, LCD_HEIGHT, 2):
        chars = []
        for x in range(LCD_WIDTH):
            top = 1 if lcd_pixel(fb, x, y) else 0
            bot = 2 if lcd_pixel(fb, x, y + 1) else 0
            chars.append(glyphs[top | bot])
        rows.append("".join(chars))
    return rows


def render_lcd_braille(fb: bytes) -> list[str]:
    """Render 160x48 LCD framebuffer to 12 rows x 80 Unicode Braille chars (compact)."""
    # Braille dot bit offsets:
    # (0,0)=0x01, (0,1)=0x02, (0,2)=0x04, (0,3)=0x40
    # (1,0)=0x08, (1,1)=0x10, (1,2)=0x20, (1,3)=0x80
    dot_bits = (
        (0, 0, 0x01),
        (0, 1, 0x02),
        (0, 2, 0x04),
        (0, 3, 0x40),
        (1, 0, 0x08),
        (1, 1, 0x10),
        (1, 2, 0x20),
        (1, 3, 0x80),
    )
    rows: list[str] = []
    for y in range(0, LCD_HEIGHT, 4):
        chars = []
        for x in range(0, LCD_WIDTH, 2):
            bits = 0
            for dx, dy, mask in dot_bits:
                if lcd_pixel(fb, x + dx, y + dy):
                    bits |= mask
            chars.append(chr(0x2800 | bits))
        rows.append("".join(chars))
    return rows


def load_radio_images(
    main_path: Path,
    panel_path: Path,
    patch_paths: Sequence[Path] = (),
    *,
    profile: Mapping[str, Any] | Path | None = None,
    bindir: Path | None = None,
) -> tuple[bytes, bytes, list[str]]:
    """Load decoded MAIN + PANEL .bin images and optionally compose a patch stack."""
    main_bytes = Path(main_path).read_bytes()
    panel_bytes = Path(panel_path).read_bytes()
    applied: list[str] = []

    if patch_paths:
        from ft891study.patchsim import compose_stack

        profile_map: Mapping[str, Any] | None
        if isinstance(profile, (Path, str)):
            with Path(profile).open("rb") as fh:
                profile_map = tomllib.load(fh)
        else:
            profile_map = profile

        resolved_bindir = bindir
        if resolved_bindir is None:
            as_bin = shutil.which("h8300-elf-as")
            if as_bin:
                resolved_bindir = Path(as_bin).parent
        result = compose_stack(
            [Path(p) for p in patch_paths],
            {"main": main_bytes, "panel": panel_bytes},
            profile=profile_map,
            bindir=resolved_bindir,
        )
        main_bytes = result.images["main"]
        panel_bytes = result.images["panel"]
        applied = [spec.id for spec in result.specs]

    return main_bytes, panel_bytes, applied


def iter_key_names() -> Iterable[str]:
    return (k.name for k in Key)
