"""Offline unit tests for the MIT H8SX ELF runner (`ft891study/elfsim.py`)."""

from __future__ import annotations

import os
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study.elfsim import build_elf_sim, resolve_sim


def _make_elf32_h8300(entry: int, load_addr: int, code: bytes) -> bytes:
    """Build a minimal 32-bit big-endian ELF executable with one PT_LOAD segment."""
    ehdr_size = 52
    phdr_size = 32
    code_off = ehdr_size + phdr_size
    ehdr = struct.pack(
        ">16sHHIIIIIHHHHHH",
        b"\x7fELF\x01\x02\x01" + b"\x00" * 9,
        2,  # ET_EXEC
        46,  # EM_H8_300
        1,  # EV_CURRENT
        entry,
        ehdr_size,  # e_phoff
        0,  # e_shoff
        0,  # e_flags
        ehdr_size,
        phdr_size,
        1,  # e_phnum
        0,
        0,
        0,
    )
    phdr = struct.pack(
        ">IIIIIIII",
        1,  # PT_LOAD
        code_off,
        load_addr,
        load_addr,
        len(code),
        len(code),
        5,  # PF_R | PF_X
        2,
    )
    return ehdr + phdr + code


class ElfSimTests(unittest.TestCase):
    def test_optional_board_guards(self):
        sim = build_elf_sim()
        with tempfile.TemporaryDirectory() as tmp:
            elf = Path(tmp) / "guard.elf"
            for code, options, error in (
                ("6ba000001000", ["--strict"], b"invalid write"),
                ("6ba000ff1ffe", ["--strict"], b"invalid write"),
                ("7a0700ff3000", ["--stack-floor", "0xff3004"], b"stack below"),
            ):
                program = bytes.fromhex(code + "0180")
                elf.write_bytes(_make_elf32_h8300(0x1000, 0x1000, program))
                subprocess.run([sim, elf], check=True)
                result = subprocess.run(
                    [sim, *options, elf], check=False, capture_output=True
                )
                self.assertEqual(result.returncode, 99)
                self.assertIn(error, result.stderr)

    def test_exit_codes_and_watch_options(self) -> None:
        sim = build_elf_sim()
        self.assertTrue(sim.is_file())

        # Program at 0x1000:
        #   0x1000: mov.w #0xdead, r1   (79 01 de ad)
        #   0x1004: mov.w #0xbeef, r2   (79 02 be ef)
        #   0x1008: mov.b #37, r0h      (f0 25)
        #   0x100a: sleep               (01 80)
        exit37_code = bytes(
            [
                0x79,
                0x01,
                0xDE,
                0xAD,
                0x79,
                0x02,
                0xBE,
                0xEF,
                0xF0,
                0x25,
                0x01,
                0x80,
            ]
        )
        # Infinite loop at 0x1000:
        #   0x1000: nop                 (00 00)
        #   0x1002: bra -4              (40 fc)
        loop_code = bytes([0x00, 0x00, 0x40, 0xFC])

        with tempfile.TemporaryDirectory(prefix="ft891-test-elfsim-") as tmp:
            exit37_elf = Path(tmp) / "exit37.elf"
            exit37_elf.write_bytes(_make_elf32_h8300(0x1000, 0x1000, exit37_code))
            loop_elf = Path(tmp) / "loop.elf"
            loop_elf.write_bytes(_make_elf32_h8300(0x1000, 0x1000, loop_code))

            res = subprocess.run(
                [sim, "--h8300sx", exit37_elf],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 37)

            # --watch-pc-int hit returns 5 with "signal 5" on stderr
            hit = subprocess.run(
                [sim, "--h8300sx", "--watch-pc-int", "0x1008", exit37_elf],
                capture_output=True,
                check=False,
            )
            self.assertEqual(hit.returncode, 5)
            self.assertIn(b"signal 5", hit.stderr)

            # Off-path --watch-pc-int runs to normal exit 37
            miss = subprocess.run(
                [sim, "--h8300sx", "--watch-pc-int", "0x91000", exit37_elf],
                capture_output=True,
                check=False,
            )
            self.assertEqual(miss.returncode, 37)

            # --watch-cycles-int interrupts infinite loop with signal 5
            cyc = subprocess.run(
                [sim, "--h8300sx", "--watch-cycles-int", "100", loop_elf],
                capture_output=True,
                check=False,
            )
            self.assertEqual(cyc.returncode, 5)
            self.assertIn(b"signal 5", cyc.stderr)

    def test_resolve_sim_respects_override_and_env(self) -> None:
        with tempfile.TemporaryDirectory(prefix="ft891-test-elfsim-env-") as tmp:
            custom = Path(tmp) / "custom-sim"
            custom.write_text("#!/bin/sh\n", encoding="utf-8")
            custom.chmod(0o755)
            self.assertEqual(resolve_sim(custom), custom.resolve())
            with patch.dict(os.environ, {"H8_SIM": str(custom)}):
                self.assertEqual(resolve_sim(None), custom.resolve())
            # Bare executable name in H8_SIM must resolve via PATH, not CWD
            with patch.dict(
                os.environ,
                {
                    "H8_SIM": "custom-sim",
                    "PATH": f"{tmp}{os.pathsep}{os.environ.get('PATH', '')}",
                },
            ):
                self.assertEqual(resolve_sim(None), custom.resolve())
            with patch.dict(os.environ, {"H8_SIM": "nonexistent-sim-bin"}):
                self.assertEqual(resolve_sim(None), Path("nonexistent-sim-bin"))
            # Explicit relative --sim ./custom-sim (normalized by Path to "custom-sim")
            # must resolve the local file even when tmp is not on PATH.
            old_cwd = Path.cwd()
            try:
                os.chdir(tmp)
                self.assertEqual(resolve_sim(Path("./custom-sim")), custom.resolve())
            finally:
                os.chdir(old_cwd)


if __name__ == "__main__":
    unittest.main()
