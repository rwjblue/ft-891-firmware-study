"""Offline unit tests for ft891study.radiosim and sim/tui/ft891_tui.py.

Uses only synthetic H8SX test images (zero Yaesu firmware required).
"""

from __future__ import annotations

import ctypes
import hashlib
import struct
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ft891study.radiosim import (  # noqa: E402
    FRAM_SIZE,
    LCD_FB_SIZE,
    DspRtStatus,
    Key,
    RadioSim,
    SimFaultError,
    lcd_pixel,
    lcd_region_popcount,
    load_radio_images,
    render_lcd_braille,
    render_lcd_halfblocks,
    resolve_key,
)
from sim.tui.ft891_tui import TuiController  # noqa: E402


def _build_synthetic_pair() -> tuple[bytes, bytes]:
    """Build minimal synthetic MAIN + PANEL flash images for offline CI testing."""
    main_rom = bytearray(b"\xff" * 0x1000)
    panel_rom = bytearray(b"\xff" * 0x1000)

    # Reset and TPU timer vectors
    struct.pack_into(">I", main_rom, 0, 0x000400)
    struct.pack_into(">I", main_rom, 88 * 4, 0x000500)
    struct.pack_into(">I", panel_rom, 0, 0x000400)
    struct.pack_into(">I", panel_rom, 101 * 4, 0x000500)

    # MAIN: setup Mode 2 + TPU0 + SCI2/4/5, poll DSP 0xf0, echo CAT bytes +1
    mcode = bytes(
        [
            0x7A,
            0x07,
            0x00,
            0xFF,
            0xBF,
            0x00,  # mov.l #0xffbf00, er7
            0x01,
            0x7D,
            0x48,
            0x20,
            0x00,
            0xFF,
            0xFF,
            0x32,  # io_intcr = 0x20
            0x01,
            0x7D,
            0x48,
            0x50,
            0x00,
            0xFF,
            0xFD,
            0x4B,  # io_iprf = 0x50
            0x01,
            0x7D,
            0x48,
            0x01,
            0x00,
            0xFF,
            0xFF,
            0xC4,  # io_tier_0 = 1
            0x01,
            0x7D,
            0x48,
            0x01,
            0x00,
            0xFF,
            0xFF,
            0xBC,  # io_tstr = 1
            0x01,
            0x7D,
            0x48,
            0x30,
            0x00,
            0xFF,
            0xFF,
            0x62,  # io_scr_2 = 0x30
            0x01,
            0x7D,
            0x48,
            0x30,
            0x00,
            0xFF,
            0xFE,
            0x92,  # io_scr_4 = 0x30
            # Send 0xf0 to DSP on SCI2
            0x01,
            0x7D,
            0x48,
            0xF0,
            0x00,
            0xFF,
            0xFF,
            0x63,
            0x01,
            0x7D,
            0x48,
            0x00,
            0x00,
            0xFF,
            0xFF,
            0x64,
            # Store synthetic vdd_decivolts = 138 (0x8a)
            0x01,
            0x7D,
            0x48,
            0x8A,
            0x00,
            0xFF,
            0x24,
            0x49,
            # Clear tx_rx_seq_state (0xff23fc) = 0
            0x01,
            0x7D,
            0x48,
            0x00,
            0x00,
            0xFF,
            0x23,
            0xFC,
            0x01,
            0x41,
            0x07,
            0x00,  # ldc #0, exr
            # loop_top (offset 6 + 8*10 + 4 = 90 = 0x5a -> 0x045a):
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFE,
            0x94,  # mov.b @io_ssr_4:32, r0l
            0x73,
            0x68,  # btst #6, r0l
            0x47,
            0x1E,  # beq +30
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFE,
            0x95,  # mov.b @io_rdr_4:32, r0l
            0x01,
            0x7D,
            0x48,
            0x80,
            0x00,
            0xFF,
            0xFE,
            0x94,  # clear RDRF
            0x0A,
            0x08,  # inc.b r0l
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0xFE,
            0x93,  # mov.b r0l, @io_tdr_4:32
            0x01,
            0x7D,
            0x48,
            0x00,
            0x00,
            0xFF,
            0xFE,
            0x94,  # clear TDRE
            0x01,
            0x80,  # sleep
            0x5A,
            0x00,
            0x04,
            0x5A,  # jmp @0x045a
        ]
    )
    misr = bytes([0x56, 0x70])  # rte
    main_rom[0x0400 : 0x0400 + len(mcode)] = mcode
    main_rom[0x0500 : 0x0500 + len(misr)] = misr

    # PANEL: setup Mode 2 + TPU3, draw 0x55 at LCD FB[0], copy keys 0xfffba3 -> 0xff2101
    pcode = bytes(
        [
            0x7A,
            0x07,
            0x00,
            0xFF,
            0xBF,
            0x00,
            0x01,
            0x7D,
            0x48,
            0x20,
            0x00,
            0xFF,
            0xFF,
            0x32,
            0x01,
            0x7D,
            0x48,
            0x03,
            0x00,
            0xFF,
            0xFD,
            0x4C,
            0x01,
            0x7D,
            0x48,
            0x01,
            0x00,
            0xFF,
            0xFF,
            0xF4,
            0x01,
            0x7D,
            0x48,
            0x08,
            0x00,
            0xFF,
            0xFF,
            0xBC,
            0x01,
            0x7D,
            0x48,
            0x55,
            0x00,
            0xFF,
            0x24,
            0xF6,  # LCD FB[0] = 0x55
            0x01,
            0x7D,
            0x48,
            0x80,
            0x00,
            0xFF,
            0xFB,
            0xA6,  # RX LED on
            0x01,
            0x41,
            0x07,
            0x00,
            # loop_top (offset 6 + 8*6 + 4 = 58 = 0x3a -> 0x043a):
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFB,
            0xA3,  # keys0
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0x21,
            0x01,
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFF,
            0xD7,  # enc1_lo
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0x21,
            0x02,
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFF,
            0xE7,  # enc2_lo
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0x21,
            0x03,
            0x01,
            0x80,
            0x5A,
            0x00,
            0x04,
            0x3A,
        ]
    )
    panel_rom[0x0400 : 0x0400 + len(pcode)] = pcode
    panel_rom[0x0500 : 0x0500 + len(misr)] = misr
    return bytes(main_rom), bytes(panel_rom)


