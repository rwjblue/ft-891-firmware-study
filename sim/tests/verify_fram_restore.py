"""Verify scoped diff-only SPW FRAM restore against stock MAIN 01-10 in RadioSim.

Exercises the real JS planner/frame builder (`site/web/fram_restore.js`) over
RadioSim's SCI4 CAT byte stream against decoded stock MAIN 01-10 + PANEL 01-01.
Proves `cpu` (simulator) behavior only, not physical hardware (`bench`) behavior.

Run from the study root: python -m sim.tests.verify_fram_restore DECODED_DIR
"""

import argparse
import base64
import json
import subprocess
import unittest
from pathlib import Path

from ft891study.radiosim import RadioSim
from ft891study.stock import read_decoded

REPO_ROOT = Path(__file__).resolve().parents[2]
PROTECTED_END = 0x0150
FREQ_40M_A = 0x089E + 3 * 0x5A + 0x4A
HEADER_40M_A = 0x089E + 3 * 0x5A
DIRTY_FLAGS = 0xFF200D


def _run_js_plan(
    live: bytes, target: bytes, *, regions=None, preserve_cat: bool = True
) -> dict:
    payload = {
        "live": base64.b64encode(live).decode("ascii"),
        "target": base64.b64encode(target).decode("ascii"),
        "regions": regions,
        "preserveCatSettings": preserve_cat,
    }
    script = r"""
import { readFileSync } from "node:fs";
import { buildSprFrame } from "./site/web/fram_backup.js";
import { buildSpwFrame, planFramRestore } from "./site/web/fram_restore.js";

const input = JSON.parse(readFileSync(0, "utf8"));
const live = new Uint8Array(Buffer.from(input.live, "base64"));
const target = new Uint8Array(Buffer.from(input.target, "base64"));
const opts = { preserveCatSettings: input.preserveCatSettings };
if (input.regions !== null) opts.regions = input.regions;
const plan = await planFramRestore(live, target, opts);
const frames = plan.steps.map(s => ({
  addr: s.addr,
  frame: Buffer.from(buildSpwFrame(s.addr, s.b0, s.b1)).toString("base64"),
}));
const verifyAddrs = Array.from(new Set(
  plan.steps.map(s => s.addr)
)).sort((a, b) => a - b);
const sprFrames = verifyAddrs.map(addr => ({
  addr,
  frame: Buffer.from(buildSprFrame(addr)).toString("base64"),
}));
process.stdout.write(JSON.stringify({
  effectiveTarget: Buffer.from(plan.effectiveTarget).toString("base64"),
  frames,
  sprFrames,
}));
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPO_ROOT,
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout)


def _send_binary_expect(sim: RadioSim, frame: bytes, expect_len: int) -> bytes:
    sim.cat_read(4096)  # drain any leftover bytes
    sim.cat_write(frame)
    reply = bytearray()
    for _ in range(40):
        sim.step_ms(10)
        chunk = sim.cat_read(256)
        if chunk:
            reply.extend(chunk)
            if len(reply) >= expect_len:
                break
    return bytes(reply)


def _verify_spr_pair(sim: RadioSim, addr: int, spr_frame: bytes) -> tuple[int, int]:
    reply = _send_binary_expect(sim, spr_frame, 9)
    if len(reply) != 9:
        raise AssertionError(
            f"SPR 0x{addr:04x}: expected 9 bytes, got {len(reply)} ({reply!r})"
        )
    if reply[:3] != b"SPR" or reply[8] != 0x3B:
        raise AssertionError(f"SPR 0x{addr:04x}: bad framing ({reply!r})")
    if ((reply[3] << 8) | reply[4]) != addr:
        raise AssertionError(f"SPR 0x{addr:04x}: echoed address mismatch")
    if (sum(reply[:7]) & 0xFF) != reply[7]:
        raise AssertionError(f"SPR 0x{addr:04x}: checksum mismatch")
    return reply[5], reply[6]


class FramRestoreSim(unittest.TestCase):
    main: bytes
    panel: bytes
    sim: RadioSim
    baseline_snap: bytes
    baseline_fram: bytes

    @classmethod
    def setUpClass(cls):
        cls.sim = RadioSim(cls.main, cls.panel)
        cls.addClassCleanup(cls.sim.close)
        cls.sim.boot_to_operating()
        cls.sim.step_ms(500)
        if cls.sim.cat("ID;") != "ID0650;":
            raise AssertionError("Stock RadioSim did not answer ID0650;")
        cls.baseline_snap = cls.sim.snapshot()
        cls.baseline_fram = cls.sim.fram_bytes()

    def setUp(self):
        self.sim.restore(self.baseline_snap)

    def _apply_plan(self, plan: dict) -> None:
        for item in plan["frames"]:
            addr = item["addr"]
            self.assertGreaterEqual(addr, PROTECTED_END)
            self.assertEqual(addr & 1, 0)
            frame = base64.b64decode(item["frame"])
            reply = _send_binary_expect(self.sim, frame, 2)
            self.assertEqual(
                reply,
                b"A;",
                f"SPW 0x{addr:04x} expected A;, got {reply!r}",
            )

    def test_spw_binary_framing_with_0x3b_in_addr_data_and_checksum(self):
        live = self.sim.fram_bytes()
        target = bytearray(live)
        # Address containing 0x3b (0x563a) with 0x3b payload bytes.
        target[0x563A] = 0x3B
        target[0x563B] = 0x3B
        # Pair at 0x5800 whose 8-bit modular checksum equals 0x3b.
        base = (0x53 + 0x50 + 0x57 + 0x58 + 0x00) & 0xFF
        target[0x5800] = (0x3B - base) & 0xFF
        target[0x5801] = 0x00

        plan = _run_js_plan(live, bytes(target), regions=["mods"])
        self.assertEqual(len(plan["frames"]), 2)
        self._apply_plan(plan)

        for item in plan["sprFrames"]:
            addr = item["addr"]
            b0, b1 = _verify_spr_pair(self.sim, addr, base64.b64decode(item["frame"]))
            self.assertEqual((b0, b1), (target[addr], target[addr + 1]))

        self.assertEqual(self.sim.fram_bytes()[:PROTECTED_END], live[:PROTECTED_END])
        self.assertEqual(self.sim.fram_bytes(), bytes(target))

    def test_scoped_restore_survives_torn_vfo_bounds_and_graceful_reboot(self):
        # Capture a "backup" with customized frequency, menu, memory, CW text and mod arena.
        backup = bytearray(self.baseline_fram)
        # 40m active VFO-A: 56,000,000 Hz (0x0356_7E00) so transitioning from 0x006A_FFFE
        # would exceed 56 MHz if HI were written before LO.
        backup[FREQ_40M_A : FREQ_40M_A + 4] = (56_000_000).to_bytes(4, "big")
        backup[HEADER_40M_A] = 0x02  # CW-U mode
        # Menu 16-01 HF SSB PWR (menu block offset 0x01e6 + ...): test CW pitch 0x0168 & menu byte 0x01f0.
        backup[0x01F0] = (backup[0x01F0] ^ 0x05) & 0x0F
        # CW text memory slot 1 (0x05a6): len + ASCII.
        backup[0x05A6:0x05AC] = bytes(
            [5, ord("N"), ord("1"), ord("R"), ord("W"), ord("J")]
        )
        # Mod arena (0x5800): Menu Favorites magic + 3 slots.
        backup[0x5800:0x5804] = bytes([0x46, 0x10, 0x20, 0x30])
        # CAT bytes differ in backup, but preserveCatSettings=True must keep them untouched.
        backup[0x01FE] = (backup[0x01FE] ^ 0x01) & 0xFF
        backup[0x021B] = (backup[0x021B] ^ 0x01) & 0xFF

        # Set live VFO-A on 40m to 7,012,350 Hz (0x006A_FFFE) via CAT FA so live FRAM + RAM match.
        self.assertEqual(self.sim.cat("FA007012350;", wait_ms=200), "")
        live = self.sim.fram_bytes()
        self.assertEqual(
            int.from_bytes(live[FREQ_40M_A : FREQ_40M_A + 4], "big"), 7_012_350
        )

        plan = _run_js_plan(
            live,
            bytes(backup),
            regions=["menus", "cw_keyer", "vfo", "mods"],
            preserve_cat=True,
        )
        effective_target = base64.b64decode(plan["effectiveTarget"])
        self._apply_plan(plan)

        # Verify every written pair over SPR and confirm protected header/alignment unchanged.
        for item in plan["sprFrames"]:
            addr = item["addr"]
            b0, b1 = _verify_spr_pair(self.sim, addr, base64.b64decode(item["frame"]))
            self.assertEqual(
                (b0, b1),
                (effective_target[addr], effective_target[addr + 1]),
                f"SPR mismatch at 0x{addr:04x}",
            )

        after_restore = self.sim.fram_bytes()
        self.assertEqual(after_restore[:PROTECTED_END], live[:PROTECTED_END])
        self.assertEqual(after_restore[0x01FE], live[0x01FE])
        self.assertEqual(after_restore[0x021B], live[0x021B])
        self.assertEqual(after_restore, effective_target)

        # Graceful power-off (PS0;) must not clobber restored FRAM user regions.
        self.sim.cat_write("PS0;")
        self.sim.step_ms(300)
        after_power_off = self.sim.fram_bytes()
        self.assertEqual(
            after_power_off[PROTECTED_END:], effective_target[PROTECTED_END:]
        )
        self.assertEqual(after_power_off[0x000A:0x0138], live[0x000A:0x0138])

        # Cold-boot with the restored FRAM and verify live CAT reflects it.
        self.sim.power_cycle(seed_power_on=True)
        self.sim.boot_to_operating()
        self.sim.step_ms(500)
        self.assertEqual(self.sim.cat("ID;"), "ID0650;")
        self.assertEqual(self.sim.cat("FA;"), "FA056000000;")
        self.assertEqual(
            self.sim.fram_bytes()[0x5800:0x5804], bytes([0x46, 0x10, 0x20, 0x30])
        )
        self.assertEqual(
            self.sim.fram_bytes()[0x05A6:0x05AC],
            bytes([5, ord("N"), ord("1"), ord("R"), ord("W"), ord("J")]),
        )

    def test_dirty_vfo_dial_before_restore_is_detected_or_cleaned(self):
        # Turn the main dial so dial_motion_flags has a deferred VFO-A dirty bit set
        # (7,150,030 Hz in RAM while FRAM still holds 7,150,000 Hz).
        self.assertEqual(self.sim.cat("FA007150000;", wait_ms=200), "")
        self.sim.turn_main_dial(3)
        self.sim.step_ms(200)
        self.assertNotEqual(self.sim.read_main_ram(DIRTY_FLAGS) & 0xC0, 0)

        live = self.sim.fram_bytes()
        backup = bytearray(live)
        # Only change the header byte (mode) while keeping frequency identical to live FRAM:
        # the first SPW's vfo_flush_to_fram will flush 7,150,030 Hz into FRAM, and the
        # post-settle active-record rewrite must restore 7,150,000 Hz + the new mode.
        backup[HEADER_40M_A] = 0x02

        plan = _run_js_plan(live, bytes(backup), regions=["vfo"])
        self._apply_plan(plan)
        effective_target = base64.b64decode(plan["effectiveTarget"])
        self.assertEqual(self.sim.fram_bytes(), effective_target)
        self.assertEqual(self.sim.cat("FA;"), "FA007150000;")
        self.assertEqual(self.sim.fram_bytes()[HEADER_40M_A], 0x02)

    def test_interrupted_mid_restore_still_boots_cleanly(self):
        live = self.sim.fram_bytes()
        backup = bytearray(live)
        backup[0x5800:0x5810] = bytes(range(0x10, 0x20))
        backup[0x05A6:0x05B0] = bytes([9]) + b"CQ POTA  "
        backup[FREQ_40M_A : FREQ_40M_A + 4] = (7_055_000).to_bytes(4, "big")

        plan = _run_js_plan(live, bytes(backup), regions=["mods", "cw_keyer", "vfo"])
        half = max(1, len(plan["frames"]) // 2)
        for item in plan["frames"][:half]:
            reply = _send_binary_expect(self.sim, base64.b64decode(item["frame"]), 2)
            self.assertEqual(reply, b"A;")

        partial_fram = self.sim.fram_bytes()
        self.assertEqual(partial_fram[:PROTECTED_END], live[:PROTECTED_END])

        self.sim.power_cycle(seed_power_on=True)
        self.sim.boot_to_operating()
        self.sim.step_ms(500)
        self.assertEqual(self.sim.cat("ID;"), "ID0650;")
        self.assertEqual(self.sim.fram_bytes()[:PROTECTED_END], live[:PROTECTED_END])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    FramRestoreSim.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    FramRestoreSim.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
