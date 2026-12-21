#!/usr/bin/env python3
"""Interactive terminal simulator (TUI) for the Yaesu FT-891 (MAIN 01-10 + PANEL 01-01).

Loads user-supplied decoded MAIN and PANEL .bin images (plus optional patch.toml
or 891flash .patch.json stacks) locally; never distributes Yaesu firmware.
"""

from __future__ import annotations

import argparse
import curses
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ft891study.radiosim import (  # noqa: E402
    Key,
    RadioSim,
    load_radio_images,
    render_lcd_braille,
    render_lcd_halfblocks,
)

TAP_KEYS: dict[str, tuple[Key, str]] = {
    "f": (Key.F, "[F]"),
    "a": (Key.A, "[A]"),
    "b": (Key.B, "[B]"),
    "c": (Key.C, "[C]"),
    "l": (Key.CLAR, "[CLAR]"),
    "m": (Key.MULTI, "[MULTI]"),
    "q": (Key.QMB, "[QMB]"),
    "v": (Key.VM, "[V/M]"),
    "x": (Key.AB, "[A/B]"),
    "n": (Key.BAND, "[BAND]"),
    "k": (Key.FAST, "[FAST]"),
    "7": (Key.M_TO_A, "[M->A]"),
    "8": (Key.A_TO_M, "[A->M]"),
}

HOLD_TOGGLE_KEYS: dict[str, tuple[Key, str]] = {
    "F": (Key.F, "[F]"),
    "A": (Key.A, "[A]"),
    "B": (Key.B, "[B]"),
    "C": (Key.C, "[C]"),
    "L": (Key.CLAR, "[CLAR]"),
    "M": (Key.MULTI, "[MULTI]"),
}


@dataclass
class MeterControls:
    smeter: int = 0x24
    vdd_adc: int = 0x8A  # ~13.8V
    fwd_power: int = 0x90
    rev_power: int = 0x10
    alc: int = 0x40
    id_current: int = 0x55
    tx_comp: int = 0x30
    af_pot: int = 0x80

    def clamp_all(self) -> None:
        self.smeter = max(0, min(255, self.smeter))
        self.vdd_adc = max(0, min(255, self.vdd_adc))
        self.fwd_power = max(0, min(255, self.fwd_power))
        self.rev_power = max(0, min(255, self.rev_power))
        self.alc = max(0, min(255, self.alc))
        self.id_current = max(0, min(255, self.id_current))
        self.tx_comp = max(0, min(255, self.tx_comp))
        self.af_pot = max(0, min(255, self.af_pot))