class RadioSimTests(unittest.TestCase):
    def test_lcd_renderers_halfblock_and_braille(self) -> None:
        fb = bytearray(LCD_FB_SIZE)
        # Column 0: bits 0, 2, 3 set (rows 0, 2, 3)
        fb[0] = 0b00001101
        # Column 1: bit 1 set (row 1)
        fb[1] = 0b00000010
        raw = bytes(fb)

        self.assertTrue(lcd_pixel(raw, 0, 0))
        self.assertFalse(lcd_pixel(raw, 0, 1))
        self.assertTrue(lcd_pixel(raw, 1, 1))
        self.assertEqual(lcd_region_popcount(raw, 0, 0, 2, 4), 4)

        hb = render_lcd_halfblocks(raw)
        self.assertEqual(len(hb), 24)
        self.assertEqual(len(hb[0]), 160)
        self.assertEqual(hb[0][0], "▀")  # (0,0)=1, (0,1)=0
        self.assertEqual(hb[0][1], "▄")  # (1,0)=0, (1,1)=1
        self.assertEqual(hb[1][0], "█")  # (0,2)=1, (0,3)=1

        br = render_lcd_braille(raw)
        self.assertEqual(len(br), 12)
        self.assertEqual(len(br[0]), 80)
        # (0,0)=0x01 | (0,2)=0x04 | (0,3)=0x40 | (1,1)=0x10 -> 0x55
        self.assertEqual(ord(br[0][0]), 0x2800 | 0x55)

    def test_key_name_resolution(self) -> None:
        from ft891study.radiosim import DSP_MODE_NAMES

        self.assertEqual(resolve_key("f"), Key.F)
        self.assertEqual(resolve_key("V/M"), Key.VM)
        self.assertEqual(resolve_key("A/B"), Key.AB)
        self.assertEqual(resolve_key("mode"), Key.BAND)
        self.assertEqual(
            [DSP_MODE_NAMES[i] for i in range(10)],
            [
                "USB",
                "LSB",
                "CW-L",
                "RTTY-L",
                "DATA-L",
                "AM",
                "FM",
                "CW-U",
                "RTTY-U",
                "DATA-U",
            ],
        )
        with self.assertRaises(ValueError):
            resolve_key("not-a-key")

    def test_main_io_shadow_is_separate_from_ram(self) -> None:
        main, panel = _build_synthetic_pair()
        rom = bytearray(main)
        # Synthetic reset program: write the two I/O banks and RAM, then loop.
        code = b"".join(
            struct.pack(">II", 0x017D4800 | value, addr)
            for addr, value in ((0xFFFF5C, 0x20), (0xFFEE51, 0xA1), (0xFF2449, 0x8A))
        ) + bytes.fromhex("40fe")
        rom[0x400 : 0x400 + len(code)] = code
        with RadioSim(bytes(rom), panel) as sim:
            sim.step_ms(1)
            self.assertEqual(sim.main_io_shadow(0xFFFF5C), 0x20)
            self.assertEqual(sim.main_io_shadow(0xFFEE51), 0xA1)
            self.assertEqual(sim.read_main_ram(0xFFFF5C), 0)
            self.assertEqual(sim.read_main_ram(0xFF2449), 0x8A)
            self.assertEqual(sim.main_io_shadow(0xFF2449), 0)
            for addr in (-1, 0x1000000, 0x100FFFF5C):
                with self.assertRaises(ValueError):
                    sim.main_io_shadow(addr)

    def test_synthetic_dual_mcu_runtime_and_tui_controller(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        with RadioSim(main_img, panel_img) as sim:
            elapsed = sim.boot_to_operating(timeout_ms=200, poll_ms=10)
            self.assertLessEqual(elapsed, 50)

            st = sim.status()
            self.assertTrue(st.rx_led)
            self.assertFalse(st.tx_led)
            self.assertEqual(st.vdd_decivolts, 138)

            dsp = sim.dsp_summary()
            self.assertTrue(dsp.link_ready)
            self.assertEqual((dsp.version_major, dsp.version_minor), (2, 5))

            # LCD framebuffer check
            fb = sim.lcd_bytes()
            self.assertEqual(len(fb), LCD_FB_SIZE)
            self.assertEqual(fb[0], 0x55)

            # CAT echo check ('A' -> 'B', ';' -> '<')
            self.assertEqual(sim.cat("A;", wait_ms=20), "B<")

            # FRAM persistence across power_cycle (and TX-ready calibration seed at 0x000d)
            fram = bytearray(sim.fram_bytes())
            self.assertEqual(len(fram), FRAM_SIZE)
            self.assertEqual(fram[0x0008], 0xA5)
            self.assertEqual(fram[0x000D], 0x00)
            fram[0x1234] = 0xAB
            fram[0x000D] = 0x42
            sim.load_fram(bytes(fram))
            sim.power_cycle()
            self.assertEqual(sim.fram_bytes()[0x1234], 0xAB)
            self.assertEqual(sim.fram_bytes()[0x000D], 0x42)
            sim.boot_to_operating(timeout_ms=200, poll_ms=10)

            # TUI controller interactions (no curses TTY required)
            ctrl = TuiController(sim=sim, label="SYNTH")
            ctrl.apply_meters()
            self.assertTrue(ctrl.handle_key("F"))  # latch [F] down
            sim.step_ms(5)
            self.assertIn(Key.F, ctrl.held_keys)
            # Active-low bit 1 cleared -> 0xfd
            self.assertEqual(sim.read_panel_ram(0xFF2101), 0xFD)
            self.assertTrue(ctrl.handle_key("F"))  # release [F]
            sim.step_ms(5)
            self.assertEqual(sim.read_panel_ram(0xFF2101), 0xFF)

            # Dial and MULTI turns
            self.assertTrue(ctrl.handle_key("."))
            self.assertEqual(sim.read_panel_ram(0xFF2102), 4)
            self.assertTrue(ctrl.handle_key("="))
            # CW MULTI decrements TPU2 by 4 counts -> 0xfc
            self.assertEqual(sim.read_panel_ram(0xFF2103), 0xFC)

            # Meter & peripheral controls & LCD layout formatting
            self.assertTrue(ctrl.handle_key("]"))
            self.assertTrue(ctrl.handle_key(" "))
            self.assertTrue(ctrl.ptt_active)
            self.assertTrue(ctrl.handle_key("d"))
            self.assertTrue(ctrl.cw_dot_active)
            self.assertTrue(ctrl.handle_key("h"))
            self.assertTrue(ctrl.cw_dash_active)
            self.assertTrue(ctrl.handle_key("t"))
            self.assertTrue(ctrl.fc50_attached)
            self.assertTrue(sim.status().fc50_attached)
            self.assertTrue(ctrl.handle_key("+"))
            self.assertTrue(ctrl.handle_key("_"))
            self.assertTrue(ctrl.handle_key("0"))
            self.assertEqual(ctrl.meters.af_pot, 0x90)
            self.assertTrue(ctrl.handle_key("9"))
            self.assertEqual(ctrl.meters.af_pot, 0x80)
            self.assertEqual(len(ctrl.format_lcd_lines(180)), 24)
            self.assertEqual(len(ctrl.format_lcd_lines(80)), 12)
            dsp_lines = ctrl.format_dsp_lines()
            self.assertEqual(len(dsp_lines), 3)
            self.assertIn("FC50:ON", dsp_lines[1])
            self.assertIn("AGC:OFF ", dsp_lines[1])
            self.assertEqual(ctrl.send_cat("A"), "B<")
            self.assertTrue(ctrl.handle_key("Q"))
            self.assertTrue(ctrl.quit_requested)

    def test_load_radio_images_with_profile_path_and_patch_toml(self) -> None:
        main_img = bytearray(b"\xff" * 0x100)
        panel_img = bytearray(b"\xff" * 0x100)
        main_img[0x10] = 0x11
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            mp = td / "main.bin"
            pp = td / "panel.bin"
            mp.write_bytes(main_img)
            pp.write_bytes(panel_img)

            m_sha = hashlib.sha256(main_img).hexdigest()
            p_sha = hashlib.sha256(panel_img).hexdigest()
            prof = td / "profile.toml"
            prof.write_text(
                f'[[component]]\nboard = "MAIN"\nversion = "test"\n'
                f'name = "AH065_M_TEST.SFL"\n'
                f'decoded_bytes = {len(main_img)}\ndecoded_sha256 = "{m_sha}"\n\n'
                f'[[component]]\nboard = "PANEL"\nversion = "test"\n'
                f'name = "AH065_P_TEST.SFL"\n'
                f'decoded_bytes = {len(panel_img)}\ndecoded_sha256 = "{p_sha}"\n',
                encoding="utf-8",
            )
            patch_dir = td / "tiny-toml"
            patch_dir.mkdir()
            (patch_dir / "patch.toml").write_text(
                'name = "Tiny TOML"\n'
                'version = "1.0"\n'
                'note = "synthetic test patch"\n\n'
                "[target.main]\n"
                'release = "test"\n\n'
                "[[target.main.bytes]]\n"
                "address = 0x10\n"
                'hex = "22"\n',
                encoding="utf-8",
            )
            out_m, out_p, applied = load_radio_images(mp, pp, [patch_dir], profile=prof)
            self.assertEqual(applied, ["tiny-toml"])
            self.assertEqual(out_m[0x10], 0x22)
            self.assertEqual(out_p, bytes(panel_img))

    def test_snapshot_and_restore_across_instances(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        with RadioSim(main_img, panel_img) as sim1:
            sim1.step_ms(10)
            self.assertEqual(sim1.status().sim_ms, 10)
            snap = sim1.snapshot()
            self.assertGreater(len(snap), 700_000)
            # Mutate sim1 after snapshot
            sim1.step_ms(15)
            self.assertEqual(sim1.status().sim_ms, 25)
            self.assertEqual(sim1.cat("A;", wait_ms=20), "B<")

        # Restore into a brand-new RadioSim after sim1 is destroyed (proves bus ctx rewired)
        with RadioSim() as sim2:
            with self.assertRaises(ValueError):
                sim2.restore(b"short")
            with self.assertRaises(ValueError):
                sim2.read_main_ram_bytes(0xFF2449, -1)
            sim2.restore(snap)
            self.assertEqual(sim2.status().sim_ms, 10)
            self.assertEqual(sim2.read_main_ram_bytes(0xFF2449, 1), bytes([138]))
            self.assertEqual(sim2.cat("C;", wait_ms=20), "D<")
            self.assertEqual(sim2.status().sim_ms, 30)

    def test_wdt_cw_enc3_af_pot_and_fc50_api(self) -> None:
        # Synthetic MAIN + PANEL images exercising WDT, CW key (IO_PORT2),
        # FC-50 (IO_PORTI + SCI6), enc3 (0xfffb26), and PANEL AN0.
        main_rom = bytearray(b"\xff" * 0x1000)
        panel_rom = bytearray(b"\xff" * 0x1000)
        struct.pack_into(">I", main_rom, 0, 0x000400)
        struct.pack_into(">I", main_rom, 88 * 4, 0x000500)
        struct.pack_into(">I", panel_rom, 0, 0x000400)
        struct.pack_into(">I", panel_rom, 101 * 4, 0x000500)

        mcode = bytes(
            [
                0x7A,
                0x07,
                0x00,
                0xFF,
                0xBF,
                0x00,
                0x01,
                0x7D,
                0x48,
                0x20,
                0x00,
                0xFF,
                0xFF,
                0x32,
                0x01,
                0x7D,
                0x48,
                0x50,
                0x00,
                0xFF,
                0xFD,
                0x4B,
                0x01,
                0x7D,
                0x48,
                0x01,
                0x00,
                0xFF,
                0xFF,
                0xC4,
                0x01,
                0x7D,
                0x48,
                0x01,
                0x00,
                0xFF,
                0xFF,
                0xBC,
                # Arm WDT (TCSR=0x26) + enable SCI6 TX/RX + send 0xff, 0xf0, 0x01, 0x02
                0x79,
                0x00,
                0xA5,
                0x26,
                0x6B,
                0xA0,
                0x00,
                0xFF,
                0xFF,
                0xA4,
                0x01,
                0x7D,
                0x48,
                0x30,
                0x00,
                0xFF,
                0xF6,
                0x12,
                0x01,
                0x7D,
                0x48,
                0xFF,
                0x00,
                0xFF,
                0xF6,
                0x13,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xF6,
                0x14,
                0x01,
                0x7D,
                0x48,
                0xF0,
                0x00,
                0xFF,
                0xF6,
                0x13,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xF6,
                0x14,
                0x01,
                0x7D,
                0x48,
                0x01,
                0x00,
                0xFF,
                0xF6,
                0x13,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xF6,
                0x14,
                0x01,
                0x7D,
                0x48,
                0x02,
                0x00,
                0xFF,
                0xF6,
                0x13,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xF6,
                0x14,
                0x01,
                0x41,
                0x07,
                0x00,
                # loop at 0x0400 + 6 + 32 + 10 + 72 + 4 = 0x047c:
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFF,
                0x41,  # io_port2 -> 0xff2100
                0x6A,
                0xA8,
                0x00,
                0xFF,
                0x21,
                0x00,
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFB,
                0xA1,  # io_porti -> 0xff2101
                0x6A,
                0xA8,
                0x00,
                0xFF,
                0x21,
                0x01,
                0x01,
                0x80,  # sleep (no kick in loop -> tests WDT timeout!)
                0x5A,
                0x00,
                0x04,
                0x7C,
            ]
        )
        pcode = bytes(
            [
                0x7A,
                0x07,
                0x00,
                0xFF,
                0xBF,
                0x00,
                0x01,
                0x7D,
                0x48,
                0x20,
                0x00,
                0xFF,
                0xFF,
                0x32,
                0x01,
                0x7D,
                0x48,
                0x03,
                0x00,
                0xFF,
                0xFD,
                0x4C,
                0x01,
                0x7D,
                0x48,
                0x01,
                0x00,
                0xFF,
                0xFF,
                0xF4,
                0x01,
                0x7D,
                0x48,
                0x08,
                0x00,
                0xFF,
                0xFF,
                0xBC,
                0x79,
                0x00,
                0xA5,
                0x26,
                0x6B,
                0xA0,
                0x00,
                0xFF,
                0xFF,
                0xA4,
                0x01,
                0x41,
                0x07,
                0x00,
                # loop at 0x0434:
                0x79,
                0x00,
                0x5A,
                0x00,
                0x6B,
                0xA0,
                0x00,
                0xFF,
                0xFF,
                0xA4,  # kick PANEL WDT
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFB,
                0x27,  # enc3 low -> 0xff2100
                0x6A,
                0xA8,
                0x00,
                0xFF,
                0x21,
                0x00,
                0x01,
                0x7D,
                0x48,
                0x20,
                0x00,
                0xFF,
                0xFF,
                0xA0,  # ADC AN0
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFF,
                0x90,  # ADDRA hi -> 0xff2101
                0x6A,
                0xA8,
                0x00,
                0xFF,
                0x21,
                0x01,
                0x01,
                0x80,
                0x5A,
                0x00,
                0x04,
                0x34,
            ]
        )
        main_rom[0x0400 : 0x0400 + len(mcode)] = mcode
        main_rom[0x0500:0x0502] = bytes([0x56, 0x70])
        panel_rom[0x0400 : 0x0400 + len(pcode)] = pcode
        panel_rom[0x0500:0x0502] = bytes([0x56, 0x70])

        from ft891study.radiosim import SimFaultError

        with RadioSim(bytes(main_rom), bytes(panel_rom)) as sim:
            with self.assertRaises(ValueError):
                sim.set_af_pot(256)
            with self.assertRaises(ValueError):
                sim.set_fc50(attached=True, wait_ms=-1)
            with self.assertRaises(ValueError):
                sim.set_wdt_timeout(main_ms=-1)

            sim.set_fc50(attached=True, wait_ms=20)
            sim.reset()
            sim.set_cw_key(dot=True, dash=False, tx_req=True)
            sim.set_af_pot(0xA4)
            sim.turn_enc3(3, step_ms=2)

            st = sim.status()
            self.assertGreater(st.main_insns, 0)
            self.assertGreater(st.panel_insns, 0)
            self.assertTrue(st.main_wdt_enabled)
            self.assertTrue(st.panel_wdt_enabled)
            self.assertGreaterEqual(st.panel_wdt_kicks, 3)
            self.assertTrue(st.fc50_attached)
            self.assertTrue(st.fc50_wait_active)
            self.assertEqual(st.fc50_cmd_count, 1)
            self.assertEqual(sim.read_main_ram(0xFF2100), (~(0x08 | 0x40)) & 0xFF)
            self.assertEqual(sim.read_main_ram(0xFF2101), 0xF9)
            self.assertEqual(sim.read_panel_ram(0xFF2100), 3)
            self.assertEqual(sim.read_panel_ram(0xFF2101), 0xA4)

            # Finish FC-50 wait and verify sidetone + RF scope controls
            sim.step_ms(20)
            st2 = sim.status()
            self.assertFalse(st2.fc50_wait_active)
            self.assertEqual(st2.sidetone_hz, 0)
            self.assertTrue(st2.rf_scope_enabled)
            sim.set_rf_scope(False)
            self.assertFalse(sim.status().rf_scope_enabled)
            sim.set_rf_scope(True)
            self.assertTrue(sim.status().rf_scope_enabled)

            # Virtual FC-50 load & Virtual ATAS-120A API + validation + status telemetry
            with self.assertRaises(ValueError):
                sim.set_fc50_load(antenna_swr10=100)
            with self.assertRaises(ValueError):
                sim.set_fc50_load(tune_ms=-1)
            with self.assertRaises(ValueError):
                sim.set_atas(pos_um=500001)
            with self.assertRaises(ValueError):
                sim.set_atas(min_swr10=9)
            with self.assertRaises(ValueError):
                sim.set_atas(coast_ms=-1)

            sim.set_fc50_load(antenna_swr10=32, matched_swr10=11, tune_ms=500)
            st_fc = sim.status()
            self.assertEqual(st_fc.fc50_swr10, 32)
            self.assertEqual(st_fc.fc50_mem_count, 0)
            self.assertEqual(st_fc.fc50_tune_count, 0)
            self.assertFalse(st_fc.fc50_matched)

            sim.set_atas(
                attached=True,
                pos_um=290000,
                min_swr10=12,
                coast_ms=45,
                overcurrent=True,
            )
            st_at = sim.status()
            self.assertTrue(st_at.atas_attached)
            self.assertEqual(st_at.atas_pos_um, 290000)
            self.assertEqual(st_at.atas_target_um, 290000)
            self.assertEqual(st_at.atas_swr10, 12)
            self.assertTrue(st_at.atas_overcurrent)
            self.assertEqual(st_at.atas_motor_dir, 0)
            sim.set_atas(attached=False, overcurrent=False)
            self.assertFalse(sim.status().atas_attached)

            # Enable strict MAIN WDT timeout -> must raise SimFaultError with status=5
            sim.set_wdt_timeout(main_ms=5, panel_ms=0)
            with self.assertRaises(SimFaultError) as ctx:
                sim.step_ms(20)
            self.assertEqual(ctx.exception.status.main_status, 5)
            self.assertEqual(ctx.exception.status.main_wdt_overflows, 1)

    def test_dvs_playback_wrapper_and_snapshot(self) -> None:
        """Opt-in DVS 0x47 playback wrapper, validation, stop, and snapshot/restore."""
        main_rom = bytearray(b"\xff" * 0x1000)
        panel_rom = bytearray(b"\xff" * 0x1000)
        struct.pack_into(">I", main_rom, 0, 0x000400)
        struct.pack_into(">I", main_rom, 88 * 4, 0x000500)
        struct.pack_into(">I", panel_rom, 0, 0x000400)

        # MAIN: enable TPU0 1ms IRQ + SCI2 polled TX/RX, send 0x47 [0x64, 0x21] (play ch 1),
        # then loop logging received SCI2 bytes to 0xff2110+[0xff2100]; if CAT writes 'S',
        # send 0x47 [0x00, 0x01] (stop ch 1).
        mcode = bytes(
            [
                0x7A,
                0x07,
                0x00,
                0xFF,
                0xBF,
                0x00,  # mov.l #0xffbf00, er7
                0x01,
                0x7D,
                0x48,
                0x20,
                0x00,
                0xFF,
                0xFF,
                0x32,  # io_intcr = 0x20
                0x01,
                0x7D,
                0x48,
                0x50,
                0x00,
                0xFF,
                0xFD,
                0x4B,  # io_iprf = 0x50
                0x01,
                0x7D,
                0x48,
                0x01,
                0x00,
                0xFF,
                0xFF,
                0xC4,  # io_tier_0 = 1
                0x01,
                0x7D,
                0x48,
                0x01,
                0x00,
                0xFF,
                0xFF,
                0xBC,  # io_tstr = 1
                0x01,
                0x7D,
                0x48,
                0x30,
                0x00,
                0xFF,
                0xFF,
                0x62,  # io_scr_2 = TE|RE
                0x01,
                0x7D,
                0x48,
                0x30,
                0x00,
                0xFF,
                0xFE,
                0x92,  # io_scr_4 = TE|RE
                # Send 0x47, 0x64, 0x21 on SCI2
                0x01,
                0x7D,
                0x48,
                0x47,
                0x00,
                0xFF,
                0xFF,
                0x63,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xFF,
                0x64,
                0x01,
                0x7D,
                0x48,
                0x64,
                0x00,
                0xFF,
                0xFF,
                0x63,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xFF,
                0x64,
                0x01,
                0x7D,
                0x48,
                0x21,
                0x00,
                0xFF,
                0xFF,
                0x63,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xFF,
                0x64,
                0x7A,
                0x01,
                0x00,
                0xFF,
                0x21,
                0x10,  # mov.l #0xff2110, er1
                0x01,
                0x41,
                0x07,
                0x00,  # ldc #0, exr
                # loop_top (0x0400 + 6 + 12*8 + 6 + 4 = 0x0470):
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFF,
                0x64,  # mov.b @io_ssr_2:32, r0l
                0x73,
                0x68,  # btst #6, r0l (RDRF)
                0x47,
                0x20,  # beq skip_rx (+32)
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFF,
                0x65,  # mov.b @io_rdr_2:32, r0l
                0x01,
                0x7D,
                0x48,
                0x80,
                0x00,
                0xFF,
                0xFF,
                0x64,  # clear RDRF
                0x68,
                0x98,  # mov.b r0l, @er1
                0x0B,
                0x01,  # inc.l #1, er1
                0x6A,
                0x28,
                0x00,
                0xFF,
                0x21,
                0x00,  # count -> r0l
                0x0A,
                0x08,  # inc.b r0l
                0x6A,
                0xA8,
                0x00,
                0xFF,
                0x21,
                0x00,  # store count
                # skip_rx: check CAT RX for stop trigger
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFE,
                0x94,  # mov.b @io_ssr_4:32, r0l
                0x73,
                0x68,  # btst #6, r0l
                0x47,
                0x3E,  # beq skip_cat (+62)
                0x6A,
                0x28,
                0x00,
                0xFF,
                0xFE,
                0x95,  # read RDR4
                0x01,
                0x7D,
                0x48,
                0x80,
                0x00,
                0xFF,
                0xFE,
                0x94,  # clear RDRF4
                # Send 0x47, 0x00, 0x01 (stop ch 1) on SCI2
                0x01,
                0x7D,
                0x48,
                0x47,
                0x00,
                0xFF,
                0xFF,
                0x63,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xFF,
                0x64,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xFF,
                0x63,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xFF,
                0x64,
                0x01,
                0x7D,
                0x48,
                0x01,
                0x00,
                0xFF,
                0xFF,
                0x63,
                0x01,
                0x7D,
                0x48,
                0x00,
                0x00,
                0xFF,
                0xFF,
                0x64,
                # skip_cat:
                0x01,
                0x80,  # sleep
                0x5A,
                0x00,
                0x04,
                0x70,  # jmp @0x0470
            ]
        )
        main_rom[0x0400 : 0x0400 + len(mcode)] = mcode
        main_rom[0x0500:0x0502] = bytes([0x56, 0x70])
        panel_rom[0x0400:0x0402] = bytes([0x01, 0x80])

        with RadioSim(bytes(main_rom), bytes(panel_rom)) as sim:
            with self.assertRaises(ValueError):
                sim.set_dvs_playback(-1)
            with self.assertRaises(ValueError):
                sim.set_dvs_playback(100, empty_mask=0x20)
            with self.assertRaises(ValueError):
                sim.set_dvs_playback(100, channel_durations_ms={5: 100})
            with self.assertRaises(ValueError):
                sim.set_dvs_playback(100, channel_durations_ms={0: -5})

            # Default always-on DVS: CH1 (5476 ms) and CH2 (3881 ms) populated, CH3..CH5 empty.
            init_dvs = sim.dvs_state()
            self.assertEqual(init_dvs.empty_mask, 0x1C)
            self.assertEqual(init_dvs.duration_ms, (5476, 3881, 0, 0, 0))
            sim.step_ms(100)
            self.assertEqual(sim.read_main_ram(0xFF2100), 1)
            self.assertEqual(sim.read_main_ram(0xFF2110), 0x06)
            playing_dvs = sim.dvs_state()
            self.assertEqual(playing_dvs.mode_name, "PLAYING")
            self.assertEqual(playing_dvs.active_ch, 1)
            self.assertGreater(playing_dvs.remaining_ms, 2000)

            # Custom playback duration (30 ms): ACK at start, [0xC7, 0x21] after 30 ms.
            sim.set_dvs_playback(30)
            sim.reset()
            sim.step_ms(10)
            self.assertEqual(sim.read_main_ram(0xFF2100), 1)
            snap = sim.snapshot()
            sim.step_ms(25)
            self.assertEqual(sim.read_main_ram(0xFF2100), 3)
            self.assertEqual(
                sim.read_main_ram_bytes(0xFF2110, 3), bytes([0x06, 0xC7, 0x21])
            )

            # Snapshot/restore mid-playback replays the remaining countdown cleanly.
            sim.restore(snap)
            self.assertEqual(sim.read_main_ram(0xFF2100), 1)
            sim.step_ms(25)
            self.assertEqual(
                sim.read_main_ram_bytes(0xFF2110, 3), bytes([0x06, 0xC7, 0x21])
            )

            # Early 0x47 stop cancels pending EOF (only original ACK + stop ACK).
            sim.restore(snap)
            sim.cat_write("S")
            sim.step_ms(40)
            self.assertEqual(sim.read_main_ram(0xFF2100), 2)
            self.assertEqual(sim.read_main_ram_bytes(0xFF2110, 2), bytes([0x06, 0x06]))

            # Empty slot mask for ch 1 emits [0xC7, 0x41] after error delay.
            sim.set_dvs_playback(30, empty_mask=1 << 1)
            sim.reset()
            sim.step_ms(20)
            self.assertEqual(sim.read_main_ram(0xFF2100), 3)
            self.assertEqual(
                sim.read_main_ram_bytes(0xFF2110, 3), bytes([0x06, 0xC7, 0x41])
            )


def _dsp_enc_nop(count: int) -> int:
    return ((count - 1) & 0xF) << 13


def _dsp_enc_mvk_s(imm16: int, dst: int, side: int) -> int:
    return ((dst & 31) << 23) | ((imm16 & 0xFFFF) << 7) | 0x28 | ((side & 1) << 1)


def _dsp_enc_mvkh_s(hi16: int, dst: int, side: int) -> int:
    return ((dst & 31) << 23) | ((hi16 & 0xFFFF) << 7) | 0x68 | ((side & 1) << 1)


def _dsp_enc_ldw_d(base: int, ucst5: int, dst: int, y: int, s: int) -> int:
    return (
        ((dst & 31) << 23)
        | ((base & 31) << 18)
        | ((ucst5 & 31) << 13)
        | (1 << 9)
        | ((y & 1) << 7)
        | 0x64
        | ((s & 1) << 1)
    )


def _dsp_enc_stw_d(src: int, base: int, ucst5: int, y: int, s: int) -> int:
    return (
        ((src & 31) << 23)
        | ((base & 31) << 18)
        | ((ucst5 & 31) << 13)
        | (1 << 9)
        | ((y & 1) << 7)
        | 0x74
        | ((s & 1) << 1)
    )


def _build_synthetic_dsp_uart_words() -> list[int]:
    """Synthetic C674x program at 0x11800400: polls UART0 RBR, replies [0x05, 0x02]."""
    return [
        _dsp_enc_mvk_s(0x2000, 0, 1),  # B0 = 0x01c42000 (UART0)
        _dsp_enc_mvkh_s(0x01C4, 0, 1),
        _dsp_enc_mvk_s(0x0428, 4, 1),  # B4 = 0x11800428 (poll loop)
        _dsp_enc_mvkh_s(0x1180, 4, 1),
        _dsp_enc_mvk_s(0x1000, 5, 1),  # B5 = 0x11801000 (marker)
        _dsp_enc_mvkh_s(0x1180, 5, 1),
        _dsp_enc_mvk_s(0x0005, 3, 0),  # A3 = 0x05 (minor)
        _dsp_enc_mvk_s(0x0002, 4, 0),  # A4 = 0x02 (major)
        _dsp_enc_nop(1),
        _dsp_enc_nop(1),
        # poll_loop (0x11800428):
        _dsp_enc_ldw_d(0, 0, 1, 1, 0),
        _dsp_enc_nop(4),
        (4 << 29) | (1 << 28) | 0x00100362,  # [!A1] B.S2 B4
        _dsp_enc_nop(5),
        _dsp_enc_stw_d(1, 5, 0, 1, 0),
        _dsp_enc_stw_d(3, 0, 0, 1, 0),
        _dsp_enc_stw_d(4, 0, 0, 1, 0),
        0x00100362,  # B.S2 B4
        _dsp_enc_nop(5),
    ]


def _build_synthetic_dsp_bin(words: list[int], base_off: int = 0x400) -> bytes:
    buf = bytearray(0x2000)
    for idx, w in enumerate(words):
        struct.pack_into("<I", buf, base_off + idx * 4, w)
    return bytes(buf)


def _build_synthetic_dsp_dat(words: list[int], entry_addr: int = 0x11800400) -> bytes:
    payload = b"".join(struct.pack("<I", w) for w in words)
    body = (
        struct.pack("<III", entry_addr, len(payload), entry_addr)
        + payload
        + struct.pack("<I", 0)
    )
    total_len = 8 + len(body)
    checksum = sum(body) & 0xFFFFFFFF
    return struct.pack("<II", total_len, checksum) + body


class TriMcuRadioSimTests(unittest.TestCase):
    def test_tri_mcu_bin_and_dat_uart_handshake_and_aot_toggle(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        words = _build_synthetic_dsp_uart_words()
        dsp_bin = _build_synthetic_dsp_bin(words)
        dsp_dat = _build_synthetic_dsp_dat(words)

        for use_aot in (False, True):
            with RadioSim(
                main_img,
                panel_img,
                dsp_image=dsp_dat,
                dsp_aot=use_aot,
            ) as sim:
                sim.step_ms(5)
                rt = sim.dsp_rt_status()
                self.assertIsInstance(rt, DspRtStatus)
                self.assertTrue(rt.attached)
                self.assertGreaterEqual(rt.total_cycles, 5 * 368_640)
                self.assertEqual(rt.uart_rx_count, 1)
                self.assertEqual(rt.uart_tx_count, 2)
                self.assertEqual(rt.emifa_writes, 0)
                self.assertEqual(sim.read_dsp_l2(0x11801000), 0xF0)
                self.assertTrue(sim.dsp_summary().link_ready)

                # Detach returns cleanly to dual-MCU mock mode
                sim.detach_dsp()
                self.assertFalse(sim.dsp_rt_status().attached)

        # Also test raw .bin load with explicit entry_pc and WAV output flush
        with tempfile.TemporaryDirectory() as tmp:
            wav_out = Path(tmp) / "out.wav"
            with RadioSim(
                main_img,
                panel_img,
                dsp_image=dsp_bin,
                dsp_entry_pc=0x11800400,
                dsp_aot=False,
                dsp_wav_out=wav_out,
            ) as sim:
                sim.step_ms(2)
                self.assertTrue(sim.dsp_rt_status().attached)
                self.assertEqual(sim.read_dsp_l2(0x11801000), 0xF0)
            self.assertTrue(wav_out.is_file())
            self.assertTrue(wav_out.read_bytes().startswith(b"RIFF"))

    def test_tri_mcu_dvs_guard_trips_sim_fault(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        # Synthetic C674x image that writes to EMIFA CS3 DVS NOR (0x62000000)
        dvs_words = [
            _dsp_enc_mvk_s(0x0000, 0, 1),
            _dsp_enc_mvkh_s(0x6200, 0, 1),
            _dsp_enc_mvk_s(0x00AA, 0, 0),
            _dsp_enc_stw_d(0, 0, 0, 1, 0),
            0x0001E000,  # IDLE
        ]
        dsp_dat = _build_synthetic_dsp_dat(dvs_words)
        with RadioSim(main_img, panel_img, dsp_image=dsp_dat, dsp_aot=False) as sim:
            with self.assertRaises(SimFaultError):
                sim.step_ms(1)
            rt = sim.dsp_rt_status()
            self.assertEqual(rt.dvs_guard_trip, 2)
            self.assertEqual(rt.emifa_writes, 1)

    def test_tri_mcu_snapshot_and_restore_explicitly_rejected(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        dsp_dat = _build_synthetic_dsp_dat(_build_synthetic_dsp_uart_words())
        with RadioSim(main_img, panel_img) as dual:
            dual_snap = dual.snapshot()

        with RadioSim(main_img, panel_img, dsp_image=dsp_dat, dsp_aot=False) as tri:
            tri.step_ms(1)
            with self.assertRaises(NotImplementedError):
                tri.snapshot()
            with self.assertRaises(NotImplementedError):
                tri.restore(dual_snap)
            # Also verify the underlying C API fails closed when DSP is attached.
            size = int(tri._lib.ft891_sim_state_size())
            raw_out = (ctypes.c_uint8 * size)()
            self.assertEqual(
                int(tri._lib.ft891_sim_snapshot(tri._check_open(), raw_out, size)),
                0,
            )
            raw_in = (ctypes.c_uint8 * len(dual_snap)).from_buffer_copy(dual_snap)
            self.assertEqual(
                int(
                    tri._lib.ft891_sim_restore(
                        tri._check_open(), raw_in, len(dual_snap)
                    )
                ),
                -1,
            )

    def test_tri_mcu_repeated_wav_flush_preserves_captured_audio(self) -> None:
        from unittest.mock import patch

        from ft891study.radiosim import _load_wav_96k_pairs

        main_img, panel_img = _build_synthetic_pair()
        dsp_dat = _build_synthetic_dsp_dat(_build_synthetic_dsp_uart_words())
        # Two consecutive batches of 24-bit-aligned PCM pairs, followed by empty drain on close().
        batches: list[list[int]] = [
            [0x100000, -0x100000, 0x200000, -0x200000],
            [0x300000, -0x300000],
        ]
        pending: list[int] = list(batches[0])

        def fake_drain(_handle, out_buf, max_frames: int) -> int:
            avail = len(pending) // 2
            if out_buf is None or max_frames <= 0:
                return avail
            take = min(avail, int(max_frames))
            for i in range(take * 2):
                out_buf[i] = pending[i]
            del pending[: take * 2]
            return take

        with tempfile.TemporaryDirectory() as tmp:
            wav_out = Path(tmp) / "repeated.wav"
            with RadioSim(
                main_img,
                panel_img,
                dsp_image=dsp_dat,
                dsp_aot=False,
                dsp_wav_out=wav_out,
                dsp_wav_bits=24,
                dsp_wav_out_stereo=True,
            ) as sim:
                with patch.object(
                    sim._lib, "ft891_sim_drain_dsp_audio_tx_pcm", fake_drain
                ):
                    self.assertEqual(sim.flush_dsp_wav_out(), 2)
                    # Second flush with empty buffer must not wipe the saved WAV.
                    self.assertEqual(sim.flush_dsp_wav_out(), 0)
                    self.assertEqual(_load_wav_96k_pairs(wav_out), batches[0])
                    # Third flush with additional audio must append, not replace.
                    pending.extend(batches[1])
                    self.assertEqual(sim.flush_dsp_wav_out(), 1)
                    self.assertEqual(
                        _load_wav_96k_pairs(wav_out), batches[0] + batches[1]
                    )
            # Exiting the context manager runs close() -> flush_dsp_wav_out() with 0 new frames;
            # all 3 previously flushed frames must remain intact on disk.
            self.assertEqual(_load_wav_96k_pairs(wav_out), batches[0] + batches[1])


class SimBackendSelectionTests(unittest.TestCase):
    def test_backend_validation_and_missing_rust_dir(self) -> None:
        import os
        from unittest.mock import patch

        from ft891study import elfsim, radiosim
        from tools import check_dsp_sys_emu

        with patch.dict(os.environ, {"FT891_SIM_BACKEND": "bogus"}):
            with self.assertRaises(ValueError):
                radiosim.build_shared_library()
            with self.assertRaises(ValueError):
                elfsim.build_elf_sim()
            with self.assertRaises(ValueError):
                check_dsp_sys_emu.ensure_native_runner()

        with tempfile.TemporaryDirectory() as empty_dir:
            with patch.dict(
                os.environ,
                {"FT891_SIM_BACKEND": "rust", "FT891_SIM_DIR": empty_dir},
            ):
                with self.assertRaises(FileNotFoundError):
                    radiosim.build_shared_library()
                with self.assertRaises(FileNotFoundError):
                    elfsim.build_elf_sim()
                with self.assertRaises(FileNotFoundError):
                    check_dsp_sys_emu.ensure_native_runner()

    def test_rust_loaders_resolve_cargo_json_artifacts_with_custom_target(self) -> None:
        import json
        import os
        import subprocess
        from unittest.mock import patch

        from ft891study import elfsim, radiosim
        from tools import check_dsp_sys_emu

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sim_dir = root / "ft891-sim"
            sim_dir.mkdir()
            (sim_dir / "Cargo.toml").write_text("[workspace]\n", encoding="utf-8")
            custom_target = root / "custom-target"
            rel_dir = custom_target / "aarch64-apple-darwin" / "release"
            rel_dir.mkdir(parents=True)

            if sys.platform == "darwin":
                lib_name = "libft891sim.dylib"
            elif os.name == "nt":
                lib_name = "ft891sim.dll"
            else:
                lib_name = "libft891sim.so"
            exe_suffix = ".exe" if os.name == "nt" else ""
            expected_lib = (rel_dir / lib_name).resolve()
            expected_elf = (rel_dir / f"h8sx-elf-run{exe_suffix}").resolve()
            expected_dsp = (rel_dir / f"c674x-run{exe_suffix}").resolve()
            for p in (expected_lib, expected_elf, expected_dsp):
                p.write_bytes(b"stub")

            seen_cmds: list[list[str]] = []

            def fake_run(
                cmd: list[str], **kwargs: object
            ) -> subprocess.CompletedProcess[str]:
                seen_cmds.append(list(cmd))
                if "ft891-sim-ffi" in cmd:
                    msg = {
                        "reason": "compiler-artifact",
                        "target": {"name": "ft891sim", "kind": ["cdylib", "rlib"]},
                        "filenames": [
                            str(expected_lib),
                            str(rel_dir / "libft891sim.rlib"),
                        ],
                        "executable": None,
                    }
                elif "h8sx-elf-run" in cmd:
                    msg = {
                        "reason": "compiler-artifact",
                        "target": {"name": "h8sx-elf-run", "kind": ["bin"]},
                        "filenames": [str(expected_elf)],
                        "executable": str(expected_elf),
                    }
                else:
                    msg = {
                        "reason": "compiler-artifact",
                        "target": {"name": "c674x-run", "kind": ["bin"]},
                        "filenames": [str(expected_dsp)],
                        "executable": str(expected_dsp),
                    }
                return subprocess.CompletedProcess(
                    cmd, 0, stdout=json.dumps(msg) + "\n", stderr=""
                )

            env = {
                "FT891_SIM_BACKEND": "rust",
                "FT891_SIM_DIR": str(sim_dir),
                "CARGO_TARGET_DIR": str(custom_target),
                "CARGO_BUILD_TARGET": "aarch64-apple-darwin",
                "CARGO": "cargo",
            }
            with (
                patch.dict(os.environ, env),
                patch.object(radiosim.subprocess, "run", side_effect=fake_run),
                patch.object(elfsim.subprocess, "run", side_effect=fake_run),
                patch.object(check_dsp_sys_emu.subprocess, "run", side_effect=fake_run),
            ):
                self.assertEqual(radiosim.build_shared_library(), expected_lib)
                self.assertEqual(elfsim.build_elf_sim(), expected_elf)
                self.assertEqual(check_dsp_sys_emu.ensure_native_runner(), expected_dsp)

            self.assertEqual(len(seen_cmds), 3)
            for cmd in seen_cmds:
                self.assertIn("--message-format=json", cmd)
                self.assertIn("--target-dir", cmd)
                idx = cmd.index("--target-dir")
                self.assertEqual(cmd[idx + 1], str(custom_target.resolve()))


if __name__ == "__main__":
    unittest.main()
