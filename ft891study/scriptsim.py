"""Declarative multi-tick scripted test runner for the virtual FT-891 simulator.

Executes `.sim.toml` operator-flow scripts (boot, key taps/holds/chords,
VFO/MULTI encoder turns, PTT, virtual meters, CAT commands, power-cycles,
FRAM/LCD snapshots, and RAM/FRAM/DSP/LED/LCD region assertions) against
user-supplied stock or patched MAIN + PANEL firmware images.
"""

from __future__ import annotations

import argparse
import json
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Sequence

from ft891study.radiosim import (
    FRAM_SIZE,
    LCD_HEIGHT,
    LCD_WIDTH,
    DspSummary,
    RadioSim,
    lcd_pixel,
    lcd_region_popcount,
    load_radio_images,
)


class ScriptAssertionError(AssertionError):
    """Raised when a declarative `.sim.toml` assertion step fails."""


@dataclass(frozen=True)
class StepRecord:
    index: int
    action: str
    label: str
    sim_ms: int
    detail: str = ""


@dataclass
class ScriptResult:
    name: str
    passed: bool
    sim_ms: int
    steps_run: int
    records: list[StepRecord] = field(default_factory=list)
    error: str | None = None
    dsp_rt: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "name": self.name,
            "passed": self.passed,
            "sim_ms": self.sim_ms,
            "steps_run": self.steps_run,
            "error": self.error,
            "records": [
                {
                    "index": r.index,
                    "action": r.action,
                    "label": r.label,
                    "sim_ms": r.sim_ms,
                    "detail": r.detail,
                }
                for r in self.records
            ],
        }
        if self.dsp_rt is not None:
            out["dsp_rt"] = self.dsp_rt
        return out


def _require_int(step: Mapping[str, Any], key: str, where: str) -> int:
    val = step.get(key)
    if not isinstance(val, int) or isinstance(val, bool):
        raise ValueError(f"{where}: expected integer for {key!r}")
    return val


def _optional_int(step: Mapping[str, Any], key: str, default: int, where: str) -> int:
    if key not in step:
        return default
    return _require_int(step, key, where)


def _require_str(step: Mapping[str, Any], key: str, where: str) -> str:
    val = step.get(key)
    if not isinstance(val, str) or not val:
        raise ValueError(f"{where}: expected non-empty string for {key!r}")
    return val


def _parse_rect(
    raw: Any, where: str, *, allow_none: bool = False
) -> tuple[int, int, int, int] | None:
    if raw is None and allow_none:
        return None
    if (
        not isinstance(raw, list)
        or len(raw) != 4
        or not all(isinstance(x, int) and not isinstance(x, bool) for x in raw)
    ):
        raise ValueError(f"{where}: rect must be [x0, y0, x1, y1] ints")
    x0, y0, x1, y1 = raw
    if not (0 <= x0 < x1 <= LCD_WIDTH and 0 <= y0 < y1 <= LCD_HEIGHT):
        raise ValueError(
            f"{where}: rect {raw!r} out of bounds for {LCD_WIDTH}x{LCD_HEIGHT} LCD"
        )
    return (x0, y0, x1, y1)


def _lcd_rect_diff(
    a: bytes, b: bytes, rect: tuple[int, int, int, int] | None = None
) -> int:
    if rect is None:
        return sum(1 for x, y in zip(a, b, strict=True) if x != y)
    x0, y0, x1, y1 = rect
    diffs = 0
    for y in range(y0, y1):
        for x in range(x0, x1):
            if lcd_pixel(a, x, y) != lcd_pixel(b, x, y):
                diffs += 1
    return diffs


def _check_byte_predicates(
    val: int, step: Mapping[str, Any], target_desc: str, where: str
) -> str:
    masked = val
    if "mask" in step:
        mask = _require_int(step, "mask", where)
        masked = val & mask
    checks: list[str] = []
    if "equals" in step:
        exp = _require_int(step, "equals", where)
        if masked != exp:
            raise ScriptAssertionError(
                f"{where}: {target_desc} = 0x{masked:02x} ({masked}), expected 0x{exp:02x} ({exp})"
            )
        checks.append(f"==0x{exp:02x}")
    if "not_equals" in step:
        bad = _require_int(step, "not_equals", where)
        if masked == bad:
            raise ScriptAssertionError(
                f"{where}: {target_desc} = 0x{masked:02x}, expected != 0x{bad:02x}"
            )
        checks.append(f"!=0x{bad:02x}")
    if "min" in step:
        lo = _require_int(step, "min", where)
        if masked < lo:
            raise ScriptAssertionError(
                f"{where}: {target_desc} = {masked}, expected >= {lo}"
            )
        checks.append(f">={lo}")
    if "max" in step:
        hi = _require_int(step, "max", where)
        if masked > hi:
            raise ScriptAssertionError(
                f"{where}: {target_desc} = {masked}, expected <= {hi}"
            )
        checks.append(f"<={hi}")
    if not checks:
        raise ValueError(
            f"{where}: byte assertion requires at least one of equals/not_equals/min/max"
        )
    return f"{target_desc}=0x{masked:02x} ({', '.join(checks)})"