@dataclass
class TuiController:
    """Testable, curses-independent state & command controller for the FT-891 TUI."""

    sim: RadioSim
    label: str = "STOCK"
    fram_path: Path | None = None
    meters: MeterControls = field(default_factory=MeterControls)
    held_keys: set[Key] = field(default_factory=set)
    ptt_active: bool = False
    cw_dot_active: bool = False
    cw_dash_active: bool = False
    fc50_attached: bool = False
    compact_lcd: bool = False
    show_help: bool = False
    last_message: str = "Ready. Press ? for keys, : for CAT, Q to quit."
    last_cat: str = ""
    quit_requested: bool = False

    def apply_meters(self) -> None:
        self.meters.clamp_all()
        self.sim.set_meters(
            smeter=self.meters.smeter,
            vdd_adc=self.meters.vdd_adc,
            fwd_power=self.meters.fwd_power,
            rev_power=self.meters.rev_power,
            alc=self.meters.alc,
            id_current=self.meters.id_current,
            tx_comp=self.meters.tx_comp,
        )
        self.sim.set_af_pot(self.meters.af_pot)
        self.sim.set_fc50(attached=self.fc50_attached, wait_ms=800)

    def handle_key(self, ch: int | str) -> bool:
        """Process one keyboard input. Returns True if handled."""
        if isinstance(ch, int):
            if ch == curses.KEY_LEFT:
                self.sim.turn_main_dial(-4)
                self.last_message = "VFO dial CCW (-4)"
                return True
            if ch == curses.KEY_RIGHT:
                self.sim.turn_main_dial(4)
                self.last_message = "VFO dial CW (+4)"
                return True
            if ch == curses.KEY_UP:
                self.sim.turn_multi(-1)
                self.last_message = "MULTI CCW (-1)"
                return True
            if ch == curses.KEY_DOWN:
                self.sim.turn_multi(1)
                self.last_message = "MULTI CW (+1)"
                return True
            if not (0 <= ch <= 0x10FFFF):
                return False
            key_str = chr(ch)
        else:
            key_str = ch

        if key_str == "Q":
            self.quit_requested = True
            return True
        if key_str == "?":
            self.show_help = not self.show_help
            return True
        if key_str == "z":
            self.compact_lcd = not self.compact_lcd
            self.last_message = (
                "LCD mode: Braille (80x12)"
                if self.compact_lcd
                else "LCD mode: Half-block (160x24)"
            )
            return True
        if key_str in (" ", "p"):
            self.ptt_active = not self.ptt_active
            self.sim.set_ptt(mic=self.ptt_active)
            self.last_message = "PTT: TX ON" if self.ptt_active else "PTT: RX"
            return True
        if key_str == "d":
            self.cw_dot_active = not self.cw_dot_active
            self.sim.set_cw_key(dot=self.cw_dot_active, dash=self.cw_dash_active)
            self.last_message = f"CW DOT: {'ON' if self.cw_dot_active else 'OFF'}"
            return True
        if key_str == "h":
            self.cw_dash_active = not self.cw_dash_active
            self.sim.set_cw_key(dot=self.cw_dot_active, dash=self.cw_dash_active)
            self.last_message = f"CW DASH: {'ON' if self.cw_dash_active else 'OFF'}"
            return True
        if key_str == "t":
            self.fc50_attached = not self.fc50_attached
            self.sim.set_fc50(attached=self.fc50_attached, wait_ms=800)
            self.last_message = (
                "Virtual FC-50 tuner: ATTACHED"
                if self.fc50_attached
                else "Virtual FC-50 tuner: DETACHED"
            )
            return True
        if key_str == "R":
            for k in list(self.held_keys):
                self.sim.key_up(k)
            self.held_keys.clear()
            self.ptt_active = False
            self.cw_dot_active = False
            self.cw_dash_active = False
            self.sim.set_ptt(mic=False)
            self.sim.set_cw_key(dot=False, dash=False, tx_req=False)
            self.sim.power_cycle()
            self.sim.boot_to_operating()
            self.apply_meters()
            self.last_message = "Power-cycled (FRAM preserved)"
            return True
        if key_str == ",":
            self.sim.turn_main_dial(-4)
            self.last_message = "VFO dial CCW (-4)"
            return True
        if key_str == ".":
            self.sim.turn_main_dial(4)
            self.last_message = "VFO dial CW (+4)"
            return True
        if key_str == "-":
            self.sim.turn_multi(-1)
            self.last_message = "MULTI CCW (-1)"
            return True
        if key_str == "=":
            self.sim.turn_multi(1)
            self.last_message = "MULTI CW (+1)"
            return True
        if key_str == "_":
            self.sim.turn_enc3(-1)
            self.last_message = "RF/SQL enc3 CCW (-1)"
            return True
        if key_str == "+":
            self.sim.turn_enc3(1)
            self.last_message = "RF/SQL enc3 CW (+1)"
            return True
        if key_str == "9":
            self.meters.af_pot -= 16
            self.apply_meters()
            self.last_message = f"AF pot -> 0x{self.meters.af_pot:02x}"
            return True
        if key_str == "0":
            self.meters.af_pot += 16
            self.apply_meters()
            self.last_message = f"AF pot -> 0x{self.meters.af_pot:02x}"
            return True
        if key_str == "1":
            self.sim.key_hold(Key.F, hold_ms=350, settle_ms=80)
            self.last_message = "Short-held [F] (350 ms)"
            return True
        if key_str == "2":
            self.sim.key_hold(Key.F, hold_ms=1250, settle_ms=100)
            self.last_message = "Long-held [F] (1250 ms, menu)"
            return True
        if key_str == "N":
            self.sim.key_hold(Key.BAND, hold_ms=1200, settle_ms=100)
            self.last_message = "Long-held [MODE] (1200 ms)"
            return True

        # Meter sliders
        if key_str == "[":
            self.meters.smeter -= 16
            self.apply_meters()
            self.last_message = f"S-meter raw -> 0x{self.meters.smeter:02x}"
            return True
        if key_str == "]":
            self.meters.smeter += 16
            self.apply_meters()
            self.last_message = f"S-meter raw -> 0x{self.meters.smeter:02x}"
            return True
        if key_str == "{":
            self.meters.vdd_adc -= 4
            self.apply_meters()
            self.last_message = f"VDD ADC -> 0x{self.meters.vdd_adc:02x}"
            return True
        if key_str == "}":
            self.meters.vdd_adc += 4
            self.apply_meters()
            self.last_message = f"VDD ADC -> 0x{self.meters.vdd_adc:02x}"
            return True
        if key_str == "(":
            self.meters.fwd_power -= 16
            self.apply_meters()
            self.last_message = f"FWD PWR ADC -> 0x{self.meters.fwd_power:02x}"
            return True
        if key_str == ")":
            self.meters.fwd_power += 16
            self.apply_meters()
            self.last_message = f"FWD PWR ADC -> 0x{self.meters.fwd_power:02x}"
            return True
        if key_str == "<":
            self.meters.rev_power -= 12
            self.apply_meters()
            self.last_message = f"REV PWR ADC -> 0x{self.meters.rev_power:02x}"
            return True
        if key_str == ">":
            self.meters.rev_power += 12
            self.apply_meters()
            self.last_message = f"REV PWR ADC -> 0x{self.meters.rev_power:02x}"
            return True

        if key_str in HOLD_TOGGLE_KEYS:
            key_id, name = HOLD_TOGGLE_KEYS[key_str]
            if key_id in self.held_keys:
                self.held_keys.remove(key_id)
                self.sim.key_up(key_id)
                self.last_message = f"Released {name}"
            else:
                self.held_keys.add(key_id)
                self.sim.key_down(key_id)
                self.last_message = f"Holding {name} (press {key_str} again to release)"
            return True

        if key_str in TAP_KEYS:
            key_id, name = TAP_KEYS[key_str]
            self.sim.key_tap(key_id, hold_ms=70, settle_ms=60)
            self.last_message = f"Tapped {name}"
            return True

        return False

    def send_cat(self, raw_cmd: str) -> str:
        cmd = raw_cmd.strip()
        if not cmd:
            return ""
        if not cmd.endswith(";"):
            cmd += ";"
        reply = self.sim.cat(cmd, wait_ms=100)
        self.last_cat = f"{cmd} -> {reply or '(no reply)'}"
        self.last_message = f"CAT: {self.last_cat}"
        return reply

    def format_lcd_lines(self, term_cols: int) -> list[str]:
        fb = self.sim.lcd_bytes()
        use_braille = self.compact_lcd or term_cols < 164
        return render_lcd_braille(fb) if use_braille else render_lcd_halfblocks(fb)

    def format_dsp_lines(self) -> list[str]:
        d = self.sim.dsp_summary()
        st = self.sim.status()
        dvs = self.sim.dvs_state()
        held = (
            ", ".join(sorted(k.name for k in self.held_keys))
            if self.held_keys
            else "none"
        )
        tx_str = "TX" if d.tx_active else "RX"
        vdd_v = st.vdd_decivolts / 10.0
        fc50_str = (
            "WAIT"
            if st.fc50_wait_active
            else (f"ON({st.fc50_cmd_count})" if st.fc50_attached else "OFF")
        )
        if dvs.mode_name in ("PLAYING", "RECORDING") and dvs.active_ch < 5:
            t_ms = dvs.remaining_ms if dvs.mode_name == "PLAYING" else dvs.elapsed_ms
            dvs_str = f"{dvs.mode_name} CH{dvs.active_ch + 1} ({t_ms / 1000.0:.1f}s)"
        elif dvs.mode_name == "ERASING":
            dvs_str = (
                "ERASE ALL" if dvs.active_ch == 0x0F else f"ERASE CH{dvs.active_ch + 1}"
            )
        else:
            slots = [
                f"{i + 1}:{dvs.duration_ms[i] / 1000.0:.1f}s"
                for i in range(5)
                if not (dvs.empty_mask & (1 << i)) and dvs.duration_ms[i] > 0
            ]
            dvs_str = " ".join(slots) if slots else "EMPTY"
        lines = [
            f"DSP {d.version_major:02d}-{d.version_minor:02d} [{tx_str}] "
            f"RX:{d.rx_mode_name:<6} TX:{d.tx_mode_name:<6} "
            f"W(LSB/USB/CW):{d.width_code[0]}/{d.width_code[1]}/{d.width_code[2]} "
            f"SHIFT:{d.rx_if_shift_hz:+d}Hz PITCH:{d.cw_pitch_10hz * 10}Hz",
            f"DNR:{d.dnr_level:<2} NB:0x{d.nb_cfg:04x}/{d.nb_level:<2} "
            f"DNF:{d.auto_notch} NTCH:{d.manual_notch} "
            f"CNT:0x{d.contour_freq:04x} APF:0x{d.apf:04x} "
            f"AGC:{'ON' if d.agc_enable else 'OFF'} WDT:{st.main_wdt_kicks}/{st.panel_wdt_kicks} FC50:{fc50_str}",
            f"METERS S:0x{self.meters.smeter:02x} VDD:{vdd_v:4.1f}V AF:0x{self.meters.af_pot:02x} "
            f"FWD:0x{self.meters.fwd_power:02x} REV:0x{self.meters.rev_power:02x} | "
            f"DVS:{dvs_str} | FRAM r:{st.fram_read_count} w:{st.fram_write_count} | HELD:{held}",
        ]
        rt = self.sim.dsp_rt_status()
        if rt.attached:
            aot_tag = "AOT" if rt.aot_active else "INT"
            lines.append(
                f"C6746[{aot_tag}] cyc:{rt.total_cycles:,} act:{rt.active_cycles:,} "
                f"megpd:{rt.megpd_sleep_cycles:,} INT5:{rt.int5_frames} "
                f"UART:{rt.uart_rx_count}/{rt.uart_tx_count} "
                f"ovf:{rt.audio_frame_overruns}/{rt.int5_overruns}/{rt.frame4ms_overruns} "
                f"emifa:{rt.emifa_writes}"
            )
        return lines


