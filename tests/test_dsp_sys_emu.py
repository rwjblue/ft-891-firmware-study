"""Offline unit tests for tools/check_dsp_sys_emu.py (no stock firmware)."""

from __future__ import annotations

import json
import struct
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path

from tools.check_dsp_sys_emu import (
    L2_BASE,
    apply_patch_jsons,
    ensure_native_runner,
    run_sys_emu,
    validate_completion_metrics,
    validate_stock_metrics,
)


def _passing_metrics() -> dict:
    return {
        "status": "ok",
        "reached_dsp_main": True,
        "simulated_ms": 14.2,
        "total_cycles": 5_234_688,
        "active_cycles": 5_234_688,
        "idle_cycles": 0,
        "megpd_sleep_cycles": 0,
        "int5_frames": 40,
        "audio_frames_published": 3,
        "audio_frames_consumed": 3,
        "audio_frame_overruns": 0,
        "spi1_transfers": 580,
        "spi1_rate_hz": 44_200.0,
        "int7_wakeups": 580,
        "wakeups": {"4": 7, "5": 40, "6": 8, "7": 580, "8": 0},
        "uart0_replies": [
            {"label": "version", "cmd": "f0", "reply": "0502", "latency_cycles": 90000},
            {
                "label": "rx_mode_usb",
                "cmd": "310100",
                "reply": "06",
                "latency_cycles": 80000,
            },
            {"label": "smeter", "cmd": "a1", "reply": "ff00", "latency_cycles": 110000},
        ],
        "tx_toggle_tested": True,
        "tx_active_observed": True,
        "rx_return_observed": True,
        "emifa_writes": 0,
        "emifa_sbl_faults": 0,
    }


class DspSysEmuValidationTests(unittest.TestCase):
    def test_accepts_healthy_stock_metrics(self) -> None:
        validate_stock_metrics(_passing_metrics(), tx_toggle=True)

    def test_rejects_emifa_writes(self) -> None:
        metrics = _passing_metrics()
        metrics["emifa_writes"] = 1
        with self.assertRaisesRegex(ValueError, "EMIFA CS2"):
            validate_stock_metrics(metrics)

    def test_rejects_audio_frame_overruns(self) -> None:
        metrics = _passing_metrics()
        metrics["audio_frame_overruns"] = 1
        with self.assertRaisesRegex(ValueError, "overruns"):
            validate_stock_metrics(metrics)

    def test_rejects_bad_uart_version_reply(self) -> None:
        metrics = _passing_metrics()
        metrics["uart0_replies"][0]["reply"] = "0000"
        with self.assertRaisesRegex(ValueError, "0xf0"):
            validate_stock_metrics(metrics)

    def test_rejects_insufficient_int5_frames(self) -> None:
        metrics = _passing_metrics()
        metrics["int5_frames"] = 12
        with self.assertRaisesRegex(ValueError, "INT5"):
            validate_stock_metrics(metrics)

    def test_rejects_missing_tx_toggle_observation(self) -> None:
        metrics = _passing_metrics()
        metrics["tx_active_observed"] = False
        with self.assertRaisesRegex(ValueError, "TX toggle"):
            validate_stock_metrics(metrics, tx_toggle=True)
        # Allowed when tx_toggle is disabled
        validate_stock_metrics(metrics, tx_toggle=False)

    def test_validate_completion_rejects_budget_exhaustion(self) -> None:
        metrics = _passing_metrics()
        validate_completion_metrics(metrics, min_int5=40)
        exhausted = {
            **metrics,
            "status": "budget_exhausted",
            "target_reached": False,
            "int5_frames": 0,
        }
        with self.assertRaisesRegex(ValueError, "budget_exhausted"):
            validate_completion_metrics(exhausted, min_int5=40)
        short = {**metrics, "int5_frames": 10}
        with self.assertRaisesRegex(ValueError, "INT5"):
            validate_completion_metrics(short, min_int5=40)