def _assert_dsp_commands(
    sim: RadioSim,
    step: Mapping[str, Any],
    snapshots: Mapping[str, DspSummary],
    where: str,
) -> str:
    """Compare an exact, ordered projection of complete SCI2 commands, not polls."""
    name = _require_str(step, "since", where)
    if name not in snapshots:
        raise ValueError(f"{where}: unknown DSP snapshot {name!r} in this power cycle")
    ops = step.get("ops")
    if (
        not isinstance(ops, list)
        or not ops
        or not all(type(op) is int and 0 <= op < 0x80 for op in ops)
    ):
        raise ValueError(f"{where}: ops must be a nonempty list of 7-bit command IDs")
    expected = step.get("equals")
    if not isinstance(expected, list) or not all(
        isinstance(pair, list)
        and len(pair) == 2
        and type(pair[0]) is int
        and pair[0] in ops
        and type(pair[1]) is int
        and 0 <= pair[1] <= 0xFFFF
        for pair in expected
    ):
        raise ValueError(
            f"{where}: equals must list [selected opcode, uint16 argument] pairs"
        )

    current = sim.dsp_summary()
    count = current.cmd_count - snapshots[name].cmd_count
    log = sim.dsp_log()
    # Check before filtering: the missing prefix could contain a forbidden op.
    if not 0 <= count <= len(log):
        raise ScriptAssertionError(
            f"{where}: incomplete DSP history since {name!r} ({count} commands, "
            f"{len(log)} retained); move the snapshot closer"
        )
    window = log[len(log) - count :]
    actual = [[cmd.op, cmd.arg] for cmd in window if cmd.op in ops]
    if actual != expected:
        raise ScriptAssertionError(
            f"{where}: DSP commands since {name!r}: got {actual}, expected {expected}"
        )
    detail = f"{len(actual)} matching commands out of {count} since {name!r}"
    if "rx_rebuilds" in step:
        want = _require_int(step, "rx_rebuilds", where)
        delta = current.rx_rebuild_count - snapshots[name].rx_rebuild_count
        if delta != want:
            raise ScriptAssertionError(
                f"{where}: predicted {delta} RX filter rebuilds, expected {want}"
            )
        detail += f", {delta} predicted RX filter rebuilds"
    return detail


def load_script(path: Path) -> dict[str, Any]:
    with Path(path).open("rb") as fh:
        data = tomllib.load(fh)
    if not isinstance(data.get("step"), list) or not data["step"]:
        raise ValueError(f"{path}: script must define at least one [[step]]")
    return data


_READ_ONLY_ACTIONS = frozenset(
    {
        "snapshot_dsp",
        "snapshot_lcd",
        "save_fram",
        "assert_dsp_commands",
        "assert_main_ram",
        "assert_panel_ram",
        "assert_fram",
        "assert_dsp",
        "assert_dsp_rt",
        "assert_leds",
        "assert_wdt",
        "assert_fc50",
        "assert_atas",
        "assert_lcd_region",
        "assert_lcd_changed",
        "assert_lcd_unchanged",
    }
)