def _safe_addstr(win: curses.window, y: int, x: int, text: str, attr: int = 0) -> None:
    max_y, max_x = win.getmaxyx()
    if y < 0 or y >= max_y or x >= max_x:
        return
    clipped = text[: max(0, max_x - x - 1)]
    if not clipped:
        return
    try:
        win.addstr(y, x, clipped, attr)
    except curses.error:
        pass


def _prompt_cat(stdscr: curses.window) -> str:
    max_y, _ = stdscr.getmaxyx()
    curses.echo()
    curses.curs_set(1)
    stdscr.nodelay(False)
    try:
        _safe_addstr(stdscr, max_y - 1, 0, "CAT> " + " " * 60)
        stdscr.move(max_y - 1, 5)
        stdscr.refresh()
        raw = stdscr.getstr(max_y - 1, 5, 48)
        return raw.decode("ascii", errors="ignore")
    finally:
        curses.noecho()
        curses.curs_set(0)
        stdscr.nodelay(True)


def _run_curses(stdscr: curses.window, ctrl: TuiController) -> None:
    curses.curs_set(0)
    stdscr.nodelay(True)
    stdscr.keypad(True)
    if curses.has_colors():
        curses.start_color()
        curses.use_default_colors()
        curses.init_pair(1, curses.COLOR_BLACK, curses.COLOR_CYAN)  # LCD
        curses.init_pair(2, curses.COLOR_WHITE, curses.COLOR_RED)  # TX LED
        curses.init_pair(3, curses.COLOR_BLACK, curses.COLOR_GREEN)  # RX LED
        curses.init_pair(4, curses.COLOR_YELLOW, -1)  # Status

    lcd_attr = curses.color_pair(1) if curses.has_colors() else curses.A_REVERSE
    tx_attr = (
        curses.color_pair(2) | curses.A_BOLD if curses.has_colors() else curses.A_BOLD
    )
    rx_attr = (
        curses.color_pair(3) | curses.A_BOLD if curses.has_colors() else curses.A_BOLD
    )
    info_attr = curses.color_pair(4) if curses.has_colors() else 0

    while not ctrl.quit_requested:
        frame_start = time.monotonic()
        ch = stdscr.getch()
        while ch != -1:
            if ch == ord(":"):
                cmd = _prompt_cat(stdscr)
                if cmd:
                    ctrl.send_cat(cmd)
            else:
                ctrl.handle_key(ch)
            if ctrl.quit_requested:
                break
            ch = stdscr.getch()
        if ctrl.quit_requested:
            break

        # Advance virtual radio 40 ms per ~25 FPS frame (keeps real-time feel responsive)
        ctrl.sim.step_ms(40)

        stdscr.erase()
        max_y, max_x = stdscr.getmaxyx()
        st = ctrl.sim.status()

        # Header line
        led_txt = " TX " if st.tx_led else (" RX " if st.rx_led else " -- ")
        led_attr = tx_attr if st.tx_led else (rx_attr if st.rx_led else 0)
        header = (
            f" FT-891 VIRTUAL SIM [{ctrl.label}]  t={st.sim_ms / 1000.0:6.2f}s  "
            f"VDD={st.vdd_decivolts / 10.0:4.1f}V  "
        )
        _safe_addstr(stdscr, 0, 0, header, curses.A_BOLD)
        _safe_addstr(stdscr, 0, len(header), led_txt, led_attr)

        # LCD bezel
        lcd_lines = ctrl.format_lcd_lines(max_x)
        w = len(lcd_lines[0]) if lcd_lines else 80
        top_border = "┌" + "─" * w + "┐"
        bot_border = "└" + "─" * w + "┘"
        _safe_addstr(stdscr, 1, 0, top_border)
        for idx, line in enumerate(lcd_lines):
            _safe_addstr(stdscr, 2 + idx, 0, "│")
            _safe_addstr(stdscr, 2 + idx, 1, line, lcd_attr)
            _safe_addstr(stdscr, 2 + idx, 1 + w, "│")
        row = 2 + len(lcd_lines)
        _safe_addstr(stdscr, row, 0, bot_border)
        row += 1

        # DSP + telemetry lines
        for dline in ctrl.format_dsp_lines():
            _safe_addstr(stdscr, row, 0, dline, info_attr)
            row += 1

        # Key strip / Help
        if ctrl.show_help:
            help_lines = [
                "TAP: f=[F] a=[A] b=[B] c=[C] l=[CLAR] m=[MULTI] q=[QMB] v=[V/M] x=[A/B] n=[BAND] k=[FAST] 7=[M->A] 8=[A->M]",
                "HOLD TOGGLE (for chords!): F/A/B/C/L/M  |  PRESETS: 1=hold[F] 350ms  2=menu[F] 1250ms  N=hold[MODE]",
                "DIALS: Left/Right or ,/. = VFO  Up/Down or -/= = MULTI  _/+ = RF/SQL  9/0 = AF  |  Space/p = PTT  d/h = CW Dot/Dash  t = FC-50",
                "METERS: [/] S-meter  {/} VDD  (/) FWD PWR  </> REV(SWR)  |  : = CAT  R = Power-Cycle  z = LCD  ? = Help  Q = Quit",
            ]
        else:
            help_lines = [
                "f/a/b/c/l/m/n/x/v/k=tap  F/A/B/C=hold-latch  1/2=[F]350/1250ms  Arrows=VFO/MULTI  Space=PTT  :=CAT  z=LCD  ?=help  Q=quit"
            ]
        for hline in help_lines:
            _safe_addstr(stdscr, row, 0, hline)
            row += 1

        _safe_addstr(stdscr, min(row, max_y - 1), 0, f"> {ctrl.last_message}")
        stdscr.refresh()

        elapsed = time.monotonic() - frame_start
        if elapsed < 0.035:
            time.sleep(0.035 - elapsed)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Interactive terminal FT-891 virtual radio simulator."
    )
    p.add_argument(
        "--main",
        required=True,
        type=Path,
        help="Decoded MAIN 01-10 .bin image (393,216 bytes, user-supplied).",
    )
    p.add_argument(
        "--panel",
        required=True,
        type=Path,
        help="Decoded PANEL 01-01 .bin image (393,216 bytes, user-supplied).",
    )
    p.add_argument(
        "--dsp",
        type=Path,
        default=None,
        help="Optional DSP 02-05 .dat boot-table or decoded 256 KiB L2 .bin image (Tri-MCU mode).",
    )
    p.add_argument(
        "--no-aot",
        action="store_true",
        help="Disable automatic native Tier 3 AOT for the real C6746 DSP.",
    )
    p.add_argument(
        "--dsp-wav-in",
        type=Path,
        default=None,
        help="Optional RIFF WAV file injected into real DSP McASP0 RX.",
    )
    p.add_argument(
        "--dsp-wav-out",
        type=Path,
        default=None,
        help="Optional output RIFF WAV path capturing real DSP 96 kHz McASP0 TX AF audio.",
    )
    p.add_argument(
        "--dsp-fail-on-overrun",
        action="store_true",
        help="Fault if the real C6746 DSP reports any audio/INT5/4ms overrun.",
    )
    p.add_argument(
        "--allow-dvs-flash",
        action="store_true",
        help="Opt out of default fail-loudly DVS NOR flash guards.",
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
        "--fram",
        type=Path,
        default=None,
        help="Optional 32 KiB FRAM persistence file (loaded on boot, saved on exit).",
    )
    p.add_argument(
        "--braille",
        action="store_true",
        help="Start in compact 80x12 Braille LCD mode (default auto-fits terminal width).",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    main_img, panel_img, applied = load_radio_images(
        args.main, args.panel, args.patch, profile=args.profile
    )
    label = f"PATCHED ({len(applied)})" if applied else "STOCK"
    dsp_img = args.dsp.read_bytes() if args.dsp is not None else None
    if dsp_img is not None:
        label += "+DSP"
    fram_data = args.fram.read_bytes() if (args.fram and args.fram.exists()) else None

    with RadioSim(
        main_img,
        panel_img,
        dsp_image=dsp_img,
        dsp_aot=not args.no_aot,
        dsp_allow_dvs_flash=args.allow_dvs_flash,
        dsp_fail_on_overrun=args.dsp_fail_on_overrun,
        dsp_wav_in=args.dsp_wav_in,
        dsp_wav_out=args.dsp_wav_out,
        fram_data=fram_data,
    ) as sim:
        if fram_data is not None:
            sim.power_cycle(seed_power_on=True)
        sim.boot_to_operating()
        if fram_data is None:
            sim.cat("EX04070;", wait_ms=60)
            sim.cat("KM1CQ POTA DE N1RWJ N1RWJ K};", wait_ms=80)
        ctrl = TuiController(
            sim=sim,
            label=label,
            fram_path=args.fram,
            compact_lcd=args.braille,
        )
        ctrl.apply_meters()
        try:
            curses.wrapper(_run_curses, ctrl)
        finally:
            if args.fram is not None:
                args.fram.write_bytes(sim.fram_bytes())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