class DspSysEmuNativeBackendTests(unittest.TestCase):
    def test_apply_patch_jsons_dat_l2_and_expect_check(self) -> None:
        base = bytearray(256 * 1024)
        base[0x100:0x104] = bytes.fromhex("11223344")
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "overlay.patch.json"
            p.write_text(
                json.dumps(
                    {
                        "id": "unit-dat-l2",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": hex(L2_BASE + 0x200), "hex": "aabbccdd"}
                                ],
                                "regions": [
                                    {
                                        "address": hex(L2_BASE + 0x100),
                                        "expect": "11223344",
                                        "hex": "55667788",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            patched, ids = apply_patch_jsons(bytes(base), [p])
            self.assertEqual(ids, ["unit-dat-l2"])
            self.assertEqual(patched[0x100:0x104], bytes.fromhex("55667788"))
            self.assertEqual(patched[0x200:0x204], bytes.fromhex("aabbccdd"))

            # Expect mismatch must fail closed
            base[0x100] = 0xFF
            with self.assertRaisesRegex(ValueError, "expect mismatch"):
                apply_patch_jsons(bytes(base), [p])

    def test_apply_patch_jsons_legacy_dat_lift(self) -> None:
        # Build a tiny synthetic TI boot table (.dat): 12-byte header + 1 section + 0 terminator
        raw_dat = bytearray(12)
        raw_dat += struct.pack("<II", 4, L2_BASE + 0x40) + bytes.fromhex("01020304")
        raw_dat += struct.pack("<I", 0)
        with tempfile.TemporaryDirectory() as tmp:
            dat_path = Path(tmp) / "fake.dat"
            dat_path.write_bytes(raw_dat)
            p = Path(tmp) / "legacy.patch.json"
            p.write_text(
                json.dumps(
                    {
                        "id": "unit-legacy-dat",
                        "targets": {
                            "dsp": {
                                "format": "dat",
                                "regions": [
                                    {
                                        "offset": 20,
                                        "expect": "01020304",
                                        "hex": "deadbeef",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            patched, ids = apply_patch_jsons(bytes(256 * 1024), [p], stock_dat=dat_path)
            self.assertEqual(ids, ["unit-legacy-dat"])
            self.assertEqual(patched[0x40:0x44], bytes.fromhex("deadbeef"))

    def test_apply_patch_jsons_order_independent_stacking_and_collision(self) -> None:
        # Build a synthetic .dat with a 16-byte stock section at L2_BASE+0x40.
        stock_sec = bytes.fromhex("0102030405060708090a0b0c0d0e0f10")
        raw_dat = bytearray(12)
        raw_dat += struct.pack("<II", len(stock_sec), L2_BASE + 0x40) + stock_sec
        raw_dat += struct.pack("<I", 0)

        base_l2 = bytearray(256 * 1024)
        base_l2[0x40 : 0x40 + len(stock_sec)] = stock_sec

        with tempfile.TemporaryDirectory() as tmp:
            dat_path = Path(tmp) / "stock.dat"
            dat_path.write_bytes(raw_dat)

            # Legacy dat patch edits bytes 0x40..0x44 and appends a new section at 0x100
            new_sec = struct.pack("<II", 4, L2_BASE + 0x100) + bytes.fromhex("cafebabe")
            p_legacy = Path(tmp) / "legacy.patch.json"
            p_legacy.write_text(
                json.dumps(
                    {
                        "id": "legacy-scope",
                        "targets": {
                            "dsp": {
                                "format": "dat",
                                "result_size": len(raw_dat) + len(new_sec),
                                "regions": [
                                    {
                                        "offset": 20,
                                        "expect": "01020304",
                                        "hex": "deadbeef",
                                    },
                                    {
                                        "offset": len(raw_dat) - 4,
                                        "hex": (new_sec + struct.pack("<I", 0)).hex(),
                                    },
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )

            # Modern dat-l2 patch edits disjoint bytes 0x48..0x4c + new section at 0x200
            p_l2 = Path(tmp) / "modern.patch.json"
            p_l2.write_text(
                json.dumps(
                    {
                        "id": "modern-idle",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": hex(L2_BASE + 0x200), "hex": "11223344"}
                                ],
                                "regions": [
                                    {
                                        "offset": hex(L2_BASE + 0x48),
                                        "expect": "090a0b0c",
                                        "hex": "aabbccdd",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )

            fwd, fwd_ids = apply_patch_jsons(
                bytes(base_l2), [p_legacy, p_l2], stock_dat=dat_path
            )
            rev, rev_ids = apply_patch_jsons(
                bytes(base_l2), [p_l2, p_legacy], stock_dat=dat_path
            )
            self.assertEqual(fwd_ids, ["legacy-scope", "modern-idle"])
            self.assertEqual(rev_ids, ["modern-idle", "legacy-scope"])
            self.assertEqual(fwd, rev)
            self.assertEqual(fwd[0x40:0x44], bytes.fromhex("deadbeef"))
            self.assertEqual(fwd[0x48:0x4C], bytes.fromhex("aabbccdd"))
            self.assertEqual(fwd[0x100:0x104], bytes.fromhex("cafebabe"))
            self.assertEqual(fwd[0x200:0x204], bytes.fromhex("11223344"))

            # Overlapping edits at 0x40..0x44 must be rejected in BOTH orders
            p_collide = Path(tmp) / "collide.patch.json"
            p_collide.write_text(
                json.dumps(
                    {
                        "id": "colliding-l2",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "regions": [
                                    {
                                        "offset": hex(L2_BASE + 0x40),
                                        "hex": "55667788",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "collision"):
                apply_patch_jsons(
                    bytes(base_l2), [p_legacy, p_collide], stock_dat=dat_path
                )
            with self.assertRaisesRegex(ValueError, "collision"):
                apply_patch_jsons(
                    bytes(base_l2), [p_collide, p_legacy], stock_dat=dat_path
                )

            # Overlapping dat-l2 sections must also be rejected
            p_sec_collide = Path(tmp) / "sec-collide.patch.json"
            p_sec_collide.write_text(
                json.dumps(
                    {
                        "id": "sec-collide",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": hex(L2_BASE + 0x200), "hex": "99887766"}
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "collision"):
                apply_patch_jsons(bytes(base_l2), [p_l2, p_sec_collide])

    def test_native_backend_runs_synthetic_l2_image(self) -> None:
        # Synthetic L2 image: 64 bytes of NOP 1 (0x00000000) -> completes cleanly at max_cycles
        l2 = bytes(4096)
        with tempfile.TemporaryDirectory() as tmp:
            img = Path(tmp) / "synthetic.bin"
            img.write_bytes(l2)
            for aot in (False, True):
                metrics = run_sys_emu(
                    img,
                    backend="native",
                    entry=hex(L2_BASE),
                    min_int5=0,
                    max_cycles=16,
                    tx_toggle=None,
                    verify_stock=False,
                    aot=aot,
                )
                self.assertEqual(metrics["status"], "ok")
                self.assertEqual(metrics["total_cycles"], 16)
                self.assertEqual(metrics["active_cycles"], 16)
                self.assertEqual(metrics["emifa_writes"], 0)
                self.assertTrue(metrics["dvs_flash_guard"])
                self.assertIn("profile", metrics)
                self.assertEqual(metrics["profile"]["int5_budget_cycles"], 122880)
                self.assertEqual(metrics["profile"]["frame4ms_budget_cycles"], 1474560)


def _enc_nop(count: int = 1) -> int:
    return ((count - 1) & 0xF) << 13


def _enc_mvk_s(imm16: int, dst: int, side: int) -> int:
    return ((dst & 31) << 23) | ((imm16 & 0xFFFF) << 7) | 0x28 | ((side & 1) << 1)


def _enc_mvkh_s(hi16: int, dst: int, side: int) -> int:
    return ((dst & 31) << 23) | ((hi16 & 0xFFFF) << 7) | 0x68 | ((side & 1) << 1)


def _enc_stw_d(src: int, base: int, ucst5: int = 0, y: int = 1, s: int = 0) -> int:
    return (
        ((src & 31) << 23)
        | ((base & 31) << 18)
        | ((ucst5 & 31) << 13)
        | (1 << 9)
        | ((y & 1) << 7)
        | 0x74
        | ((s & 1) << 1)
    )


def _enc_b_reg_s2(reg: int, pred_creg: int = 0) -> int:
    return ((pred_creg & 7) << 29) | ((reg & 31) << 18) | 0x00000362


def _emit_mov32(words: list[int], reg: int, side: int, val: int) -> None:
    words.append(_enc_mvk_s(val & 0xFFFF, reg, side))
    words.append(_enc_mvkh_s((val >> 16) & 0xFFFF, reg, side))


def _emit_mmio_wr(words: list[int], addr: int, val: int) -> None:
    _emit_mov32(words, 4, 1, addr)  # B4 = addr
    _emit_mov32(words, 5, 0, val)  # A5 = val
    words.append(_enc_stw_d(5, 4, 0, y=1, s=0))


def _pack_l2(words: list[int], base_off: int = 0) -> bytes:
    buf = bytearray(256 * 1024)
    for i, w in enumerate(words):
        struct.pack_into("<I", buf, base_off + i * 4, w)
    return bytes(buf)


def _write_wav(
    path: Path,
    *,
    fmt_tag: int,
    channels: int,
    sample_rate: int,
    bits: int,
    payload: bytes,
) -> None:
    block_align = channels * (bits // 8)
    byte_rate = sample_rate * block_align
    hdr = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(payload),
        b"WAVE",
        b"fmt ",
        16,
        fmt_tag,
        channels,
        sample_rate,
        byte_rate,
        block_align,
        bits,
        b"data",
        len(payload),
    )
    path.write_bytes(hdr + payload)


class DspLayer5HarnessTests(unittest.TestCase):
    def _build_audio_loopback_image(self) -> bytes:
        words: list[int] = []
        # Configure EDMA PaRAM 0 (RX -> 0x11820000, 64 B = 8 stereo frames)
        _emit_mmio_wr(words, 0x01C04000 + 0x00, 1 << 20)
        _emit_mmio_wr(words, 0x01C04000 + 0x08, 0x00010040)
        _emit_mmio_wr(words, 0x01C04000 + 0x0C, 0x11820000)
        _emit_mmio_wr(words, 0x01C04000 + 0x14, 0x0000FFFF)
        # Configure EDMA PaRAM 1 (TX <- 0x11820000, same buffer -> direct loopback)
        _emit_mmio_wr(words, 0x01C04020 + 0x04, 0x11820000)
        _emit_mmio_wr(words, 0x01C04020 + 0x08, 0x00010040)
        _emit_mmio_wr(words, 0x01C04020 + 0x14, 0x0000FFFF)
        # Enable EDMA ch0 & ch1 + McASP0 GBLCTL RX/TX
        _emit_mmio_wr(words, 0x01C02230, 0x00000003)
        _emit_mmio_wr(words, 0x01D00044, 0x00001C1C)
        # Self-loop at current PC
        loop_pc = L2_BASE + (len(words) + 2) * 4
        _emit_mov32(words, 4, 1, loop_pc)
        words.append(_enc_b_reg_s2(4))
        words.append(_enc_nop(5))
        return _pack_l2(words)

    def test_wav_in_wav_out_formats_and_errors(self) -> None:
        runner = ensure_native_runner()
        img_bytes = self._build_audio_loopback_image()
        with tempfile.TemporaryDirectory() as tmp:
            t = Path(tmp)
            img = t / "loopback.bin"
            img.write_bytes(img_bytes)

            # 1) PCM16 96 kHz mono -> 16-bit WAV out exact roundtrip
            in16 = t / "in16.wav"
            out16 = t / "out16.wav"
            src16 = [0, 1234, -2345, 16000, -16000, 30000, -30000, 500] * 2
            _write_wav(
                in16,
                fmt_tag=1,
                channels=1,
                sample_rate=96000,
                bits=16,
                payload=struct.pack(f"<{len(src16)}h", *src16),
            )
            m16 = run_sys_emu(
                img,
                backend="native",
                entry=hex(L2_BASE),
                min_int5=0,
                max_cycles=300_000,  # 2 DMA ticks -> 16 stereo frames
                tx_toggle=None,
                verify_stock=False,
                aot=False,
                wav_in=in16,
                wav_out=out16,
                wav_bits=16,
                no_uart_script=True,
            )
            self.assertEqual(m16["status"], "ok")
            with wave.open(str(out16), "rb") as wf:
                self.assertEqual(
                    (wf.getnchannels(), wf.getsampwidth(), wf.getframerate()),
                    (1, 2, 96000),
                )
                got16 = list(
                    struct.unpack(
                        f"<{wf.getnframes()}h", wf.readframes(wf.getnframes())
                    )
                )
            self.assertEqual(got16[: len(src16)], src16)

            # 2) PCM24 96 kHz stereo -> 24-bit WAV out preserves slot0 exact 24-bit precision
            in24 = t / "in24.wav"
            out24 = t / "out24.wav"
            src24_l = [
                0x123456,
                -0x234567,
                0x000001,
                -0x000001,
                0x7FFFFF,
                -0x800000,
                42,
                -42,
            ]
            raw24 = bytearray()
            for v in src24_l:
                u = v & 0xFFFFFF
                raw24.extend([u & 0xFF, (u >> 8) & 0xFF, (u >> 16) & 0xFF, 0, 0, 0])
            _write_wav(
                in24,
                fmt_tag=1,
                channels=2,
                sample_rate=96000,
                bits=24,
                payload=bytes(raw24),
            )
            run_sys_emu(
                img,
                backend="native",
                entry=hex(L2_BASE),
                min_int5=0,
                max_cycles=150_000,  # 1 DMA tick -> 8 frames
                tx_toggle=None,
                verify_stock=False,
                aot=False,
                wav_in=in24,
                wav_out=out24,
                wav_bits=24,
                no_uart_script=True,
            )
            with wave.open(str(out24), "rb") as wf:
                self.assertEqual(
                    (wf.getnchannels(), wf.getsampwidth(), wf.getframerate()),
                    (1, 3, 96000),
                )
                b24 = wf.readframes(wf.getnframes())
            got24 = []
            for k in range(0, len(b24), 3):
                v = b24[k] | (b24[k + 1] << 8) | (b24[k + 2] << 16)
                if v & 0x800000:
                    v -= 0x1000000
                got24.append(v)
            self.assertEqual(got24[: len(src24_l)], src24_l)

            # 3) IEEE float32 48 kHz mono -> resampled to 96 kHz -> 16-bit WAV out
            in_f32 = t / "in_f32_48k.wav"
            out_f32 = t / "out_f32.wav"
            _write_wav(
                in_f32,
                fmt_tag=3,
                channels=1,
                sample_rate=48000,
                bits=32,
                payload=struct.pack("<8f", 0.5, 0.5, -0.5, -0.5, 0.25, 0.25, 0.0, 0.0),
            )
            run_sys_emu(
                img,
                backend="native",
                entry=hex(L2_BASE),
                min_int5=0,
                max_cycles=150_000,
                tx_toggle=None,
                verify_stock=False,
                aot=False,
                wav_in=in_f32,
                wav_out=out_f32,
                wav_bits=16,
                no_uart_script=True,
            )
            with wave.open(str(out_f32), "rb") as wf:
                got_f = list(
                    struct.unpack(
                        f"<{wf.getnframes()}h", wf.readframes(wf.getnframes())
                    )
                )
            self.assertAlmostEqual(got_f[0], 16384, delta=2)
            self.assertAlmostEqual(got_f[1], 16384, delta=2)

            # 4) Invalid WAV header & unsupported sample rate must fail loudly
            bad_hdr = t / "bad.wav"
            bad_hdr.write_bytes(b"NOT_A_WAV_FILE" * 8)
            p_bad = subprocess.run(
                [
                    str(runner),
                    "--image",
                    str(img),
                    "--wav-in",
                    str(bad_hdr),
                    "--no-aot",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(p_bad.returncode, 0)
            self.assertIn("RIFF/WAVE", p_bad.stderr)

            bad_sr = t / "bad_sr.wav"
            _write_wav(
                bad_sr,
                fmt_tag=1,
                channels=1,
                sample_rate=1234,
                bits=16,
                payload=b"\x00\x00\x00\x00",
            )
            p_sr = subprocess.run(
                [str(runner), "--image", str(img), "--wav-in", str(bad_sr), "--no-aot"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(p_sr.returncode, 0)
            self.assertIn("unsupported sample rate", p_sr.stderr)

    def test_timed_cmd_injection_and_validation(self) -> None:
        runner = ensure_native_runner()
        words: list[int] = []
        _emit_mov32(words, 4, 1, L2_BASE + 8)
        words.append(_enc_b_reg_s2(4))
        words.append(_enc_nop(5))
        with tempfile.TemporaryDirectory() as tmp:
            img = Path(tmp) / "loop.bin"
            img.write_bytes(_pack_l2(words))
            m = run_sys_emu(
                img,
                backend="native",
                entry=hex(L2_BASE),
                min_int5=0,
                max_cycles=300_000,
                tx_toggle=None,
                verify_stock=False,
                aot=False,
                cmds=["0.5:310000", "0.2:f0"],
                no_uart_script=True,
            )
            self.assertEqual(m["timed_cmds_injected"], 2)
            self.assertEqual(m["uart0_rx_count"], 4)

            # With a positive INT5 target and a late --cmd that never settles before
            # max_cycles, c674x_run must report budget_exhausted / target_reached=False
            m_short = run_sys_emu(
                img,
                backend="native",
                entry=hex(L2_BASE),
                min_int5=1,
                max_cycles=300_000,
                tx_toggle=None,
                verify_stock=False,
                aot=False,
                cmds=["10:f0"],
                no_uart_script=True,
            )
            self.assertEqual(m_short["status"], "budget_exhausted")
            self.assertFalse(m_short["target_reached"])

            p_bad = subprocess.run(
                [str(runner), "--image", str(img), "--cmd", "bad:zz", "--no-aot"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(p_bad.returncode, 2)
            self.assertIn("invalid --cmd", p_bad.stderr)

    def test_fail_on_overrun_and_gp1_profiler(self) -> None:
        runner = ensure_native_runner()
        # Synthetic program: set GP1[1] (bit 17), spin > 1,474,560 cycles, clear GP1[1], loop
        words: list[int] = []
        _emit_mmio_wr(words, 0x01E26018, 1 << 17)  # SET_DATA01 bit 17
        # A1 = 220000 (~1,540,000 cycles at 7 cycles/iter > 1,474,560!)
        _emit_mov32(words, 1, 0, 220000)
        loop_pc = L2_BASE + (len(words) + 2) * 4
        _emit_mov32(words, 5, 1, loop_pc)
        # [A1] ADD.L1 -1, A1, A1
        words.append((4 << 29) | (1 << 23) | (1 << 18) | (0x1F << 13) | 0x0058)
        words.append(_enc_b_reg_s2(5, pred_creg=4))
        words.append(_enc_nop(5))
        _emit_mmio_wr(words, 0x01E2601C, 1 << 17)  # CLR_DATA01 bit 17
        done_pc = L2_BASE + (len(words) + 2) * 4
        _emit_mov32(words, 4, 1, done_pc)
        words.append(_enc_b_reg_s2(4))
        words.append(_enc_nop(5))

        with tempfile.TemporaryDirectory() as tmp:
            img = Path(tmp) / "overrun.bin"
            img.write_bytes(_pack_l2(words))

            # Without --fail-on-overrun: exits 0 and reports exact overrun count
            m = run_sys_emu(
                img,
                backend="native",
                entry=hex(L2_BASE),
                min_int5=0,
                max_cycles=1_600_000,
                tx_toggle=None,
                verify_stock=False,
                aot=False,
                fail_on_overrun=False,
                no_uart_script=True,
            )
            self.assertEqual(m["profile"]["gp1_1_pulse_count"], 1)
            self.assertGreater(m["profile"]["gp1_1_cycles_max"], 1_474_560)
            self.assertEqual(m["profile"]["frame4ms_overruns"], 1)

            # With --fail-on-overrun: exits non-zero (rc=3) with clear diagnostic
            out_json = Path(tmp) / "overrun.json"
            proc = subprocess.run(
                [
                    str(runner),
                    "--image",
                    str(img),
                    "--entry",
                    hex(L2_BASE),
                    "--min-int5",
                    "0",
                    "--max-cycles",
                    "1600000",
                    "--no-uart-script",
                    "--no-aot",
                    "--fail-on-overrun",
                    "--out-json",
                    str(out_json),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 3)
            self.assertIn("CPU budget overrun", proc.stderr)
            self.assertTrue(out_json.is_file())

    def test_dvs_flash_guards_interp_and_aot(self) -> None:
        runner = ensure_native_runner()
        with tempfile.TemporaryDirectory() as tmp:
            t = Path(tmp)

            # Case 1: EMIFA NOR write (0x60180010)
            w_emifa: list[int] = []
            _emit_mmio_wr(w_emifa, 0x60180010, 0x12345678)
            loop_pc = L2_BASE + (len(w_emifa) + 2) * 4
            _emit_mov32(w_emifa, 4, 1, loop_pc)
            w_emifa.append(_enc_b_reg_s2(4))
            w_emifa.append(_enc_nop(5))
            img_emifa = t / "emifa.bin"
            img_emifa.write_bytes(_pack_l2(w_emifa))

            # Case 2: DVS NOR writer entrypoint PC (0x1180ac34)
            w_writer: list[int] = []
            _emit_mov32(w_writer, 4, 1, 0x1180AC34)
            w_writer.append(_enc_b_reg_s2(4))
            w_writer.append(_enc_nop(5))
            img_writer = t / "writer.bin"
            l2_writer = bytearray(_pack_l2(w_writer))
            # Put self-loop at 0x1180ac34 so --allow-dvs-flash finishes cleanly
            w_at: list[int] = []
            _emit_mov32(w_at, 4, 1, 0x1180AC34 + 8)
            w_at.append(_enc_b_reg_s2(4))
            w_at.append(_enc_nop(5))
            for i, w in enumerate(w_at):
                struct.pack_into("<I", l2_writer, (0x1180AC34 - L2_BASE) + i * 4, w)
            img_writer.write_bytes(bytes(l2_writer))

            # Case 3: dsp_dvs_state unexpected write (0x11833300)
            w_state: list[int] = []
            _emit_mmio_wr(w_state, 0x11833300, 0x0000CAFE)
            loop_s = L2_BASE + (len(w_state) + 2) * 4
            _emit_mov32(w_state, 4, 1, loop_s)
            w_state.append(_enc_b_reg_s2(4))
            w_state.append(_enc_nop(5))
            img_state = t / "state.bin"
            img_state.write_bytes(_pack_l2(w_state))

            cases = [
                (img_emifa, "reason=emifa_nor_write"),
                (img_writer, "reason=dvs_writer_entry"),
                (img_state, "reason=dvs_state_unexpected_write"),
            ]
            for aot_flag in ("--no-aot", "--aot"):
                for img_path, expected_reason in cases:
                    # Guard enabled by default -> must fail loudly
                    p_fail = subprocess.run(
                        [
                            str(runner),
                            "--image",
                            str(img_path),
                            "--entry",
                            hex(L2_BASE),
                            "--min-int5",
                            "0",
                            "--max-cycles",
                            "64",
                            "--no-uart-script",
                            aot_flag,
                            "--aot-cache-dir",
                            str(t / "aot-cache"),
                        ],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    self.assertNotEqual(
                        p_fail.returncode, 0, f"{aot_flag} {img_path.name}"
                    )
                    self.assertIn("dvs_flash_guard tripped", p_fail.stderr)
                    self.assertIn(expected_reason, p_fail.stderr)

                    # Opt-out via --allow-dvs-flash -> succeeds cleanly
                    p_ok = subprocess.run(
                        [
                            str(runner),
                            "--image",
                            str(img_path),
                            "--entry",
                            hex(L2_BASE),
                            "--min-int5",
                            "0",
                            "--max-cycles",
                            "64",
                            "--no-uart-script",
                            "--allow-dvs-flash",
                            aot_flag,
                            "--aot-cache-dir",
                            str(t / "aot-cache"),
                        ],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    self.assertEqual(p_ok.returncode, 0, p_ok.stderr)
                    doc = json.loads(p_ok.stdout)
                    self.assertEqual(doc["status"], "ok")
                    self.assertFalse(doc["dvs_flash_guard"])


if __name__ == "__main__":
    unittest.main()