def run_script(
    sim: RadioSim,
    script: Mapping[str, Any],
    *,
    boot_cache: dict[tuple[int, int], tuple[bytes, int]] | None = None,
) -> ScriptResult:
    """Run a parsed `.sim.toml` script dict against an already-initialized RadioSim."""
    name = str(script.get("name", "unnamed"))
    steps = script.get("step")
    if not isinstance(steps, list):
        raise ValueError("script must contain a 'step' list")

    dsp_snaps: dict[str, DspSummary] = {}
    lcd_snaps: dict[str, bytes] = {}
    fram_snaps: dict[str, bytes] = {}
    meter_state: dict[str, int] = {
        "smeter": 0x20,
        "vdd_adc": 0x8A,
        "fwd_power": 0x80,
        "rev_power": 0x08,
        "alc": 0x40,
        "id_current": 0x50,
        "tx_comp": 0x00,
    }
    records: list[StepRecord] = []
    # Only cache/reuse cold boots before any state-mutating action has run.
    cold_unmutated = boot_cache is not None and sim.status().sim_ms == 0

    try:
        for idx, raw_step in enumerate(steps):
            if not isinstance(raw_step, Mapping):
                raise ValueError(f"step[{idx}]: expected table")
            action = _require_str(raw_step, "action", f"step[{idx}]")
            label = str(raw_step.get("label", action))
            where = f"step[{idx}] ({label})"
            detail = ""

            if action == "boot":
                timeout = _optional_int(raw_step, "timeout_ms", 4500, where)
                poll = _optional_int(raw_step, "poll_ms", 100, where)
                if timeout < 0:
                    raise ValueError(f"{where}: timeout_ms must be >= 0")
                if poll <= 0:
                    raise ValueError(f"{where}: poll_ms must be > 0")
                cache_key = (timeout, poll)
                cached = (
                    boot_cache.get(cache_key)
                    if cold_unmutated and boot_cache is not None
                    else None
                )
                if cached is not None:
                    snapshot, elapsed = cached
                    sim.restore(snapshot)
                else:
                    elapsed = sim.boot_to_operating(timeout_ms=timeout, poll_ms=poll)
                dsp = sim.dsp_summary()
                st = sim.status()
                tx_seq = sim.read_main_ram(0xFF23FC)
                if not (dsp.link_ready and st.lcd_write_count > 0 and tx_seq == 0):
                    raise ScriptAssertionError(
                        f"{where}: boot timed out after {elapsed} ms "
                        f"(dsp.link_ready={dsp.link_ready}, "
                        f"lcd_write_count={st.lcd_write_count}, "
                        f"tx_rx_seq_state={tx_seq})"
                    )
                if cached is None and cold_unmutated and boot_cache is not None:
                    boot_cache[cache_key] = (sim.snapshot(), elapsed)
                cold_unmutated = False
                detail = f"booted in {elapsed} ms"
            elif action == "step_ms":
                ms = _require_int(raw_step, "ms", where)
                if ms < 0:
                    raise ValueError(f"{where}: ms must be >= 0")
                sim.step_ms(ms)
                detail = f"+{ms} ms"
            elif action == "key_down":
                key = _require_str(raw_step, "key", where)
                sim.key_down(key)
                detail = f"down {key}"
            elif action == "key_up":
                key = _require_str(raw_step, "key", where)
                sim.key_up(key)
                detail = f"up {key}"
            elif action == "key_tap":
                key = _require_str(raw_step, "key", where)
                hold_ms = _optional_int(raw_step, "hold_ms", 80, where)
                settle_ms = _optional_int(raw_step, "settle_ms", 100, where)
                sim.key_tap(key, hold_ms=hold_ms, settle_ms=settle_ms)
                detail = f"tap {key} ({hold_ms}+{settle_ms} ms)"
            elif action == "key_hold":
                key = _require_str(raw_step, "key", where)
                hold_ms = _optional_int(raw_step, "hold_ms", 1200, where)
                settle_ms = _optional_int(raw_step, "settle_ms", 120, where)
                sim.key_hold(key, hold_ms=hold_ms, settle_ms=settle_ms)
                detail = f"hold {key} ({hold_ms}+{settle_ms} ms)"
            elif action == "key_chord":
                held_key = _require_str(raw_step, "held_key", where)
                second_key = _require_str(raw_step, "second_key", where)
                pre_ms = _optional_int(raw_step, "pre_hold_ms", 300, where)
                chord_ms = _optional_int(raw_step, "chord_ms", 100, where)
                settle_ms = _optional_int(raw_step, "settle_ms", 120, where)
                sim.key_chord(
                    held_key,
                    second_key,
                    pre_hold_ms=pre_ms,
                    chord_ms=chord_ms,
                    settle_ms=settle_ms,
                )
                detail = f"chord {held_key}+{second_key}"
            elif action == "turn_main_dial":
                steps_n = _require_int(raw_step, "steps", where)
                step_ms = _optional_int(raw_step, "step_ms", 15, where)
                sim.turn_main_dial(steps_n, step_ms=step_ms)
                detail = f"dial {steps_n:+d}"
            elif action == "turn_multi":
                detents = _require_int(raw_step, "detents", where)
                step_ms = _optional_int(raw_step, "step_ms", 35, where)
                sim.turn_multi(detents, step_ms=step_ms)
                detail = f"multi {detents:+d}"
            elif action == "turn_enc3":
                steps_n = _require_int(raw_step, "steps", where)
                step_ms = _optional_int(raw_step, "step_ms", 35, where)
                sim.turn_enc3(steps_n, step_ms=step_ms)
                detail = f"enc3 {steps_n:+d}"
            elif action == "set_af_pot":
                val = _require_int(raw_step, "value", where)
                sim.set_af_pot(val)
                detail = f"af_pot={val}"
            elif action == "set_ptt":
                mic = bool(raw_step.get("mic", False))
                data = bool(raw_step.get("data", False))
                sim.set_ptt(mic=mic, data=data)
                detail = f"ptt mic={int(mic)} data={int(data)}"
            elif action == "set_cw_key":
                dot = bool(raw_step.get("dot", False))
                dash = bool(raw_step.get("dash", False))
                tx_req = bool(raw_step.get("tx_req", False))
                sim.set_cw_key(dot=dot, dash=dash, tx_req=tx_req)
                detail = f"cw dot={int(dot)} dash={int(dash)} tx_req={int(tx_req)}"
            elif action == "set_fc50":
                attached = bool(raw_step.get("attached", True))
                wait_ms = _optional_int(raw_step, "wait_ms", 250, where)
                sim.set_fc50(attached=attached, wait_ms=wait_ms)
                detail = f"fc50 attached={int(attached)} wait_ms={wait_ms}"
            elif action == "set_fc50_load":
                ant_swr = _optional_int(raw_step, "antenna_swr10", 32, where)
                match_swr = _optional_int(raw_step, "matched_swr10", 11, where)
                tune_ms = _optional_int(raw_step, "tune_ms", 800, where)
                sim.set_fc50_load(
                    antenna_swr10=ant_swr,
                    matched_swr10=match_swr,
                    tune_ms=tune_ms,
                )
                detail = (
                    f"fc50 load ant={ant_swr / 10:.1f}:1 "
                    f"matched={match_swr / 10:.1f}:1 tune_ms={tune_ms}"
                )
            elif action == "set_atas":
                attached = bool(raw_step.get("attached", True))
                pos_um = _optional_int(raw_step, "pos_um", -1, where)
                min_swr10 = _optional_int(raw_step, "min_swr10", 12, where)
                coast_ms = _optional_int(raw_step, "coast_ms", 45, where)
                overcurrent = bool(raw_step.get("overcurrent", False))
                sim.set_atas(
                    attached=attached,
                    pos_um=pos_um,
                    min_swr10=min_swr10,
                    coast_ms=coast_ms,
                    overcurrent=overcurrent,
                )
                detail = (
                    f"atas attached={int(attached)} pos_um={pos_um} "
                    f"min_swr={min_swr10 / 10:.1f}:1 coast_ms={coast_ms} "
                    f"oc={int(overcurrent)}"
                )
            elif action == "set_wdt_timeout":
                main_ms = _optional_int(raw_step, "main_ms", 0, where)
                panel_ms = _optional_int(raw_step, "panel_ms", 0, where)
                sim.set_wdt_timeout(main_ms=main_ms, panel_ms=panel_ms)
                detail = f"wdt_timeout main={main_ms}ms panel={panel_ms}ms"
            elif action == "set_meters":
                for mk in tuple(meter_state.keys()):
                    if mk in raw_step:
                        meter_state[mk] = _require_int(raw_step, mk, where)
                sim.set_meters(**meter_state)
                detail = "meters updated"
            elif action == "set_dvs_playback":
                duration_ms = _optional_int(raw_step, "duration_ms", 0, where)
                empty_mask = _optional_int(raw_step, "empty_mask", 0, where)
                sim.set_dvs_playback(duration_ms, empty_mask)
                detail = f"dvs duration_ms={duration_ms} empty_mask={empty_mask:#x}"
            elif action == "cat":
                cmd = _require_str(raw_step, "cmd", where)
                wait_ms = _optional_int(raw_step, "wait_ms", 80, where)
                reply = sim.cat(cmd, wait_ms=wait_ms)
                detail = f"{cmd} -> {reply!r}"
            elif action == "power_cycle":
                seed = bool(raw_step.get("seed_power_on", True))
                sim.power_cycle(seed_power_on=seed)
                dsp_snaps.clear()
                detail = "power-cycled"
            elif action == "snapshot_dsp":
                snap_name = _require_str(raw_step, "name", where)
                dsp_snaps[snap_name] = sim.dsp_summary()
                detail = f"saved DSP command position {snap_name!r}"
            elif action == "assert_dsp_commands":
                detail = _assert_dsp_commands(sim, raw_step, dsp_snaps, where)
            elif action == "snapshot_lcd":
                snap_name = _require_str(raw_step, "name", where)
                lcd_snaps[snap_name] = sim.lcd_bytes()
                detail = f"saved lcd snapshot {snap_name!r}"
            elif action == "save_fram":
                snap_name = _require_str(raw_step, "name", where)
                fram_snaps[snap_name] = sim.fram_bytes()
                detail = f"saved fram snapshot {snap_name!r}"
            elif action == "load_fram":
                snap_name = _require_str(raw_step, "name", where)
                if snap_name not in fram_snaps:
                    raise ValueError(f"{where}: unknown fram snapshot {snap_name!r}")
                sim.load_fram(fram_snaps[snap_name])
                detail = f"loaded fram snapshot {snap_name!r}"
            elif action == "assert_cat":
                cmd = _require_str(raw_step, "cmd", where)
                wait_ms = _optional_int(raw_step, "wait_ms", 80, where)
                reply = sim.cat(cmd, wait_ms=wait_ms)
                checked = False
                if "equals" in raw_step:
                    # A successful CAT setter can be silent while a rejected one replies.
                    exp = raw_step["equals"]
                    if not isinstance(exp, str):
                        raise ValueError(f"{where}: expected string for 'equals'")
                    if reply != exp:
                        raise ScriptAssertionError(
                            f"{where}: CAT {cmd!r} replied {reply!r}, expected {exp!r}"
                        )
                    checked = True
                if "startswith" in raw_step:
                    pref = _require_str(raw_step, "startswith", where)
                    if not reply.startswith(pref):
                        raise ScriptAssertionError(
                            f"{where}: CAT {cmd!r} replied {reply!r}, expected prefix {pref!r}"
                        )
                    checked = True
                if "contains" in raw_step:
                    sub = _require_str(raw_step, "contains", where)
                    if sub not in reply:
                        raise ScriptAssertionError(
                            f"{where}: CAT {cmd!r} replied {reply!r}, expected substring {sub!r}"
                        )
                    checked = True
                if not checked:
                    raise ValueError(
                        f"{where}: assert_cat requires equals, startswith, or contains"
                    )
                detail = f"{cmd} -> {reply!r}"
            elif action == "assert_main_ram":
                addr = _require_int(raw_step, "addr", where)
                if not (0xFF0000 <= addr < 0xFFC000):
                    raise ValueError(
                        f"{where}: MAIN RAM addr 0x{addr:x} out of range 0xff0000..0xffbfff"
                    )
                val = sim.read_main_ram(addr)
                detail = _check_byte_predicates(
                    val, raw_step, f"MAIN[0x{addr:06x}]", where
                )
            elif action == "assert_panel_ram":
                addr = _require_int(raw_step, "addr", where)
                if not (0xFF0000 <= addr < 0xFFC000):
                    raise ValueError(
                        f"{where}: PANEL RAM addr 0x{addr:x} out of range 0xff0000..0xffbfff"
                    )
                val = sim.read_panel_ram(addr)
                detail = _check_byte_predicates(
                    val, raw_step, f"PANEL[0x{addr:06x}]", where
                )
            elif action == "assert_fram":
                addr = _require_int(raw_step, "addr", where)
                if not (0 <= addr < FRAM_SIZE):
                    raise ValueError(f"{where}: FRAM addr 0x{addr:x} out of range")
                val = sim.fram_bytes()[addr]
                detail = _check_byte_predicates(
                    val, raw_step, f"FRAM[0x{addr:04x}]", where
                )
            elif action == "assert_dsp":
                dsp = sim.dsp_summary()
                checked_fields: list[str] = []
                for fld in (
                    "link_ready",
                    "tx_active",
                    "rx_mode",
                    "rx_mode_name",
                    "rx_width_op",
                    "rx_width_code",
                    "tx_mode",
                    "tx_mode_name",
                    "cw_pitch_10hz",
                    "dnr_level",
                    "auto_notch",
                    "manual_notch",
                ):
                    if fld in raw_step:
                        got = getattr(dsp, fld)
                        exp = raw_step[fld]
                        if got != exp:
                            raise ScriptAssertionError(
                                f"{where}: dsp.{fld} = {got!r}, expected {exp!r}"
                            )
                        checked_fields.append(f"{fld}={got!r}")
                if "min_cmd_count" in raw_step:
                    min_c = _require_int(raw_step, "min_cmd_count", where)
                    if dsp.cmd_count < min_c:
                        raise ScriptAssertionError(
                            f"{where}: dsp.cmd_count = {dsp.cmd_count}, expected >= {min_c}"
                        )
                    checked_fields.append(f"cmds={dsp.cmd_count}>={min_c}")
                if "saw_op" in raw_step:
                    want_op = _require_int(raw_step, "saw_op", where)
                    ops = {e.op for e in sim.dsp_log()}
                    if want_op not in ops:
                        raise ScriptAssertionError(
                            f"{where}: DSP opcode 0x{want_op:02x} not found in recent log"
                        )
                    checked_fields.append(f"saw_op=0x{want_op:02x}")
                if not checked_fields:
                    raise ValueError(
                        f"{where}: assert_dsp requires at least one DSP field predicate"
                    )
                detail = ", ".join(checked_fields)
            elif action == "assert_dsp_rt":
                rt = sim.dsp_rt_status()
                checked_rt: list[str] = []
                for fld in (
                    "attached",
                    "reached_main",
                    "aot_active",
                    "dvs_flash_guard",
                ):
                    if fld in raw_step:
                        got = getattr(rt, fld)
                        exp = bool(raw_step[fld])
                        if got != exp:
                            raise ScriptAssertionError(
                                f"{where}: dsp_rt.{fld} = {got!r}, expected {exp!r}"
                            )
                        checked_rt.append(f"{fld}={got!r}")
                for fld in (
                    "emifa_writes",
                    "emifa_sbl_faults",
                    "audio_frame_overruns",
                    "int5_overruns",
                    "frame4ms_overruns",
                ):
                    if fld in raw_step:
                        got = getattr(rt, fld)
                        exp = _require_int(raw_step, fld, where)
                        if got != exp:
                            raise ScriptAssertionError(
                                f"{where}: dsp_rt.{fld} = {got}, expected {exp}"
                            )
                        checked_rt.append(f"{fld}={got}")
                for key, fld in (
                    ("min_total_cycles", "total_cycles"),
                    ("min_int5_frames", "int5_frames"),
                    ("min_megpd_sleep_cycles", "megpd_sleep_cycles"),
                    ("min_uart_rx_count", "uart_rx_count"),
                    ("min_uart_tx_count", "uart_tx_count"),
                ):
                    if key in raw_step:
                        lo = _require_int(raw_step, key, where)
                        got = getattr(rt, fld)
                        if got < lo:
                            raise ScriptAssertionError(
                                f"{where}: dsp_rt.{fld} = {got}, expected >= {lo}"
                            )
                        checked_rt.append(f"{fld}={got}>={lo}")
                if not checked_rt:
                    raise ValueError(
                        f"{where}: assert_dsp_rt requires at least one predicate"
                    )
                detail = ", ".join(checked_rt)
            elif action == "assert_leds":
                st = sim.status()
                checked_leds: list[str] = []
                if "tx" in raw_step:
                    exp_tx = bool(raw_step["tx"])
                    if st.tx_led != exp_tx:
                        raise ScriptAssertionError(
                            f"{where}: tx_led = {st.tx_led}, expected {exp_tx}"
                        )
                    checked_leds.append(f"tx={st.tx_led}")
                if "rx" in raw_step:
                    exp_rx = bool(raw_step["rx"])
                    if st.rx_led != exp_rx:
                        raise ScriptAssertionError(
                            f"{where}: rx_led = {st.rx_led}, expected {exp_rx}"
                        )
                    checked_leds.append(f"rx={st.rx_led}")
                if "raw" in raw_step:
                    exp_raw = _require_int(raw_step, "raw", where)
                    if st.panel_leds != exp_raw:
                        raise ScriptAssertionError(
                            f"{where}: panel_leds = 0x{st.panel_leds:02x}, expected 0x{exp_raw:02x}"
                        )
                    checked_leds.append(f"raw=0x{st.panel_leds:02x}")
                if not checked_leds:
                    raise ValueError(
                        f"{where}: assert_leds requires tx, rx, or raw predicate"
                    )
                detail = ", ".join(checked_leds)
            elif action == "assert_wdt":
                st = sim.status()
                checked_wdt: list[str] = []
                if "main_enabled" in raw_step:
                    exp = bool(raw_step["main_enabled"])
                    if st.main_wdt_enabled != exp:
                        raise ScriptAssertionError(
                            f"{where}: main_wdt_enabled = {st.main_wdt_enabled}, expected {exp}"
                        )
                    checked_wdt.append(f"main_en={st.main_wdt_enabled}")
                if "panel_enabled" in raw_step:
                    exp = bool(raw_step["panel_enabled"])
                    if st.panel_wdt_enabled != exp:
                        raise ScriptAssertionError(
                            f"{where}: panel_wdt_enabled = {st.panel_wdt_enabled}, expected {exp}"
                        )
                    checked_wdt.append(f"panel_en={st.panel_wdt_enabled}")
                if "min_main_kicks" in raw_step:
                    lo = _require_int(raw_step, "min_main_kicks", where)
                    if st.main_wdt_kicks < lo:
                        raise ScriptAssertionError(
                            f"{where}: main_wdt_kicks = {st.main_wdt_kicks}, expected >= {lo}"
                        )
                    checked_wdt.append(f"main_kicks={st.main_wdt_kicks}>={lo}")
                if "min_panel_kicks" in raw_step:
                    lo = _require_int(raw_step, "min_panel_kicks", where)
                    if st.panel_wdt_kicks < lo:
                        raise ScriptAssertionError(
                            f"{where}: panel_wdt_kicks = {st.panel_wdt_kicks}, expected >= {lo}"
                        )
                    checked_wdt.append(f"panel_kicks={st.panel_wdt_kicks}>={lo}")
                if "max_main_gap_ms" in raw_step:
                    hi = _require_int(raw_step, "max_main_gap_ms", where)
                    if st.main_wdt_max_gap_ms > hi:
                        raise ScriptAssertionError(
                            f"{where}: main_wdt_max_gap_ms = {st.main_wdt_max_gap_ms}, expected <= {hi}"
                        )
                    checked_wdt.append(f"main_gap={st.main_wdt_max_gap_ms}<={hi}")
                if "max_panel_gap_ms" in raw_step:
                    hi = _require_int(raw_step, "max_panel_gap_ms", where)
                    if st.panel_wdt_max_gap_ms > hi:
                        raise ScriptAssertionError(
                            f"{where}: panel_wdt_max_gap_ms = {st.panel_wdt_max_gap_ms}, expected <= {hi}"
                        )
                    checked_wdt.append(f"panel_gap={st.panel_wdt_max_gap_ms}<={hi}")
                if "main_overflows" in raw_step:
                    exp = _require_int(raw_step, "main_overflows", where)
                    if st.main_wdt_overflows != exp:
                        raise ScriptAssertionError(
                            f"{where}: main_wdt_overflows = {st.main_wdt_overflows}, expected {exp}"
                        )
                    checked_wdt.append(f"main_ovf={st.main_wdt_overflows}")
                if "panel_overflows" in raw_step:
                    exp = _require_int(raw_step, "panel_overflows", where)
                    if st.panel_wdt_overflows != exp:
                        raise ScriptAssertionError(
                            f"{where}: panel_wdt_overflows = {st.panel_wdt_overflows}, expected {exp}"
                        )
                    checked_wdt.append(f"panel_ovf={st.panel_wdt_overflows}")
                if not checked_wdt:
                    raise ValueError(
                        f"{where}: assert_wdt requires at least one WDT predicate"
                    )
                detail = ", ".join(checked_wdt)
            elif action == "assert_fc50":
                st = sim.status()
                checked_fc: list[str] = []
                if "attached" in raw_step:
                    exp = bool(raw_step["attached"])
                    if st.fc50_attached != exp:
                        raise ScriptAssertionError(
                            f"{where}: fc50_attached = {st.fc50_attached}, expected {exp}"
                        )
                    checked_fc.append(f"attached={st.fc50_attached}")
                if "wait_active" in raw_step:
                    exp = bool(raw_step["wait_active"])
                    if st.fc50_wait_active != exp:
                        raise ScriptAssertionError(
                            f"{where}: fc50_wait_active = {st.fc50_wait_active}, expected {exp}"
                        )
                    checked_fc.append(f"wait={st.fc50_wait_active}")
                if "min_cmd_count" in raw_step:
                    lo = _require_int(raw_step, "min_cmd_count", where)
                    if st.fc50_cmd_count < lo:
                        raise ScriptAssertionError(
                            f"{where}: fc50_cmd_count = {st.fc50_cmd_count}, expected >= {lo}"
                        )
                    checked_fc.append(f"cmds={st.fc50_cmd_count}>={lo}")
                if "matched" in raw_step:
                    exp = bool(raw_step["matched"])
                    if st.fc50_matched != exp:
                        raise ScriptAssertionError(
                            f"{where}: fc50_matched = {st.fc50_matched}, expected {exp}"
                        )
                    checked_fc.append(f"matched={st.fc50_matched}")
                if "bypassed" in raw_step:
                    exp = bool(raw_step["bypassed"])
                    if st.fc50_bypassed != exp:
                        raise ScriptAssertionError(
                            f"{where}: fc50_bypassed = {st.fc50_bypassed}, expected {exp}"
                        )
                    checked_fc.append(f"bypassed={st.fc50_bypassed}")
                if "min_tune_count" in raw_step:
                    lo = _require_int(raw_step, "min_tune_count", where)
                    if st.fc50_tune_count < lo:
                        raise ScriptAssertionError(
                            f"{where}: fc50_tune_count = {st.fc50_tune_count}, expected >= {lo}"
                        )
                    checked_fc.append(f"tunes={st.fc50_tune_count}>={lo}")
                if "min_mem_count" in raw_step:
                    lo = _require_int(raw_step, "min_mem_count", where)
                    if st.fc50_mem_count < lo:
                        raise ScriptAssertionError(
                            f"{where}: fc50_mem_count = {st.fc50_mem_count}, expected >= {lo}"
                        )
                    checked_fc.append(f"mem={st.fc50_mem_count}>={lo}")
                if "max_swr10" in raw_step:
                    hi = _require_int(raw_step, "max_swr10", where)
                    if st.fc50_swr10 > hi:
                        raise ScriptAssertionError(
                            f"{where}: fc50_swr10 = {st.fc50_swr10}, expected <= {hi}"
                        )
                    checked_fc.append(f"swr10={st.fc50_swr10}<={hi}")
                if not checked_fc:
                    raise ValueError(
                        f"{where}: assert_fc50 requires at least one FC-50 predicate"
                    )
                detail = ", ".join(checked_fc)
            elif action == "assert_atas":
                st = sim.status()
                checked_at: list[str] = []
                if "attached" in raw_step:
                    exp = bool(raw_step["attached"])
                    if st.atas_attached != exp:
                        raise ScriptAssertionError(
                            f"{where}: atas_attached = {st.atas_attached}, expected {exp}"
                        )
                    checked_at.append(f"attached={st.atas_attached}")
                if "motor_dir" in raw_step:
                    exp = _require_int(raw_step, "motor_dir", where)
                    if st.atas_motor_dir != exp:
                        raise ScriptAssertionError(
                            f"{where}: atas_motor_dir = {st.atas_motor_dir}, expected {exp}"
                        )
                    checked_at.append(f"dir={st.atas_motor_dir}")
                if "max_swr10" in raw_step:
                    hi = _require_int(raw_step, "max_swr10", where)
                    if st.atas_swr10 > hi:
                        raise ScriptAssertionError(
                            f"{where}: atas_swr10 = {st.atas_swr10}, expected <= {hi}"
                        )
                    checked_at.append(f"swr10={st.atas_swr10}<={hi}")
                if "min_swr10" in raw_step:
                    lo = _require_int(raw_step, "min_swr10", where)
                    if st.atas_swr10 < lo:
                        raise ScriptAssertionError(
                            f"{where}: atas_swr10 = {st.atas_swr10}, expected >= {lo}"
                        )
                    checked_at.append(f"swr10={st.atas_swr10}>={lo}")
                if "min_move_ms" in raw_step:
                    lo = _require_int(raw_step, "min_move_ms", where)
                    if st.atas_move_ms < lo:
                        raise ScriptAssertionError(
                            f"{where}: atas_move_ms = {st.atas_move_ms}, expected >= {lo}"
                        )
                    checked_at.append(f"move_ms={st.atas_move_ms}>={lo}")
                if "overcurrent" in raw_step:
                    exp = bool(raw_step["overcurrent"])
                    if st.atas_overcurrent != exp:
                        raise ScriptAssertionError(
                            f"{where}: atas_overcurrent = {st.atas_overcurrent}, expected {exp}"
                        )
                    checked_at.append(f"oc={st.atas_overcurrent}")
                if not checked_at:
                    raise ValueError(
                        f"{where}: assert_atas requires at least one ATAS predicate"
                    )
                detail = ", ".join(checked_at)
            elif action == "assert_lcd_region":
                rect = _parse_rect(raw_step.get("rect"), where)
                assert rect is not None
                fb = sim.lcd_bytes()
                px = lcd_region_popcount(fb, *rect)
                checked = False
                if "equals_pixels" in raw_step:
                    exp = _require_int(raw_step, "equals_pixels", where)
                    if px != exp:
                        raise ScriptAssertionError(
                            f"{where}: LCD rect {list(rect)} popcount={px}, expected {exp}"
                        )
                    checked = True
                if "min_pixels" in raw_step:
                    lo = _require_int(raw_step, "min_pixels", where)
                    if px < lo:
                        raise ScriptAssertionError(
                            f"{where}: LCD rect {list(rect)} popcount={px}, expected >= {lo}"
                        )
                    checked = True
                if "max_pixels" in raw_step:
                    hi = _require_int(raw_step, "max_pixels", where)
                    if px > hi:
                        raise ScriptAssertionError(
                            f"{where}: LCD rect {list(rect)} popcount={px}, expected <= {hi}"
                        )
                    checked = True
                if not checked:
                    raise ValueError(
                        f"{where}: assert_lcd_region requires equals_pixels, min_pixels, or max_pixels"
                    )
                detail = f"rect {list(rect)} px={px}"
            elif action in ("assert_lcd_changed", "assert_lcd_unchanged"):
                snap_name = _require_str(raw_step, "against", where)
                if snap_name not in lcd_snaps:
                    raise ValueError(f"{where}: unknown lcd snapshot {snap_name!r}")
                rect = _parse_rect(raw_step.get("rect"), where, allow_none=True)
                diffs = _lcd_rect_diff(lcd_snaps[snap_name], sim.lcd_bytes(), rect)
                if action == "assert_lcd_changed" and diffs == 0:
                    raise ScriptAssertionError(
                        f"{where}: LCD did not change relative to {snap_name!r} (rect={rect})"
                    )
                if action == "assert_lcd_unchanged" and diffs != 0:
                    raise ScriptAssertionError(
                        f"{where}: LCD changed by {diffs} pixels/bytes relative to {snap_name!r} (rect={rect})"
                    )
                detail = f"diff vs {snap_name!r} = {diffs}"
            else:
                raise ValueError(f"{where}: unknown script action {action!r}")

            if action != "boot" and action not in _READ_ONLY_ACTIONS:
                cold_unmutated = False

            records.append(
                StepRecord(
                    index=idx,
                    action=action,
                    label=label,
                    sim_ms=sim.status().sim_ms,
                    detail=detail,
                )
            )
    except Exception as exc:
        rt_dict = None
        try:
            rt = sim.dsp_rt_status()
            if getattr(rt, "attached", False):
                rt_dict = rt.to_dict()
        except Exception:
            rt_dict = None
        return ScriptResult(
            name=name,
            passed=False,
            sim_ms=sim.status().sim_ms,
            steps_run=len(records),
            records=records,
            error=str(exc),
            dsp_rt=rt_dict,
        )

    rt_dict = None
    try:
        rt = sim.dsp_rt_status()
        if getattr(rt, "attached", False):
            rt_dict = rt.to_dict()
    except Exception:
        rt_dict = None
    return ScriptResult(
        name=name,
        passed=True,
        sim_ms=sim.status().sim_ms,
        steps_run=len(records),
        records=records,
        dsp_rt=rt_dict,
    )


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Run declarative .sim.toml multi-tick test scripts on the virtual FT-891."
    )
    p.add_argument(
        "--main",
        required=True,
        type=Path,
        help="Decoded MAIN 01-10 .bin image (user-supplied).",
    )
    p.add_argument(
        "--panel",
        required=True,
        type=Path,
        help="Decoded PANEL 01-01 .bin image (user-supplied).",
    )
    p.add_argument(
        "--dsp",
        type=Path,
        default=None,
        help="Optional DSP 02-05 .dat boot-table or decoded 256 KiB L2 .bin image (enables always-on Tri-MCU).",
    )
    p.add_argument(
        "--no-aot",
        action="store_true",
        help="Disable automatic native Tier 3 AOT for the real C6746 DSP (use C99 interpreter).",
    )
    p.add_argument(
        "--dsp-wav-in",
        type=Path,
        default=None,
        help="Optional RIFF WAV file injected into real DSP McASP0 RX (resampled to 96 kHz).",
    )
    p.add_argument(
        "--dsp-wav-out",
        type=Path,
        default=None,
        help="Optional output RIFF WAV path capturing real DSP 96 kHz McASP0 TX AF audio.",
    )
    p.add_argument(
        "--dsp-wav-bits",
        type=int,
        choices=(16, 24),
        default=16,
        help="Bit depth for --dsp-wav-out (16 or 24, default 16).",
    )
    p.add_argument(
        "--dsp-wav-out-stereo",
        action="store_true",
        help="Write stereo [slot0, slot1] WAV for --dsp-wav-out (default mono slot0).",
    )
    p.add_argument(
        "--dsp-fail-on-overrun",
        action="store_true",
        help="Fail the run if the real C6746 DSP reports any audio/INT5/4ms CPU-budget overrun.",
    )
    p.add_argument(
        "--allow-dvs-flash",
        action="store_true",
        help="Opt out of default fail-loudly DVS NOR flash guards (SBL stays protected).",
    )
    p.add_argument(
        "--patch",
        action="append",
        default=[],
        type=Path,
        help="Optional patch.toml directory/file or 891flash .patch.json (repeatable).",
    )
    p.add_argument(
        "--profile",
        type=Path,
        default=None,
        help="Optional stock profile TOML file (defaults to data/stock-2022-12.toml).",
    )
    p.add_argument(
        "--script",
        action="append",
        required=True,
        type=Path,
        help="Path to a .sim.toml multi-tick test script (repeatable).",
    )
    p.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON summary.",
    )
    return p


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    main_img, panel_img, applied = load_radio_images(
        args.main, args.panel, args.patch, profile=args.profile
    )
    dsp_img = args.dsp.read_bytes() if args.dsp is not None else None
    sim_kwargs: dict[str, Any] = {
        "dsp_image": dsp_img,
        "dsp_aot": not args.no_aot,
        "dsp_allow_dvs_flash": args.allow_dvs_flash,
        "dsp_fail_on_overrun": args.dsp_fail_on_overrun,
        "dsp_wav_in": args.dsp_wav_in,
        "dsp_wav_out": args.dsp_wav_out,
        "dsp_wav_bits": args.dsp_wav_bits,
        "dsp_wav_out_stereo": args.dsp_wav_out_stereo,
    }

    results: list[ScriptResult] = []
    if len(args.script) == 1 or dsp_img is not None:
        for script_path in args.script:
            script_data = load_script(script_path)
            with RadioSim(main_img, panel_img, **sim_kwargs) as sim:
                results.append(run_script(sim, script_data))
    else:
        boot_cache: dict[tuple[int, int], tuple[bytes, int]] = {}
        with RadioSim(main_img, panel_img) as sim:
            cold_baseline = sim.snapshot()
            for idx, script_path in enumerate(args.script):
                script_data = load_script(script_path)
                if idx > 0:
                    sim.restore(cold_baseline)
                results.append(run_script(sim, script_data, boot_cache=boot_cache))

    all_passed = all(r.passed for r in results)
    if args.json:
        payload = {
            "passed": all_passed,
            "patches": applied,
            "scripts": [r.to_dict() for r in results],
        }
        print(json.dumps(payload, indent=2))
    else:
        tag = f"patched ({', '.join(applied)})" if applied else "stock"
        for r in results:
            status = "PASS" if r.passed else "FAIL"
            print(
                f"[{status}] {r.name} ({tag}): {r.steps_run} steps, {r.sim_ms} virtual ms"
            )
            if r.error:
                print(f"  ERROR: {r.error}", file=sys.stderr)

    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
